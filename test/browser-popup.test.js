'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function worker() {
  const tab = { id: 2, url: 'https://example.org/' };
  const messages = [];
  const event = () => ({ addListener(fn) { this.fire = fn; } });
  const port = { onMessage: event(), onDisconnect: event(), postMessage: msg => messages.push(msg), disconnect() {} };
  const chrome = {
    runtime: { onMessage: event(), getURL: name => 'chrome-extension://test/' + name, connectNative: () => port },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    debugger: { onDetach: event(), attach: async () => {}, detach: async () => {} },
    tabs: { onRemoved: event(), onUpdated: event(), query: async () => [tab], get: async () => tab }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../browser-extension/background.js'), 'utf8'), { chrome, URL });
  const send = cmd => new Promise(resolve => chrome.runtime.onMessage.fire(
    { cmd, tabId: 2, url: 'https://example.org/' }, { url: chrome.runtime.getURL('popup.html') }, resolve));
  return { send, tab, messages, chrome, port };
}

test('popup shares only the intended tab and stops on request', async () => {
  const { send, tab, messages } = worker();
  tab.id = 4;
  assert.ok((await send('share')).error);
  assert.equal(messages.length, 0);
  tab.id = 2;
  assert.equal((await send('share')).origin, 'https://example.org');
  assert.equal((await send('status')).tabId, 2);
  assert.equal((await send('stop')).tabId, undefined);
  assert.equal(messages.at(-1).type, 'lost');
});

test('changing site or losing the native host clears sharing', async () => {
  const { send, chrome, port } = worker();
  await send('share');
  chrome.tabs.onUpdated.fire(2, { url: 'https://example.net' });
  assert.equal((await send('status')).tabId, undefined);
  await send('share');
  port.onDisconnect.fire();
  assert.equal((await send('status')).tabId, undefined);
});
