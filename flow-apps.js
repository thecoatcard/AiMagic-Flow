'use strict';

// Connected apps (Composio) for Flow. Pure logic: the caller injects the HTTP function and the disable store.
// The Composio key stays on the server. Nothing here runs in the renderer.

const FEATURED = ['gmail', 'googlecalendar', 'googledrive', 'slack', 'github', 'notion'];
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const cleanSlug = (value) => {
  const slug = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SLUG.test(slug) ? slug : '';
};

const safeConnectUrl = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
};

function createFlowApps({ request, getAccountKey, store }) {
  // Switching accounts must never show the previous account's data.
  let cacheKey = '';
  let featuredCache = null;

  const accountKey = () => String(getAccountKey?.() || '');
  const syncAccount = () => {
    const key = accountKey();
    if (key !== cacheKey) {
      cacheKey = key;
      featuredCache = null;
    }
    return key;
  };
  const disabledSet = () => {
    const key = syncAccount();
    return new Set(key ? store.read(key) : []);
  };

  const shape = (item, disabled) => ({
    slug: String(item.slug || ''),
    name: String(item.name || item.slug || ''),
    logo: typeof item.logo === 'string' ? item.logo : '',
    connected: !!item.connected,
    noAuth: !!item.isNoAuth,
    disabled: disabled.has(item.slug),
  });

  async function page({ search = '', cursor = '' } = {}) {
    const key = syncAccount();
    if (!key) throw new Error('Sign in to AiMagic to use connected apps.');
    const query = new URLSearchParams();
    const q = String(search).trim().slice(0, 100);
    const c = String(cursor).slice(0, 300);
    if (q) query.set('search', q);
    if (c) query.set('cursor', c);
    const qs = query.toString();
    const res = await request(`/v1/composio/toolkits${qs ? `?${qs}` : ''}`);
    if (key !== syncAccount()) throw new Error('The account changed. Refresh apps.');
    const disabled = disabledSet();
    return {
      items: (Array.isArray(res?.items) ? res.items : []).filter((i) => cleanSlug(i?.slug)).map((i) => shape(i, disabled)),
      cursor: res?.cursor || null,
    };
  }

  // Resolve each featured slug against the provider catalog. Missing ones are skipped, never guessed.
  async function featured({ refresh = false } = {}) {
    syncAccount();
    if (featuredCache && !refresh) {
      const disabled = disabledSet();
      return featuredCache.map((i) => ({ ...i, disabled: disabled.has(i.slug) }));
    }
    const key = syncAccount();
    const results = await Promise.allSettled(FEATURED.map(async (slug) => {
      const { items } = await page({ search: slug });
      return items.find((i) => i.slug === slug) || null;
    }));
    if (key !== syncAccount()) return [];
    const found = results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
    // A temporary failure is not evidence that featured apps are missing.
    if (results.some((r) => r.status === 'rejected')) {
      featuredCache = null;
      return found;
    }
    featuredCache = found;
    return featuredCache;
  }

  async function connect(slugInput) {
    const slug = cleanSlug(slugInput);
    if (!slug) throw new Error('Invalid app.');
    if (!syncAccount()) throw new Error('Sign in to AiMagic to use connected apps.');
    const res = await request('/v1/composio/connect', { method: 'POST', body: { toolkit: slug } });
    const url = safeConnectUrl(res?.redirectUrl);
    if (!url) throw new Error('Could not start authorization for this app.');
    featuredCache = null;
    return { url };
  }

  // Disconnect removes the connected account on the server for this AiMagic user, so CoatCard is affected too.
  // The caller must have shown the account-wide warning before calling this.
  async function disconnect(slugInput) {
    const slug = cleanSlug(slugInput);
    if (!slug) throw new Error('Invalid app.');
    if (!syncAccount()) throw new Error('Sign in to AiMagic to use connected apps.');
    await request('/v1/composio/disconnect', { method: 'POST', body: { toolkit: slug } });
    featuredCache = null;
    return { disconnected: true };
  }

  // Local only. Leaves the server connection (and CoatCard) untouched.
  function setDisabled(slugInput, disabled) {
    const slug = cleanSlug(slugInput);
    const key = syncAccount();
    if (!slug || !key) throw new Error('Invalid app.');
    const set = disabledSet();
    if (disabled) set.add(slug); else set.delete(slug);
    store.write(key, [...set].sort());
    return { slug, disabled: !!disabled };
  }

  // Used by the action handler (phase 2) so a disabled app is blocked even if the model asks for it.
  function isDisabled(slugInput) {
    const slug = cleanSlug(slugInput);
    return !!slug && disabledSet().has(slug);
  }

  // Sign-out: drop every cached connection. The disable list stays on disk, keyed by account.
  function clear() {
    cacheKey = '';
    featuredCache = null;
  }

  return { page, featured, connect, disconnect, setDisabled, isDisabled, clear };
}

module.exports = { FEATURED, cleanSlug, safeConnectUrl, createFlowApps };
