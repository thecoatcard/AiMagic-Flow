'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

const {
  FLOW_OPERATIONS,
  LIVE_SUBPROTOCOL,
  GatewayError,
  streamFlowChat,
  generateFlow,
  checkFlowGatewayStatus,
  createFlowLiveSession,
} = require('../gateway-client');

function makeSseStream(chunks) {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
      } else {
        controller.close();
      }
    },
  });
}

// Minimal RFC 6455 WebSocket server over node:http for real loopback testing with globalThis.WebSocket.
function createLoopbackLiveServer(onSession) {
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

  function encodeFrame(opcode, payloadBuf) {
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payloadBuf]);
  }

  function decodeFrames(buf) {
    const frames = [];
    let offset = 0;
    while (offset + 2 <= buf.length) {
      const b0 = buf[offset];
      const b1 = buf[offset + 1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let pos = offset + 2;
      if (len === 126) {
        if (pos + 2 > buf.length) break;
        len = buf.readUInt16BE(pos);
        pos += 2;
      } else if (len === 127) {
        if (pos + 8 > buf.length) break;
        len = Number(buf.readBigUInt64BE(pos));
        pos += 8;
      }
      const maskLen = masked ? 4 : 0;
      if (pos + maskLen + len > buf.length) break;
      const mask = masked ? buf.subarray(pos, pos + 4) : null;
      pos += maskLen;
      const payload = Buffer.from(buf.subarray(pos, pos + len));
      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      frames.push({ opcode, payload });
      offset = pos + len;
    }
    return { frames, rest: buf.subarray(offset) };
  }

  const state = {
    httpRequests: [],
    upgradeRequests: [],
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? JSON.parse(rawBody) : null;
      state.httpRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });

      if (req.method === 'POST' && req.url === '/v1/ai/live/sessions') {
        res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          session_id: 'sess-live-001',
          ticket: 'opaque-ticket-xyz',
          ticket_expires_at: '2026-12-01T00:05:00.000Z',
          connect_path: '/v1/ai/live/connect',
          subprotocol: LIVE_SUBPROTOCOL,
          limits: { max_session_ms: 600000, max_audio_frame_bytes: 65536 },
        }));
        return;
      }

      if (req.method === 'DELETE' && req.url.startsWith('/v1/ai/live/sessions/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: 'sess-live-001', state: 'CANCELLED' }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  server.on('upgrade', (req, socket) => {
    state.upgradeRequests.push({
      url: req.url,
      headers: req.headers,
    });

    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      `Sec-WebSocket-Protocol: ${LIVE_SUBPROTOCOL}\r\n\r\n`
    );

    const conn = {
      sendJson(obj) {
        socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
      },
      close(code = 1000) {
        const b = Buffer.alloc(2);
        b.writeUInt16BE(code, 0);
        socket.write(encodeFrame(0x8, b));
        socket.end();
      },
      receivedText: [],
      receivedBinary: [],
    };

    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const { frames, rest } = decodeFrames(pending);
      pending = rest;
      for (const frame of frames) {
        if (frame.opcode === 0x1) {
          const msg = JSON.parse(frame.payload.toString('utf8'));
          conn.receivedText.push(msg);
          onSession(msg, null, conn);
        } else if (frame.opcode === 0x2) {
          conn.receivedBinary.push(frame.payload);
          onSession(null, frame.payload, conn);
        } else if (frame.opcode === 0x8) {
          socket.write(encodeFrame(0x8, frame.payload.subarray(0, 2)));
          socket.end();
        }
      }
    });
  });

  return { server, state };
}

