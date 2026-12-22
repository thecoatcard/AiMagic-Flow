'use strict';

// Native messaging host. Chrome starts it when the Flow extension connects.
// It only relays frames between the extension (stdio) and the Flow main process (local pipe).
// It refuses to run for any caller other than the Flow extension, and the main process
// refuses any connection that does not send the current nonce.
const fs = require('node:fs');
const net = require('node:net');

const EXTENSION_ID = 'nogfgfbllbopmcmkhcmjcbadigbfomej';
const MAX_FRAME = 8 * 1024 * 1024;

function die(code) { process.exit(code); }

const origin = process.argv[2] || '';
if (origin !== `chrome-extension://${EXTENSION_ID}/`) die(2);

let info;
try { info = JSON.parse(fs.readFileSync(process.env.AIMAGIC_FLOW_BRIDGE_FILE, 'utf8')); } catch { die(3); }
if (!info || typeof info.pipe !== 'string' || typeof info.nonce !== 'string') die(3);

const socket = net.connect(info.pipe);
socket.on('error', () => die(4));
socket.on('close', () => die(0));
socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'hello', nonce: info.nonce })}\n`));

// Pipe to extension: one JSON line becomes one native messaging frame.
let lineBuf = '';
socket.setEncoding('utf8');
socket.on('data', (chunk) => {
  lineBuf += chunk;
  let i;
  while ((i = lineBuf.indexOf('\n')) >= 0) {
    const line = lineBuf.slice(0, i);
    lineBuf = lineBuf.slice(i + 1);
    if (!line) continue;
    const body = Buffer.from(line, 'utf8');
    if (body.length > 1024 * 1024) continue; // Chrome rejects larger host messages.
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    process.stdout.write(Buffer.concat([head, body]));
  }
});

// Extension to pipe: parse length-prefixed frames.
let inBuf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  inBuf = Buffer.concat([inBuf, chunk]);
  for (;;) {
    if (inBuf.length < 4) return;
    const len = inBuf.readUInt32LE(0);
    if (len > MAX_FRAME) die(5);
    if (inBuf.length < 4 + len) return;
    const text = inBuf.subarray(4, 4 + len).toString('utf8');
    inBuf = inBuf.subarray(4 + len);
    let compact;
    try { compact = JSON.stringify(JSON.parse(text)); } catch { continue; }
    socket.write(`${compact}\n`);
  }
});
process.stdin.on('end', () => die(0));
