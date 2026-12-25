'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const main = fs.readFileSync(require.resolve('../main.js'), 'utf8');
const section = (source, from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, from);
  return source.slice(a, b);
};

// Execute the registered production IPC handlers against an isolated main-window
// and synthetic account, never touching a real provider or Electron session.
function fixture() {
  const calls = [], handlers = {};
  const mark = name => (...args) => { calls.push([name, ...args]); };
  const frame = {}, webContents = { mainFrame: frame };
  let destroyed = false;
  const win = { webContents, isDestroyed: () => destroyed };
  const oldAccount = { baseUrl: 'https://fixture.example', email: 'previous@example.test' };
  const env = {
    require:name=>{assert.equal(name,'./flow-private-usage-view');return require('../flow-private-usage-view');},
    fetchFlowUsage:mark('usage.read'),fetchFlowUsageEvents:mark('usage.events'),
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on: (name, fn) => { handlers[name] = fn; } },
    win,
    hasGatewayAuth: () => { calls.push(['hasAuth']); return true; },
    checkGatewayStatus: () => ({ ok: true }),
    getPublicSessionStatus: () => ({ authenticated: true, email: env.gatewayAuth.email }),
    gatewayAuth: oldAccount,
    DEFAULT_GATEWAY_URL: 'https://fixture.example',
    normalizeGatewayUrl: value => value,
    requestFlowOtp: async () => { calls.push(['otp']); return { email: 'next@example.test', gatewayUrl: 'https://fixture.example' }; },
    verifyFlowOtpAndLogin: async () => ({ gatewayUrl: 'https://fixture.example', user: { email: 'next@example.test' }, accessToken: 'synthetic', refreshToken: 'synthetic', installationId: 'fixture', accessExpiresIn: 900 }),
    signingOut: false, sessionGuard: { current: () => 1, isCurrent: n => n === 1, bump: mark('session.bump') },
    isSecureStorageAvailable: () => true, app: { getVersion: () => '1.0.30' },
    saveGatewaySession: mark('save'), scheduledTasks: { stop: mark('tasks.stop') },
    files: { clearLongCheckpoints: mark('checkpoints.clear') },
    liveVoiceService: { end: mark('voice.end') }, generatedFiles: { clear: mark('files.clear') },
    artifactOpener: { clear: mark('opener.clear') }, chatTitleGenerator: { cancel: mark('titles.cancel') },
    quickAsk: { cancelAll: mark('quick.cancel') }, quickAskPanel: { reset: mark('quick.reset') },
    refreshInFlight: null, abortAllRuns: mark('chat.abort'),
    readAloud: { stop: mark('speech.stop') }, flowEngine: { resetSession: mark('engine.reset') },
    resetEngineOwner:mark('engine.reset'),acceptEngineIdentity:mark('identity.accept'),
    flowApps: { clear: mark('apps.clear') }, controlController: { endSession: mark('control.end') },
    selectedWindowId: 'old-window',
    browserMode: { signOut: async () => { calls.push(['browser.signOut', env.gatewayAuth.email]); } },
    autoConsentGeneration: 1, flowApprovals: { cancelAll: mark('approvals.cancel') },
    composioTools: { clear: mark('composio.clear') }, toolContinuations: { clear: mark('continuations.clear') },
    controlTool: { clear: mark('controlTool.clear') }, authRestoring: true,
    scheduleGatewayRefresh: mark('refresh.schedule'), startWarmupLoop: mark('warmup'), notifySessionChanged: mark('session.notify'),
    friendlyAuthError: error => String(error),
  };
  const auth = section(main, '  const fromMainWindow =', '  const appsCall =');
  const capture = section(main, "  ipcMain.handle('capture',", "  ipcMain.handle('chat:read-aloud'");
  const settings = section(main, "  ipcMain.handle('account:stats'", "  ipcMain.handle('links:open-external'");
  vm.runInNewContext(auth + capture + settings, env);
  return { env, handlers, calls, top: { sender: webContents, senderFrame: frame }, sub: { sender: webContents, senderFrame: {} }, foreign: { sender: {}, senderFrame: frame }, destroy: () => { destroyed = true; } };
}

test('privileged account, capture, settings and voice IPC reject other windows/subframes and destroyed windows', async () => {
  const f = fixture();
  const names = [
    'auth:status', 'gateway:status', 'aimagic:key-test', 'auth:session-status', 'auth:request-otp', 'auth:verify-otp', 'auth:logout',
    'usage:summary', 'usage:events', 'announcements:list', 'referrals:get', 'referrals:gift', 'feedback:list', 'feedback:send',
    'capture', 'capture:list-windows', 'capture:diagnose', 'capture:window', 'account:stats', 'chat:voice-start', 'chat:voice-stop',
    'chat:voice-text', 'settings:get-startup', 'settings:set-startup', 'settings:theme', 'settings:window-opacity', 'settings:toast-opacity', 'flow:open-settings',
  ];
  for (const event of [f.sub, f.foreign]) {
    for (const name of names) {
      assert.equal(typeof f.handlers[name], 'function', name);
      const value = await f.handlers[name](event, {});
      assert.notEqual(value?.ok, true, name);
      assert.notEqual(value?.authenticated, true, name);
    }
  }
  assert.deepEqual(f.calls, [], 'untrusted frames invoked no privileged dependency');
  assert.equal(f.handlers['auth:status'](f.top), true);
  assert.equal(f.handlers['auth:session-status'](f.top).email, 'previous@example.test');
  f.destroy();
  assert.equal(f.handlers['auth:status'](f.top), false);
  const count = f.calls.length;
  await f.handlers['auth:verify-otp'](f.top, {});
  assert.equal(f.calls.length, count);
});

