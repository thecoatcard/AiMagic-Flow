const test = require('node:test');
const assert = require('node:assert/strict');
const { FEATURED, cleanSlug, safeConnectUrl, createFlowApps } = require('../flow-apps');

function setup(over = {}) {
  const disk = {};
  const calls = [];
  let account = 'u1';
  const catalog = [
    { slug: 'gmail', name: 'Gmail', connected: true, connectionState:'connected', accountId: 'ca_fixture_123456', disconnectMarker: 'a'.repeat(64) },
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
    return {};
  };
  const apps = createFlowApps({
    request,
    getAccountKey: () => account,
    ...(over.now && { now: over.now }),
    ...(over.connectionAttempts&&{connectionAttempts:over.connectionAttempts}),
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
  assert.equal(safeConnectUrl('https://a.com/x'),'');
  assert.ok(safeConnectUrl('https://connect.composio.dev/link/fixture'));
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

test('absent exact attempt capability fails closed, no legacy link or URL',async()=>{
  const {apps,calls}=setup();
  await assert.rejects(apps.connect('gmail'),{code:'COMPOSIO_CONNECTION_VERIFIER_REQUIRED'});
  await assert.rejects(apps.connect('Bad Slug!'));
  assert.equal(calls.length,0);
  const row=(await apps.page()).items.find(i=>i.slug==='gmail');
  assert.equal(row.connectReady,false);
});

test('unavailable trusted scope cannot break otherwise valid catalogue reads',async()=>{
  const {apps,calls}=setup({connectionAttempts:{getScope:()=>{throw Error('private scope locked')},
    journal:{read:()=>[],write:()=>{}},requestForScope:async()=>{throw Error('must not call')},openTrustedUrl:async()=>{throw Error('must not open')}}});
  const page=await apps.page();
  assert.ok(page.items.length);assert.ok(page.items.every(x=>x.connectReady===false));
  await assert.rejects(apps.connect('gmail'),{code:'COMPOSIO_CONNECTION_VERIFIER_REQUIRED'});
  assert.equal(calls.length,1);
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

test('marker-only disconnect unavailable even for a previously displayed exact account',async()=>{
  const {apps,calls}=setup();
  const item=(await apps.page()).items.find(i=>i.slug==='gmail');
  assert.equal(item.connectionLabel,'123456');
  assert.equal(item.disconnectMarker,null);
  for(const marker of [undefined,'invalid','a'.repeat(64)])
    await assert.rejects(apps.disconnect(item.slug,marker),{code:'COMPOSIO_APPROVAL_PROTOCOL_REQUIRED'});
  assert.equal(calls.length,1); // catalogue only, never delete
});

test('temporary featured failures are not cached as missing apps', async () => {
  let fail = true;
  const { apps } = setup({ request: async () => {
    if (fail) throw Object.assign(new Error('unavailable'), { status: 503 });
    return { items: [{ slug: 'gmail', name: 'Gmail', connected: true, connectionState:'connected' }] };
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
  release({ items: [{ slug: 'gmail', name: 'Gmail', connected: true, connectionState:'connected' }] });
  await assert.rejects(pending, /account changed/i);
});
test('renderer loads the primary catalog before optional featured apps', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8');
  const start = source.indexOf('async function loadApps(');
  const end = source.indexOf('// Poll only an opaque, owner-bound attempt handle', start);
  assert.ok(start >= 0 && end > start);
  const appsState = { seq: 0, search: '', cursor: null, all: [], featured: [] };
  const calls = [], messages = [];
  const window = { api: {
    appsList: async p => { assert.equal(p.ownerRevision,7);calls.push('list'); return { ok: false, error: 'setup unconfirmed' }; },
    appsFeatured: async () => { calls.push('featured'); return { ok: true, items: [] }; },
  } };
  const loadApps = new Function('appsState', 'window', 'syncAppsGate', 'helpSay', 'renderApps','acctSession',
    source.slice(start, end) + '\nreturn loadApps;')(appsState, window, () => {}, (_id, msg) => messages.push(msg), () => {},{privateStorageRevision:7});
  await loadApps();
  assert.deepEqual(calls, ['list']);
  assert.equal(messages.at(-1), 'setup unconfirmed');
  window.api.appsList = async p => { assert.equal(p.ownerRevision,7);calls.push('list'); return { ok: true, items: [], cursor: null }; };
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

test('catalogue requests begun before exact connection attempt cannot overwrite current state',async()=>{
  let resolveOld;
  const now=Date.parse('2026-12-24T00:00:00Z'),scope={issuer:'https://aimagic.example.invalid',accountId:'a'.repeat(24),installationId:'fixture-install',epoch:1,verified:true};
  let rows=[];const attemptId=require('node:crypto').randomUUID(),calls=[];
  const {apps}=setup({request:async(path)=>{
    if(path.startsWith('/v1/composio/toolkits'))return new Promise(resolve=>{resolveOld=resolve;});
    throw Error('unexpected request');
  },connectionAttempts:{getScope:()=>scope,now:()=>now,
    journal:{read:()=>structuredClone(rows),write:(_s,v)=>{rows=structuredClone(v)}},
    requestForScope:async(_s,path,opts)=>{calls.push(path);return {state:'callback_ready',attemptId,expiresAt:new Date(now+600000).toISOString(),redirectUrl:'https://connect.composio.dev/link/fixture'};},
    openTrustedUrl:async()=>true}});
  const old=apps.page();await Promise.resolve();
  const started=await apps.connect('gmail');
  assert.equal(started.state,'awaiting_authorization');
  assert.equal(calls[0],'/v1/composio/connect-attempt');
  assert.ok(!JSON.stringify(started).includes(attemptId));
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

test('unknown, contradicted and missing catalogue evidence cannot display connected or authorize reconnect',async()=>{
  const {apps}=setup({request:async()=>({items:[
    {slug:'gmail',connected:true,connectionState:'unknown',accountId:'fixture_111111'},
    {slug:'github',connected:true,connectionState:'disconnected',accountId:'fixture_222222'},
    {slug:'slack',connected:false,connectionState:'connected'},
    {slug:'notion',connected:true},
    {slug:'googledrive',connected:true,connectionState:'connected',accountId:'fixture_333333'},
  ]}),connectionAttempts:{unavailableReason:()=> 'authorization_not_configured'}});
  const items=(await apps.page()).items;
  for(const item of items.slice(0,4)){
    assert.equal(item.connected,false);assert.equal(item.connectionState,'unknown');assert.equal(item.connectionLabel,null);
    assert.equal(item.connectReady,false);assert.equal(item.connectBlockReason,'authorization_not_configured');
  }
  assert.equal(items[4].connected,true);assert.equal(items[4].connectionLabel,'333333');
});
test('explicit catalogue refresh abandons coalesced older reads and obtains a fresh status',async()=>{
  const waiting=[];const {apps,calls}=setup({request:()=>new Promise(resolve=>waiting.push(resolve))});
  const old=apps.page();await Promise.resolve();
  const fresh=apps.page({refresh:true});await Promise.resolve();
  assert.equal(calls.length,2);
  waiting[1]({items:[{slug:'gmail',connected:true,connectionState:'connected'}]});
  assert.equal((await fresh).items[0].connected,true);
  waiting[0]({items:[{slug:'gmail',connected:false,connectionState:'unknown'}]});
  await assert.rejects(old,/catalogue changed/i);
});

test('unknown non-noAuth items include a clear multi-account verification note without marking connected',async()=>{
  const {apps}=setup({request:async()=>({items:[
    {slug:'gmail',name:'Gmail',connected:false,connectionState:'unknown'},
    {slug:'calendar',name:'Calendar',connected:false,connectionState:'no-auth',isNoAuth:true},
    {slug:'github',name:'GitHub',connected:true,connectionState:'connected',accountId:'ca_fixture_999999'},
  ]})});
  const items=(await apps.page()).items;
  const gmail=items.find(i=>i.slug==='gmail');
  const calendar=items.find(i=>i.slug==='calendar');
  const github=items.find(i=>i.slug==='github');
  assert.equal(gmail.connected,false);
  assert.equal(gmail.connectionState,'unknown');
  assert.match(gmail.connectionNote,/multiple accounts|uniquely verified/i);
  assert.equal(calendar.connectionNote,undefined);
  assert.equal(github.connected,true);
  assert.equal(github.connectionLabel,'999999');
  assert.equal(github.connectionNote,undefined);
});

test('capabilities exposes fail-closed flags and actionable unsupportedReasons for restricted actions',async()=>{
  const {apps}=setup();
  const fallback=await apps.capabilities();
  assert.equal(fallback.version,1);
  assert.equal(fallback.readOnlyConnect,false);
  assert.deepEqual(fallback.toolkits,[]);
  for(const k of ['reconnect','disconnect','cloudWrites','gmailDraft','gmailSend']){
    assert.equal(fallback.capabilities[k],false);
    assert.ok(fallback.unsupportedReasons[k].length>10);
  }
  const {apps:withCaps}=setup({connectionAttempts:{
    getCapabilities:()=>({
      version:1,
      readOnlyConnect:true,
      toolkits:['gmail','github','notion','googlesheets','googledrive'],
      capabilities:{readOnlyConnect:true,reconnect:false,disconnect:false,cloudWrites:false,gmailDraft:false,gmailSend:false},
      unsupportedReasons:{reconnect:'Reconnect disabled on QA build.',disconnect:'Disconnect requires approval.',cloudWrites:'Writes disabled.',gmailDraft:'Draft disabled.',gmailSend:'Send disabled.'},
    }),
  }});
  const caps=await withCaps.capabilities();
  assert.equal(caps.readOnlyConnect,true);
  assert.equal(caps.toolkits.length,5);
  assert.equal(caps.unsupportedReasons.reconnect,'Reconnect disabled on QA build.');
  assert.equal(caps.unsupportedReasons.readOnlyConnect,'');
});
