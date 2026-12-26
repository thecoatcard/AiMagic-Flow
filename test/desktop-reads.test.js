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

test('owner-bound connection-status polls never overlap or update after replacement or sign-out', async () => {
  const js = source('renderer.js');
  const state = {};
  const polls = [], updates = [];
  let tick, session = {};
  const window = { api: { appsConnectionStatus: (handle,revision) => new Promise(resolve => polls.push({ handle,revision,resolve })) } };
  const watch = new Function('appsState','window','helpSay','showAttempt','setInterval','clearInterval','acctSession','accountActionScope','pageIsActive',
    js.slice(js.indexOf('function stopAttemptWatch('), js.indexOf('function renderAttempt(')) +
    js.slice(js.indexOf('function watchConnection('), js.indexOf('async function connectApp(')) + '\nreturn watchConnection;')(
    state, window, () => {}, result => {updates.push(result.handle);return true;}, fn => tick = fn, () => {},
    {privateStorageRevision:1}, () => {const captured=session;return () => session===captured;}, () => true);
  watch('attempt1');
  const old = tick();
  tick();
  tick();
  assert.equal(polls.length, 1);
  assert.equal(polls[0].revision, 1);
  watch('attempt2');
  polls.shift().resolve({ok:true,handle:'attempt1'});
  await old;
  assert.equal(updates.length, 0);
  const pending = tick();
  session = {};
  polls.shift().resolve({ok:true,handle:'attempt2'});
  await pending;
  assert.equal(updates.length, 0);
  watch('attempt3');
  const last = tick();
  polls.shift().resolve({ok:true,handle:'attempt3'});
  await last;
  assert.deepEqual(updates, ['attempt3']);
});

test('account GETs share only a pending path within one login and never cross writes', async () => {
  const js = source('main.js');
  const calls = [];
  let session = {};
  const api = new Function('requireSignedInGatewayAuth', 'requestFlowApi', 'formatGatewayError', 'sessionGuard', 'SIGN_IN_REQUIRED_MSG',
    js.slice(js.indexOf('// Account routes'), js.indexOf('const cleanText =', js.indexOf('// Account routes'))) + '\nreturn accountApi;')(
    () => {const captured=session;return {accessToken:'token',isCurrent:()=>captured===session};}, opts => new Promise((resolve, reject) => calls.push({ opts, resolve, reject })), String,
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

test('reply timing records only the first real text on the exact reply host, with no message data', () => {
  const js = source('renderer.js');
  const host = {}, previous = {};
  const metrics = [], map = new WeakMap([[host,0],[previous,2]]);
  const measure = new Function('chatSendTimes', 'chatStreamEl', 'window',
    js.slice(js.indexOf('function measureFirstChatText('), js.indexOf('function paintChatMarkdown(')) + '\nreturn measureFirstChatText;')(
    map, host, { performance: { measure: (...args) => metrics.push(args) } });
  const view=(textContent,plain=false)=>({textContent,classList:{contains:()=>plain}});
  measure(previous, view('history'));
  measure(host, view(' '));
  measure(host, view('Rendering visual…',true));
  assert.equal(metrics.length, 0);
  measure(host, view('private reply'));
  measure(host, view('another chunk'));
  assert.deepEqual(metrics, [['flow.chat.send-to-first-text', { start: 0 }]]);
});
