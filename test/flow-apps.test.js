const test = require('node:test');
const assert = require('node:assert/strict');
const { FEATURED, cleanSlug, safeConnectUrl, createFlowApps } = require('../flow-apps');

function setup(over = {}) {
  const disk = {};
  const calls = [];
  let account = 'u1';
  const catalog = [
    { slug: 'gmail', name: 'Gmail', connected: true, accountId: 'ca_fixture_123456', disconnectMarker: 'a'.repeat(64) },
    { slug: 'googlecalendar', name: 'Google Calendar' },
    { slug: 'slack', name: 'Slack' },
    { slug: 'zoho', name: 'Zoho' },
  ];
  const request = async (path, opts = {}) => {
    calls.push({ path, ...opts });
    if (over.request) return over.request(path, opts);
    if (path.startsWith('/v1/composio/toolkits')) {
      const query = new URL(`http://x${path}`).searchParams;
      const search = query.get('search');
      const slugs = query.get('slugs')?.split(',');
      return { items: catalog.filter((i) => (!search || i.slug.includes(search)) && (!slugs || slugs.includes(i.slug))), cursor: search || slugs ? null : 'next' };
    }
    if (path === '/v1/composio/connect') return { redirectUrl: 'https://connect.example/auth?x=1' };
    if (path === '/v1/composio/disconnect-confirmed') return { outcome: 'removed-confirmed-connection' };
    return {};
  };
  const apps = createFlowApps({
    request,
    getAccountKey: () => account,
    ...(over.now && { now: over.now }),
    store: { read: (k) => disk[k] || [], write: (k, v) => { disk[k] = v; } },
  });
  return { apps, calls, disk, setAccount: (a) => { account = a; } };
}

test('slug and url validation', () => {
  assert.equal(cleanSlug('Gmail'), 'gmail');
  assert.equal(cleanSlug('../x'), '');
  assert.equal(safeConnectUrl('http://a.com'), '');
  assert.equal(safeConnectUrl('https://u:p@a.com'), '');
  assert.equal(safeConnectUrl('javascript:alert(1)'), '');
  assert.ok(safeConnectUrl('https://a.com/x'));
});

test('featured resolves only providers that exist', async () => {
  const { apps, calls } = setup();
  const list = await apps.featured();
  assert.equal(calls.length, 1);
  assert.deepEqual(list.map((i) => i.slug), ['gmail', 'googlecalendar', 'slack']);
  assert.ok(FEATURED.length === 6);
});

test('page passes search and cursor and returns cursor', async () => {
  const { apps, calls } = setup();
  const res = await apps.page({ search: 'zo', cursor: 'abc' });
  assert.match(calls[0].path, /search=zo/);
  assert.match(calls[0].path, /cursor=abc/);
  assert.equal(res.items[0].slug, 'zoho');
});

test('parallel identical catalog requests are coalesced and preserve opaque cursors', async () => {
  const {apps,calls}=setup(); const cursor='+/='.repeat(250);
  await Promise.all([apps.page({cursor}),apps.page({cursor})]);
  assert.equal(calls.length,1);
  assert.equal(new URL('http://x'+calls[0].path).searchParams.get('cursor'),cursor);
});

test('connect returns https url only', async () => {
  const { apps } = setup();
  assert.deepEqual(await apps.connect('gmail'), { url: 'https://connect.example/auth?x=1' });
  const bad = setup({ request: async () => ({ redirectUrl: 'file:///c:/x' }) });
  await assert.rejects(bad.apps.connect('gmail'));
  await assert.rejects(apps.connect('Bad Slug!'));
});

test('local disable does not call the server and is per account', async () => {
  const { apps, calls, setAccount } = setup();
  apps.setDisabled('gmail', true);
  assert.equal(calls.length, 0);
  assert.equal(apps.isDisabled('gmail'), true);
  setAccount('u2');
  assert.equal(apps.isDisabled('gmail'), false);
  setAccount('u1');
  assert.equal(apps.isDisabled('gmail'), true);
  apps.setDisabled('gmail', false);
  assert.equal(apps.isDisabled('gmail'), false);
});

test('account switch drops cached featured list', async () => {
  const { apps, calls, setAccount } = setup();
  await apps.featured();
  const n = calls.length;
  await apps.featured();
  assert.equal(calls.length, n);
  setAccount('u2');
  await apps.featured();
  assert.ok(calls.length > n);
});

test('signed out blocks everything', async () => {
  const { apps, setAccount } = setup();
  setAccount('');
  await assert.rejects(apps.page());
  await assert.rejects(apps.connect('gmail'));
  await assert.rejects(apps.disconnect('gmail'));
  assert.equal(apps.isDisabled('gmail'), false);
});

