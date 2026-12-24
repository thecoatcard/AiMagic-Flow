'use strict';

// Connected apps (Composio) for Flow. Pure logic: the caller injects the HTTP function and the disable store.
// The Composio key stays on the server. Nothing here runs in the renderer.

const FEATURED = ['gmail', 'googlecalendar', 'googledrive', 'slack', 'github', 'notion'];
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARKER = /^[a-f0-9]{64}$/;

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

const FEATURED_TTL_MS = 15_000;
function createFlowApps({ request, getAccountKey, store, now = Date.now }) {
  // Switching accounts must never show the previous account's data.
  let cacheKey = '';
  let featuredCache = null;
  let accountEpoch = 0, catalogueEpoch = 0;
  const pendingPages = new Map();
  function invalidateCatalogue() { catalogueEpoch++; featuredCache = null; pendingPages.clear(); }

  const accountKey = () => String(getAccountKey?.() || '');
  const syncAccount = () => {
    const key = accountKey();
    if (key !== cacheKey) {
      cacheKey = key;
      accountEpoch++;
      invalidateCatalogue();
    }
    return key;
  };
  const disabledSet = () => {
    const key = syncAccount();
    return new Set(key ? store.read(key) : []);
  };

  const shape = (item, disabled) => {
    const slug = cleanSlug(item.slug) || String(item.slug || '');
    return {
      slug,
      name: String(item.name || slug || ''),
      logo: typeof item.logo === 'string' ? item.logo : '',
      connected: !!item.connected,
      connectionState: ['connected','disconnected','pending','unknown','no-auth'].includes(item.connectionState) ? item.connectionState : item.connected ? 'connected' : 'disconnected',
      noAuth: !!item.isNoAuth,
      disabled: disabled.has(slug),
      disconnectMarker: item.connected === true && MARKER.test(item.disconnectMarker || '') ? item.disconnectMarker : null,
      connectionLabel: item.connected === true && typeof item.accountId === 'string' && /^[a-zA-Z0-9_-]{6,128}$/.test(item.accountId) ? item.accountId.slice(-6) : null,
    };
  };

  async function page({ search = '', cursor = '', slugs = null } = {}) {
    const key = syncAccount();
    if (!key) throw new Error('Sign in to AiMagic to use connected apps.');
    const generation = catalogueEpoch;
    const query = new URLSearchParams();
    const q = String(search).trim().slice(0, 100);
    const c = String(cursor);
    if (c.length > 1024) throw new Error('Invalid catalog cursor. Refresh apps.');
    if (q) query.set('search', q);
    if (c) query.set('cursor', c);
    if (Array.isArray(slugs) && slugs.length) query.set('slugs', slugs.join(','));
    const qs = query.toString();
    const pendingKey = JSON.stringify([key, qs]);
    let pending = pendingPages.get(pendingKey);
    if (!pending) {
      pending = Promise.resolve().then(() => {
        if (key !== syncAccount()) throw new Error('The account changed. Refresh apps.');
        if (generation !== catalogueEpoch) throw new Error('The app catalogue changed. Refresh apps.');
        return request(`/v1/composio/toolkits${qs ? `?${qs}` : ''}`);
      }).finally(() => { if (pendingPages.get(pendingKey) === pending) pendingPages.delete(pendingKey); });
      pendingPages.set(pendingKey, pending);
    }
    const res = await pending;
    if (key !== syncAccount()) throw new Error('The account changed. Refresh apps.');
    if (generation !== catalogueEpoch) throw new Error('The account or app catalogue changed. Refresh apps.');
    const disabled = disabledSet();
    return {
      items: (Array.isArray(res?.items) ? res.items : []).filter((i) => cleanSlug(i?.slug)).map((i) => shape(i, disabled)),
      cursor: res?.cursor || null,
    };
  }

  // Resolve each featured slug against the provider catalog. Missing ones are skipped, never guessed.
  async function featured({ refresh = false } = {}) {
    syncAccount();
    const age = featuredCache ? now() - featuredCache.at : -1;
    if (featuredCache && !refresh && age >= 0 && age < FEATURED_TTL_MS) {
      const disabled = disabledSet();
      return featuredCache.items.map((i) => ({ ...i, disabled: disabled.has(i.slug) }));
    }
    const key = syncAccount();
    const generation = catalogueEpoch;
    try {
      const { items } = await page({ slugs: FEATURED });
      if (key !== syncAccount() || generation !== catalogueEpoch) return [];
      const featured = FEATURED.map(slug => items.find(i => i.slug === slug)).filter(Boolean);
      featuredCache = { at: now(), items: featured.map(i => ({ ...i })) };
      return featured;
    } catch {
      if (generation === catalogueEpoch) featuredCache = null;
      return [];
    }
  }

  async function connect(slugInput) {
    const slug = cleanSlug(slugInput);
    if (!slug) throw new Error('Invalid app.');
    const owner = syncAccount();
    if (!owner) throw new Error('Sign in to AiMagic to use connected apps.');
    const generation = accountEpoch;
    invalidateCatalogue();
    let res;
    try { res = await request('/v1/composio/connect', { method: 'POST', body: { toolkit: slug } }); }
    finally { if (owner === syncAccount() && generation === accountEpoch) invalidateCatalogue(); }
    if (owner !== syncAccount() || generation !== accountEpoch) throw new Error('The account changed. Refresh apps.');
    const url = safeConnectUrl(res?.redirectUrl);
    if (!url) throw new Error('Could not start authorization for this app.');
    return { url };
  }

  // Disconnect removes the connected account on the server for this AiMagic user, so CoatCard is affected too.
  // The caller must have shown the account-wide warning before calling this.
  async function disconnect(slugInput, marker) {
    const slug = cleanSlug(slugInput);
    if (!slug) throw new Error('Invalid app.');
    const owner = syncAccount();
    if (!owner) throw new Error('Sign in to AiMagic to use connected apps.');
    if (typeof marker !== 'string' || !MARKER.test(marker)) throw new Error('Refresh apps and review this connection before disconnecting.');
    const generation = accountEpoch;
    invalidateCatalogue();
    let res;
    try { res = await request('/v1/composio/disconnect-confirmed', { method: 'POST', body: { toolkit: slug, disconnectMarker: marker } }); }
    finally { if (owner === syncAccount() && generation === accountEpoch) invalidateCatalogue(); }
    if (owner !== syncAccount() || generation !== accountEpoch) throw new Error('The account changed. Refresh apps.');
    if (!['removed-confirmed-connection', 'already-disconnected'].includes(res?.outcome)) throw new Error('Could not confirm disconnection. Refresh apps.');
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
    accountEpoch++;
    invalidateCatalogue();
  }

  // One fresh preference read for a batch of synchronous discovery checks.
  // Mutating actions continue to recheck isDisabled before execution.
  return { page, featured, connect, disconnect, setDisabled, isDisabled, disabledSnapshot: disabledSet, clear };
}

module.exports = { FEATURED, cleanSlug, safeConnectUrl, createFlowApps };