test('successful account replacement clears provider/control/approval state before notifying the new session', async () => {
  const f = fixture();
  const result = await f.handlers['auth:verify-otp'](f.top, { email: 'next@example.test', otp: 'fixture' });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.session.email, 'next@example.test');
  assert.equal(f.env.selectedWindowId, '');
  assert.equal(f.env.autoConsentGeneration, 2);
  assert.equal(f.env.gatewayAuth.email, 'next@example.test');
  const names = f.calls.map(x => x[0]), notify = names.indexOf('session.notify');
  for (const name of ['apps.clear', 'control.end', 'browser.signOut', 'approvals.cancel', 'composio.clear', 'continuations.clear', 'controlTool.clear', 'session.bump','engine.reset','identity.accept','voice.end','files.clear']) {
    assert.ok(names.indexOf(name) >= 0 && names.indexOf(name) < notify, name);
  }
  assert.deepEqual(f.calls.find(x => x[0] === 'browser.signOut'), ['browser.signOut', 'previous@example.test']);
});

test('oversized workflow seed with zero removable turns terminates without losing the original request', () => {
  const text = fs.readFileSync(require.resolve('../flow-composio-tools.js'), 'utf8');
  const source = section(text, 'function retainedReceipts(', 'async function runToolLoop(');
  const prompt = 'A'.repeat(185 * 1024);
  const result = vm.runInNewContext(source + '\nworkflowHistory([], prompt, [], []);', {
    prompt, byteLength: value => Buffer.byteLength(value), MAX_WORKFLOW_HISTORY_BYTES: 180 * 1024,
  }, { timeout: 500 });
  assert.equal(result.length, 1);
  assert.equal(result[0].text, prompt);
});

test('normalized catalog slug preserves account-local disable for mixed-case provider slug', async () => {
  const { createFlowApps } = require('../flow-apps');
  const apps = createFlowApps({ request: async () => ({ items: [{ slug: ' Gmail ', connected: true }] }), getAccountKey: () => 'fixture',
    store: { read: () => ['gmail'], write() {} } });
  const { items } = await apps.page();
  assert.equal(items.length, 1);
  assert.equal(items[0].slug, 'gmail');
  assert.equal(items[0].disabled, true);
});

test('news exact calendar dates cannot silently roll invalid dates; uppercase RSS numeric entities decode', () => {
  const { planNewsSearch, filterSearchArticles } = require('../chat-news-search');
  const { parseBingRss } = require('../chat-public-rss');
  const plan = planNewsSearch('AI news in 2024', [], { now: Date.parse('2026-12-23T12:00:00Z') });
  const row = date => ({ title: 'AI startup opens a new research center', url: 'https://news.example/articles/ai-startup-research-center-123456', snippet: date + ' - A public research announcement.' });
  for (const invalid of ['2024-02-31', 'Feb. 31, 2024', '31 Feb 2024']) assert.equal(filterSearchArticles([row(invalid)], plan, plan.topics[0]).length, 0, invalid);
  assert.equal(filterSearchArticles([row('2024-02-29')], plan, plan.topics[0])[0].publishedDate, '2024-02-29');
  const rss = '<rss><channel><item><title>AI research &#X41;</title><link>https://news.example/articles/ai-research-123456</link><description>Release &#X42; verified</description></item></channel></rss>';
  const result = parseBingRss(rss);
  assert.equal(result.results[0].title, 'AI research A');
  assert.equal(result.results[0].snippet, 'Release B verified');
});

test('late rejection of approval submission cannot overwrite an authoritative approved result', async () => {
  const { create } = require('../flow-approval-card');
  class Node {
    constructor() { this.children=[]; this.dataset={}; this.classList={add(){}}; this.handlers={}; }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute() {}
    addEventListener(name,fn) { this.handlers[name]=fn; }
    remove() { this.removed=true; }
  }
  let reject;
  const doc = { createElement: () => new Node(), createTextNode: text => ({textContent:text}) };
  const card = create(doc, { id:'card', callId:'call', chatId:'chat', kind:'composio', operation:'GMAIL_SEND_EMAIL', details:{fields:[],risk:'write'} },
    () => new Promise((_resolve,r) => { reject=r; }));
  const [actions,status] = card.el.children.slice(-2);
  actions.children[0].handlers.click();
  await Promise.resolve();
  card.end('approved');
  reject(Error('late transport failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /waiting for the action result/i);
  assert.equal(card.el.removed, undefined);
});