test('streamFlowChat parses started, delta, and completed SSE events with Idempotency-Key and Bearer auth', async () => {
  let captured = null;
  const chunks = [];
  const events = [];

  const result = await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test/',
    accessToken: 'tok-chat-123',
    text: 'What is the latest Node release?',
    systemInstruction: 'Be concise.',
    history: [{ role: 'user', text: 'Hi' }, { role: 'model', text: 'Hello!' }],
    images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    tools: ['google_search'],
    idempotencyKey: 'idem-chat-1',
    onChunk: (chunk) => chunks.push(chunk),
    onEvent: (ev) => events.push(ev.event),
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        body: makeSseStream([
          'event: started\ndata: {"event_id":"e1","request_id":"req-1"}\n\n',
          'event: delta\ndata: {"event_id":"e2","request_id":"req-1","text":"Node 24 "}\n\n',
          'event: delta\ndata: {"event_id":"e3","request_id":"req-1","text":"is current."}\n\n',
          'event: completed\ndata: {"event_id":"e4","request_id":"req-1","model_used":"text_fast","usage":{"input_tokens":12,"output_tokens":5},"state":"SUCCEEDED"}\n\n',
        ]),
      };
    },
  });

  assert.equal(captured.url, 'https://gateway.aimagic.test/v1/ai/stream');
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers.Authorization, 'Bearer tok-chat-123');
  assert.equal(captured.options.headers['Idempotency-Key'], 'idem-chat-1');
  assert.equal(captured.options.headers.Accept, 'text/event-stream');
  assert.equal(captured.url.includes('tok-chat-123'), false);
  assert.deepEqual(captured.body, {
    operation: FLOW_OPERATIONS.CHAT,
    model: 'text_fast',
    input: {
      text: 'What is the latest Node release?',
      systemInstruction: 'Be concise.',
      history: [{ role: 'user', text: 'Hi' }, { role: 'model', text: 'Hello!' }],
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    },
    tools: ['google_search'],
  });
  assert.deepEqual(chunks, ['Node 24 ', 'is current.']);
  assert.deepEqual(events, ['started', 'delta', 'delta', 'completed']);
  assert.equal(result.text, 'Node 24 is current.');
  assert.equal(result.requestId, 'req-1');
  assert.equal(result.modelUsed, 'text_fast');
  assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 5 });
  assert.equal(result.aborted, false);
});

test('streamFlowChat surfaces SSE error events with partialText preserved', async () => {
  const chunks = [];
  await assert.rejects(
    streamFlowChat({
      gatewayUrl: 'https://gateway.aimagic.test',
      accessToken: 'tok-chat-err',
      text: 'Hello',
      onChunk: (c) => chunks.push(c),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        body: makeSseStream([
          'event: started\ndata: {"event_id":"e1","request_id":"req-err"}\n\n',
          'event: delta\ndata: {"event_id":"e2","request_id":"req-err","text":"Partial "}\n\n',
          'event: error\ndata: {"event_id":"e3","request_id":"req-err","code":"UPSTREAM_FAILED","error":"Upstream interrupted","state":"FAILED"}\n\n',
        ]),
      }),
    }),
    (err) => {
      assert.ok(err instanceof GatewayError);
      assert.equal(err.code, 'UPSTREAM_FAILED');
      assert.equal(err.requestId, 'req-err');
      assert.equal(err.state, 'FAILED');
      assert.equal(err.partialText, 'Partial ');
      return true;
    }
  );
  assert.deepEqual(chunks, ['Partial ']);
});

test('streamFlowChat aborts cleanly when AbortSignal cancels mid-stream', async () => {
  const controller = new AbortController();
  const chunks = [];

  const result = await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test',
    accessToken: 'tok-abort',
    text: 'Long answer',
    signal: controller.signal,
    onChunk: (c) => {
      chunks.push(c);
      controller.abort();
    },
    fetchImpl: async (_url, options) => {
      assert.equal(options.signal, controller.signal);
      return {
        ok: true,
        status: 200,
        body: makeSseStream([
          'event: started\ndata: {"event_id":"e1","request_id":"req-abort"}\n\n',
          'event: delta\ndata: {"event_id":"e2","request_id":"req-abort","text":"First "}\n\n',
          'event: delta\ndata: {"event_id":"e3","request_id":"req-abort","text":"Second"}\n\n',
        ]),
      };
    },
  });

  assert.deepEqual(chunks, ['First ']);
  assert.equal(result.aborted, true);
  assert.equal(result.state, 'CANCELLED');
  assert.equal(result.text, 'First ');
});

