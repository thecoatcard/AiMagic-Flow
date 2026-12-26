'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const source = name => fs.readFileSync(require.resolve('../' + name), 'utf8');

test('startup shares concurrent gate IPC only until settlement, mutation or session change', async () => {
  const ipc = new EventEmitter();
  let api;
  const calls = [];
  ipc.invoke = async ch => { calls.push(ch); return calls.length; };
  new Function('require', source('preload.js'))(() => ({
    ipcRenderer: ipc, contextBridge: { exposeInMainWorld(name, value) { if (name === 'api') api = value; } },
  }));
  const burst = () => Promise.all([api.getGates(), api.getGates(), api.getGates()]);
  await burst();
  assert.equal(calls.length, 1);
  const old = api.getGates();
  api.setGate('apps', false);
  const fresh = api.getGates();
  ipc.emit('auth:session-changed');
  const next = api.getGates();
  assert.deepEqual(await Promise.all([old, fresh, next]), [2, 4, 5]);
  await burst();
  assert.equal(calls.length, 6);
});

test('connection polls never overlap or update after a replacement or sign-out', async () => {
  const js = source('renderer.js');
  const state = {};
  const polls = [], loads = [];
  let tick;
  const window = { api: { appsList: () => new Promise(resolve => polls.push(resolve)) } };
  const watch = new Function('appsState','window','helpSay','loadApps','setInterval','clearInterval',
    js.slice(js.indexOf('function watchConnection('), js.indexOf('async function connectApp(')) + '\nreturn watchConnection;')(
    state, window, () => {}, opts => loads.push(opts), fn => tick = fn, () => {});
  const success = { ok:true, items:[{slug:'app', connected:true}] };
  watch('app');
  const old = tick();
  tick();
  tick();
  assert.equal(polls.length, 1);
  watch('app');
  polls.shift()(success);
  await old;
  assert.equal(loads.length, 0);
  const pending = tick();
  state.pollTimer = 0;
  polls.shift()(success);
  await pending;
  assert.equal(loads.length, 0);
  watch('app');
  const last = tick();
  polls.shift()(success);
  await last;
  assert.deepEqual(loads, [{refresh:true}]);
});

test('account GETs share only a pending path within one login and never cross writes', async () => {
  const js = source('main.js');
  const calls = [];
  let session = {};
  const api = new Function('requireSignedInGatewayAuth', 'requestFlowApi', 'formatGatewayError', 'sessionGuard', 'SIGN_IN_REQUIRED_MSG',
    js.slice(js.indexOf('// Account routes'), js.indexOf('const cleanText =', js.indexOf('// Account routes'))) + '\nreturn accountApi;')(
    () => ({ accessToken: 'token' }), opts => new Promise((resolve, reject) => calls.push({ opts, resolve, reject })), String,
    {current: () => session, isCurrent: value => value === session}, 'Session changed');
  const first = [api('/a'), api('/a'), api('/a')];
  assert.equal(calls.length, 1);
  const different = api('/b');
  session = {};
  const next = api('/a');
  const writes = [api('/a', { method:'POST' }), api('/a', { method:'POST' })];
  const during = api('/a');
  assert.equal(calls.length, 6);
  for (const c of calls) c.resolve({});
  for (const result of await Promise.all([...first, different])) assert.match(result.error, /Session changed/);
  for (const result of await Promise.all([next, ...writes, during])) assert.equal(result.ok, true);
  const failed = api('/a');
  calls.at(-1).reject(new Error('offline'));
  assert.equal((await failed).ok, false);
  const retry = api('/a');
  assert.equal(calls.length, 8);
  calls.at(-1).resolve({});
  assert.equal((await retry).ok, true);
});

test('reply timing records only the first rendered nonempty text, with no message data', () => {
  const js = source('renderer.js');
  const host = {};
  const metrics = [];
  const measure = new Function('chatSendTime', 'chatStreamEl', 'window',
    js.slice(js.indexOf('function measureFirstChatText('), js.indexOf('function paintChatMarkdown(')) + '\nreturn measureFirstChatText;')(
    0, host, { performance: { measure: (...args) => metrics.push(args) } });
  measure({}, { textContent: 'history' });
  measure(host, { textContent: ' ' });
  assert.equal(metrics.length, 0);
  measure(host, { textContent: 'private reply' });
  measure(host, { textContent: 'another chunk' });
  assert.deepEqual(metrics, [['flow.chat.send-to-first-text', { start: 0 }]]);
});
