'use strict';

// A browser driver for CI with no browser. It fetches real pages from a local test server,
// parses a small HTML subset into accessible controls, follows redirects, keeps a cookie jar,
// and submits forms. It follows the driver shape documented in control/adapters/browser-adapter.js.

const decode = (s) => String(s).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const attr = (src, name) => { const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i').exec(src || ''); return m ? m[1] : ''; };

function parse(html) {
  const title = decode((/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  const items = [];
  let form = null;
  let formIdx = -1;
  const re = /<(a|button|h1|h2|li|p)\b([^>]*)>([\s\S]*?)<\/\1>|<input\b([^>]*)>|<form\b([^>]*)>|<\/form>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].toLowerCase().startsWith('<form')) { form = { action: attr(m[5], 'action'), method: (attr(m[5], 'method') || 'GET').toUpperCase() }; formIdx += 1; continue; }
    if (m[0].toLowerCase() === '</form>') { form = null; continue; }
    if (m[4] !== undefined) {
      const type = (attr(m[4], 'type') || 'text').toLowerCase();
      if (type === 'hidden') { items.push({ role: '', hidden: true, field: attr(m[4], 'name'), value: attr(m[4], 'value'), form: formIdx, formDef: form }); continue; }
      const role = type === 'password' ? 'password' : ['submit', 'button'].includes(type) ? 'button' : type === 'search' ? 'searchbox' : 'textbox';
      const name = attr(m[4], 'aria-label') || (role === 'button' ? attr(m[4], 'value') : attr(m[4], 'placeholder')) || attr(m[4], 'name');
      items.push({ role, name, field: attr(m[4], 'name'), submit: role === 'button', value: attr(m[4], 'value'), form: formIdx, formDef: form });
      continue;
    }
    const tag = m[1].toLowerCase();
    const role = tag === 'a' ? 'link' : tag === 'button' ? 'button' : /^h/.test(tag) ? 'heading' : tag === 'li' ? 'listitem' : 'paragraph';
    items.push({ role, name: decode(m[3]).slice(0, 120), href: attr(m[2], 'href'), submit: tag === 'button', form: formIdx, formDef: form });
  }
  return { title, items, live: /<meta name="live"/i.test(html) };
}

function createHtmlLiteDriver({ jar = new Map(), fetchImpl = fetch } = {}) {
  let page = null;
  let url = '';
  let closed = false;
  const values = new Map();
  const lostCbs = [];
  const driver = {
    jar,
    fires: [],
    fireLost(reason = 'tab_closed') { if (closed) return; closed = true; for (const cb of [...lostCbs]) cb(reason); },
    alive() { if (closed) throw Object.assign(new Error('lost'), { code: 'lost' }); },

    async load(target, init = {}) {
      const headers = { ...(init.headers || {}) };
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) headers.cookie = cookie;
      const res = await fetchImpl(target, { redirect: 'follow', ...init, headers });
      const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const c of set) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
      url = res.url;
      page = parse(await res.text());
      values.clear();
    },

    async open(target = {}) {
      await driver.load(target.label || target.url);
      return { targetId: 'lite-tab-1', label: new URL(url).host };
    },
    async snapshot() {
      driver.alive();
      if (page.live) await driver.load(url);
      const seen = new Map();
      const controls = [];
      for (const [i, it] of page.items.entries()) {
        if (!it.role || (!it.name && !['textbox', 'searchbox', 'password'].includes(it.role))) continue;
        const key = `${it.role}|${it.name}`;
        const nth = seen.get(key) || 0;
        seen.set(key, nth + 1);
        it.nth = nth;
        const c = { role: it.role, name: it.name, nth };
        if (['textbox', 'searchbox'].includes(it.role)) { const v = values.get(i) ?? it.value; if (v) c.value = v; }
        controls.push(c);
      }
      return { url, title: page.title, controls };
    },
    index(loc) {
      let n = 0;
      for (const [i, it] of page.items.entries()) {
        if (it.role === loc.role && it.name === loc.name) { if (n === loc.nth) return i; n += 1; }
      }
      throw Object.assign(new Error('target_not_found'), { code: 'target_not_found' });
    },
    async submitForm(it, via) {
      const fields = new URLSearchParams();
      page.items.forEach((x, i) => {
        if (x.form !== it.form || x.formDef !== it.formDef || !x.field) return;
        if (x.hidden) fields.set(x.field, x.value);
        else if (x.role === 'button') { if (x === via) fields.set(x.field || 'submit', x.value || '1'); } else fields.set(x.field, values.get(i) ?? x.value ?? '');
      });
      const f = it.formDef;
      const dest = new URL(f.action || url, url);
      if (f.method === 'POST') {
        await driver.load(dest.href, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: fields.toString() });
      } else {
        fields.forEach((v, k) => dest.searchParams.set(k, v));
        await driver.load(dest.href);
      }
    },
    async perform(action, loc) {
      driver.alive();
      driver.fires.push(action.kind);
      if (action.kind === 'navigate') return driver.load(action.url);
      if (action.kind === 'scroll') return undefined;
      const i = loc ? driver.index(loc) : -1;
      const it = i >= 0 ? page.items[i] : null;
      if (action.kind === 'fill' || action.kind === 'type') { values.set(i, action.text); return undefined; }
      if (action.kind === 'click') {
        if (it.role === 'link' && it.href) return driver.load(new URL(it.href, url).href);
        if (it.submit && it.formDef) return driver.submitForm(it, it);
        return undefined;
      }
      if (action.kind === 'key' && action.keys === 'Enter' && it && it.formDef) return driver.submitForm(it, null);
      return undefined;
    },
    async close() { closed = true; },
    onLost(cb) { lostCbs.push(cb); return () => { const i = lostCbs.indexOf(cb); if (i >= 0) lostCbs.splice(i, 1); }; },
  };
  return driver;
}

module.exports = { createHtmlLiteDriver };
