'use strict';

// Main-process side of the existing-browser path. The native messaging host connects here over a
// local pipe. The first line it sends must carry the current random nonce, or the connection is dropped.
// Only one host connection is accepted at a time. Nothing here logs page data or arguments.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const MAX_LINE = 8 * 1024 * 1024;

function createBrowserBridge({ bridgeFile, pipeName, requestTimeoutMs = 15000 } = {}) {
  if (!bridgeFile) throw new TypeError('bridgeFile is required');
  const events = new EventEmitter();
  let server = null;
  let conn = null;          // authenticated socket
  let nonce = '';
  let nextId = 1;
  let selection = null;     // { tabId, url, title } once the user picked a tab
  const pending = new Map();

  const pipe = () => pipeName || (process.platform === 'win32'
    ? `\\\\.\\pipe\\aimagic-flow-browser-${crypto.randomBytes(8).toString('hex')}`
    : path.join(os.tmpdir(), `aimagic-flow-browser-${crypto.randomBytes(8).toString('hex')}.sock`));

  function failPending(error) {
    for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ error }); pending.delete(id); }
  }

  function dropConnection(reason, notify) {
    const c = conn;
    conn = null;
    const had = !!selection;
    selection = null;
    failPending('lost');
    try { c && c.destroy(); } catch {}
    if (notify && (c || had)) events.emit('lost', reason);
  }

  function onLine(socket, line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.id === 'number' && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      p.resolve(msg.error ? { error: String(msg.error).slice(0, 60) } : { ok: true, result: msg.result });
      return;
    }
    if (msg.type === 'selected' && Number.isInteger(msg.tabId)) {
      selection = { tabId: msg.tabId, url: String(msg.url || '').slice(0, 2048), title: String(msg.title || '').slice(0, 160) };
      events.emit('selected', selection);
    } else if (msg.type === 'lost') {
      const reason = String(msg.reason || 'lost').slice(0, 40);
      selection = null;
      failPending('lost');
      events.emit('lost', reason);
    } else if (msg.type === 'error') {
      events.emit('error-message', String(msg.error || 'error').slice(0, 60));
    }
  }

  function accept(socket) {
    let buf = '';
    let authed = false;
    const timer = setTimeout(() => { if (!authed) socket.destroy(); }, 5000);
    timer.unref?.();
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) { socket.destroy(); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!authed) {
          let hello;
          try { hello = JSON.parse(line); } catch { socket.destroy(); return; }
          const given = Buffer.from(String(hello?.nonce || ''));
          const want = Buffer.from(nonce);
          if (hello?.type !== 'hello' || given.length !== want.length || !crypto.timingSafeEqual(given, want) || conn) {
            socket.destroy();
            return;
          }
          authed = true;
          clearTimeout(timer);
          conn = socket;
          events.emit('connected');
          continue;
        }
        if (socket === conn) onLine(socket, line);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(timer);
      if (socket === conn) dropConnection('extension_disconnected', true);
    });
  }

  async function start() {
    if (server) return { ok: true };
    nonce = crypto.randomBytes(24).toString('hex');
    const name = pipe();
    await new Promise((resolve, reject) => {
      const s = net.createServer(accept);
      s.once('error', reject);
      s.listen(name, () => { server = s; s.off('error', reject); resolve(); });
    });
    fs.mkdirSync(path.dirname(bridgeFile), { recursive: true });
    fs.writeFileSync(bridgeFile, JSON.stringify({ pipe: name, nonce }), { mode: 0o600 });
    return { ok: true, pipe: name };
  }

  async function stop() {
    dropConnection('stopped', false);
    const s = server;
    server = null;
    nonce = '';
    try { fs.rmSync(bridgeFile, { force: true }); } catch {}
    if (s) await new Promise((r) => s.close(() => r()));
  }

  function request(cmd, args, { timeoutMs = requestTimeoutMs } = {}) {
    if (!conn) return Promise.resolve({ error: 'lost' });
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(id); resolve({ error: 'timeout' }); }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, timer });
      try { conn.write(`${JSON.stringify({ id, cmd, args })}\n`); } catch { pending.delete(id); clearTimeout(timer); resolve({ error: 'lost' }); }
    });
  }

  return {
    start, stop, request,
    on: (n, fn) => { events.on(n, fn); return () => events.off(n, fn); },
    isConnected: () => !!conn,
    getSelection: () => selection,
    isRunning: () => !!server,
  };
}

module.exports = { createBrowserBridge };