test('generateFlow handles flow_solve, flow_ask, flow_cleanup, and flow_command operations', async () => {
  const cases = [
    {
      operation: FLOW_OPERATIONS.SOLVE,
      text: 'Solve the MCQ',
      images: [{ mimeType: 'image/jpeg', data: '/9j/4AAQ' }],
      temperature: 0,
      tools: [],
      responseText: 'B) 42',
    },
    {
      operation: FLOW_OPERATIONS.ASK,
      text: 'Latest TypeScript version?',
      tools: ['google_search'],
      responseText: 'TypeScript 5.8',
    },
    {
      operation: FLOW_OPERATIONS.CLEANUP,
      text: 'um hello world uh',
      systemInstruction: 'Clean filler words.',
      tools: [],
      responseText: 'Hello world.',
    },
    {
      operation: FLOW_OPERATIONS.COMMAND,
      text: 'Make this formal: hey',
      tools: [],
      responseText: 'Hello,',
    },
  ];

  for (const tc of cases) {
    let seen;
    const res = await generateFlow({
      gatewayUrl: 'https://gateway.aimagic.test',
      accessToken: 'tok-gen',
      operation: tc.operation,
      text: tc.text,
      systemInstruction: tc.systemInstruction,
      images: tc.images,
      temperature: tc.temperature,
      tools: tc.tools,
      fetchImpl: async (url, options) => {
        seen = { url, headers: options.headers, body: JSON.parse(options.body) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            request_id: `req-${tc.operation}`,
            model_used: 'text_fast',
            text: tc.responseText,
            usage: { input_tokens: 10, output_tokens: 4 },
          }),
        };
      },
    });

    assert.equal(seen.url, 'https://gateway.aimagic.test/v1/ai/generate');
    assert.equal(seen.headers.Authorization, 'Bearer tok-gen');
    assert.ok(seen.headers['Idempotency-Key'].length > 0);
    assert.equal(seen.body.operation, tc.operation);
    assert.equal(seen.body.model, 'text_fast');
    assert.deepEqual(seen.body.tools, tc.tools);
    if (tc.images) assert.deepEqual(seen.body.input.images, tc.images);
    if (tc.temperature !== undefined) assert.equal(seen.body.input.temperature, tc.temperature);
    assert.equal(res.text, tc.responseText);
    assert.equal(res.requestId, `req-${tc.operation}`);
    assert.equal(res.modelUsed, 'text_fast');
  }
});

test('checkFlowGatewayStatus calls GET /v1/ai/status with Bearer auth', async () => {
  let seen;
  const status = await checkFlowGatewayStatus({
    gatewayUrl: 'https://gateway.aimagic.test',
    accessToken: 'tok-status',
    fetchImpl: async (url, options) => {
      seen = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'available',
          capabilities: { http: true, live: true },
        }),
      };
    },
  });

  assert.equal(seen.url, 'https://gateway.aimagic.test/v1/ai/status');
  assert.equal(seen.options.method, 'GET');
  assert.equal(seen.options.headers.Authorization, 'Bearer tok-status');
  assert.deepEqual(status, {
    status: 'available',
    capabilities: { http: true, live: true },
    raw: { status: 'available', capabilities: { http: true, live: true } },
  });
});