test('disconnect sends the exact catalog marker and verifies the outcome', async () => {
  const { apps, calls } = setup();
  const item = (await apps.page()).items.find(i => i.slug === 'gmail');
  assert.equal(item.connectionLabel, '123456');
  assert.equal(item.disconnectMarker, 'a'.repeat(64));
  await apps.disconnect(item.slug, item.disconnectMarker);
  assert.equal(calls.at(-1).path, '/v1/composio/disconnect-confirmed');
  assert.deepEqual(calls.at(-1).body, { toolkit: 'gmail', disconnectMarker: 'a'.repeat(64) });
});
test('missing or stale disconnect marker never falls back to slug-only deletion', async () => {
  const { apps, calls } = setup();
  await assert.rejects(apps.disconnect('gmail'), /refresh/i);
  await assert.rejects(apps.disconnect('gmail', 'invalid'), /refresh/i);
  assert.equal(calls.length, 0);
  const stale = setup({ request: async () => { throw Error('review required'); } });
  await assert.rejects(stale.apps.disconnect('gmail','b'.repeat(64)), /review required/);
  assert.deepEqual(stale.calls.map(c => c.path), ['/v1/composio/disconnect-confirmed']);
});

test('temporary featured failures are not cached as missing apps', async () => {
  let fail = true;
  const { apps } = setup({ request: async () => {
    if (fail) throw Object.assign(new Error('unavailable'), { status: 503 });
    return { items: [{ slug: 'gmail', name: 'Gmail', connected: true }] };
  } });
  assert.deepEqual(await apps.featured(), []);
  fail = false;
  assert.deepEqual((await apps.featured()).map(i => i.slug), ['gmail']);
});
test('an in-flight catalog request cannot expose previous account data', async () => {
  let release;
  const { apps, setAccount } = setup({ request: () => new Promise(resolve => { release = resolve; }) });
  const pending = apps.page();
  await Promise.resolve();
  setAccount('u2');
  release({ items: [{ slug: 'gmail', name: 'Gmail', connected: true }] });
  await assert.rejects(pending, /account changed/i);
});
test('renderer loads the primary catalog before optional featured apps', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8');
  const start = source.indexOf('async function loadApps(');
  const end = source.indexOf('// After the browser authorization', start);
  assert.ok(start >= 0 && end > start);
  const appsState = { seq: 0, search: '', cursor: null, all: [], featured: [] };
  const calls = [], messages = [];
  const window = { api: {
    appsList: async () => { calls.push('list'); return { ok: false, error: 'setup unconfirmed' }; },
    appsFeatured: async () => { calls.push('featured'); return { ok: true, items: [] }; },
  } };
  const loadApps = new Function('appsState', 'window', 'syncAppsGate', 'helpSay', 'renderApps',
    source.slice(start, end) + '\nreturn loadApps;')(appsState, window, () => {}, (_id, msg) => messages.push(msg), () => {});
  await loadApps();
  assert.deepEqual(calls, ['list']);
  assert.equal(messages.at(-1), 'setup unconfirmed');
  window.api.appsList = async () => { calls.push('list'); return { ok: true, items: [], cursor: null }; };
  await loadApps();
  assert.deepEqual(calls, ['list', 'list', 'featured']);
});


test('featured cache is short-lived and isolated from returned object mutations',async()=>{
  let now=100;
  const {apps,calls}=setup({now:()=>now});
  const first=await apps.featured();
  first[0].connected=false;
  assert.equal((await apps.featured())[0].connected,true);
  assert.equal(calls.length,1);
  now+=15_001;
  await apps.featured();
  assert.equal(calls.length,2);
  await apps.featured({refresh:true});
  assert.equal(calls.length,3);
});

test('catalogue requests begun before connection mutation cannot overwrite current state',async()=>{
  let resolveOld;
  const {apps}=setup({request:async(path)=>{
    if(path.startsWith('/v1/composio/toolkits')) return new Promise(resolve=>{resolveOld=resolve;});
    if(path==='/v1/composio/disconnect-confirmed')return {outcome:'removed-confirmed-connection'};
    throw Error('unexpected request');
  }});
  const old=apps.page();
  await Promise.resolve();
  await apps.disconnect('gmail','a'.repeat(64));
  resolveOld({items:[{slug:'gmail',connected:true}]});
  await assert.rejects(old,/catalogue changed/i);
});

test('round-trip account change fences the older same-account catalogue response',async()=>{
  let release;
  const {apps,setAccount}=setup({request:()=>new Promise(resolve=>{release=resolve;})});
  const pending=apps.page();
  await Promise.resolve();
  setAccount('u2'); apps.isDisabled('gmail');
  setAccount('u1'); apps.isDisabled('gmail');
  release({items:[{slug:'gmail',connected:true}]});
  await assert.rejects(pending,/catalogue changed/i);
});
