const test = require('node:test');
const assert = require('node:assert/strict');
const { FEATURED, cleanSlug, safeConnectUrl, createFlowApps } = require('../flow-apps');

function setup(over = {}) {
  const disk = {};
  const calls = [];
  let account = 'u1';
  const catalog = [
    { slug: 'gmail', name: 'Gmail', connected: true },
    { slug: 'googlecalendar', name: 'Google Calendar' },
    { slug: 'slack', name: 'Slack' },
    { slug: 'zoho', name: 'Zoho' },
  ];
  const request = async (path, opts = {}) => {
    calls.push({ path, ...opts });
    if (over.request) return over.request(path, opts);
    if (path.startsWith('/v1/composio/toolkits')) {
      const search = new URL(`http://x${path}`).searchParams.get('search');
      return { items: catalog.filter((i) => !search || i.slug.includes(search)), cursor: search ? null : 'next' };
    }
    if (path === '/v1/composio/connect') return { redirectUrl: 'https://connect.example/auth?x=1' };
    return {};
  };
  const apps = createFlowApps({
    request,
    getAccountKey: () => account,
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
  const { apps } = setup();
  const list = await apps.featured();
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

test('disconnect posts to server', async () => {
  const { apps, calls } = setup();
  await apps.disconnect('gmail');
  assert.equal(calls.at(-1).path, '/v1/composio/disconnect');
  assert.deepEqual(calls.at(-1).body, { toolkit: 'gmail' });
});