test('createFlowLiveSession completes aimagic-live.v1 session creation, WS handshake, binary audio, transcript, and clean close', async () => {
  const receivedFrames = [];
  const receivedBinary = [];

  const { server, state } = createLoopbackLiveServer((jsonMsg, binBuf, conn) => {
    if (jsonMsg) {
      receivedFrames.push(jsonMsg);
      if (jsonMsg.type === 'hello') {
        conn.sendJson({
          type: 'ready',
          session_id: jsonMsg.session_id,
          expires_at: '2026-12-01T00:15:00.000Z',
          auth_expires_at: '2026-12-01T00:30:00.000Z',
          limits: { max_session_ms: 600000, max_audio_frame_bytes: 65536 },
        });
      } else if (jsonMsg.type === 'audio_end') {
        conn.sendJson({ type: 'transcript', role: 'input', text: 'hello gateway', final: true });
        conn.sendJson({ type: 'turn_complete' });
      }
    } else if (binBuf) {
      receivedBinary.push(binBuf);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const gatewayUrl = `http://127.0.0.1:${port}`;

  try {
    const transcripts = [];
    let turnCompleted = false;
    let closedEvent = null;

    const closeDone = new Promise((resolve) => {
      createFlowLiveSession({
        gatewayUrl,
        accessToken: 'tok-live-999',
        installationId: 'inst-flow-42',
        idempotencyKey: 'idem-live-1',
        onTranscript: (frame) => transcripts.push(frame),
        onTurnComplete: () => { turnCompleted = true; },
        onClose: (ev) => {
          closedEvent = ev;
          resolve();
        },
      }).then(async (session) => {
        assert.equal(session.sessionId, 'sess-live-001');
        assert.deepEqual(session.limits, { max_session_ms: 600000, max_audio_frame_bytes: 65536 });

        // Reject odd-length PCM frames
        assert.throws(() => session.sendAudio(new Uint8Array([1, 2, 3])), /even byte length/i);

        // Send valid 16kHz 16-bit PCM audio + audio_end
        const pcm = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
        session.sendAudio(pcm);
        session.sendAudioEnd();

        // Wait briefly for transcript + turn_complete
        await new Promise((r) => setTimeout(r, 80));
        session.close();
      });
    });

    await closeDone;

    // Verify HTTP session creation
    assert.equal(state.httpRequests.length, 1);
    assert.equal(state.httpRequests[0].method, 'POST');
    assert.equal(state.httpRequests[0].url, '/v1/ai/live/sessions');
    assert.equal(state.httpRequests[0].headers.authorization, 'Bearer tok-live-999');
    assert.equal(state.httpRequests[0].headers['idempotency-key'], 'idem-live-1');
    assert.deepEqual(state.httpRequests[0].body, {
      operation: FLOW_OPERATIONS.LIVE,
      model: 'live_stt',
      tools: [],
    });

    // Verify WebSocket upgrade: no query string, subprotocols carry aimagic-live.v1 + ticket.<ticket>
    assert.equal(state.upgradeRequests.length, 1);
    assert.equal(state.upgradeRequests[0].url, '/v1/ai/live/connect');
    assert.equal(state.upgradeRequests[0].url.includes('?'), false);
    assert.equal(state.upgradeRequests[0].headers['sec-websocket-protocol'], 'aimagic-live.v1, ticket.opaque-ticket-xyz');

    // Verify protocol sequence
    assert.deepEqual(receivedFrames[0], {
      type: 'hello',
      session_id: 'sess-live-001',
      installation_id: 'inst-flow-42',
    });
    assert.equal(receivedBinary.length, 1);
    assert.deepEqual([...receivedBinary[0]], [0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    assert.deepEqual(receivedFrames[1], { type: 'audio_end' });
    assert.deepEqual(receivedFrames[2], { type: 'close' });
    assert.deepEqual(transcripts, [{ type: 'transcript', role: 'input', text: 'hello gateway', final: true }]);
    assert.equal(turnCompleted, true);
    assert.equal(closedEvent.code, 1000);
  } finally {
    server.close();
  }
});

test('gateway-client.js and main.js contain zero direct Google Gemini endpoints or SDK imports', () => {
  const root = path.join(__dirname, '..');
  for (const file of ['gateway-client.js', 'main.js']) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(src, /generativelanguage\.googleapis\.com/i, `${file} must not reference Google Gemini host`);
    assert.doesNotMatch(src, /@google\/genai/i, `${file} must not import @google/genai`);
    assert.doesNotMatch(src, /\bGoogleGenAI\b/, `${file} must not instantiate GoogleGenAI`);
    assert.doesNotMatch(src, /AIza[0-9A-Za-z_-]{20,}/, `${file} must not contain raw Google API keys`);
  }
});
