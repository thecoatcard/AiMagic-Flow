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
  fetchWithRetry,
  isBareChatGreeting,
  streamFlowChat,
  generateFlow,
  checkFlowGatewayStatus,
  fetchFlowCapabilities,
  fetchFlowRequestStatus,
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
function createLoopbackLiveServer(onSession,installationId='inst-flow-42') {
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
          session_id:'sess-live-001',installation_id:installationId,
          ticket: 'opaque-ticket-xyz',
          ticket_expires_at:new Date(Date.now()+60000).toISOString(),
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
      sendBinary(bytes) {
        socket.write(encodeFrame(0x2, Buffer.from(bytes)));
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
      assert.ok(options.signal instanceof AbortSignal);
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

test('generateFlow does not turn a replayed state-only response into an empty answer', async () => {
  await assert.rejects(
    generateFlow({
      gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok',
      operation: FLOW_OPERATIONS.SOLVE, text: 'solve',
      fetchImpl: async () => ({
        ok: true, status: 202,
        json: async () => ({ request_id: '11111111-1111-4111-8111-111111111111', state: 'DISPATCHING' }),
      }),
    }),
    (err) => err.code === 'REQUEST_PENDING' && err.state === 'DISPATCHING' && !!err.requestId,
  );
});

test('capability discovery and request status use the authenticated v2 endpoints', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/v1/ai/models')) {
      return jsonResponse(200, { policy_version:'2026-12-22.1',product:'flow',operations:[{operation:'flow_chat',kind:'stream',enabled:true,models:['text_fast'],tools:[],limits:{max_input_bytes:49152}}] });
    }
    return jsonResponse(200, {
      request_id: '11111111-1111-4111-8111-111111111111', state: 'SUCCEEDED', operation: 'flow_solve', usage: null,
    });
  };
  const auth = { gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', fetchImpl };
  const models = await fetchFlowCapabilities(auth);
  const status = await fetchFlowRequestStatus({ ...auth, requestId: '11111111-1111-4111-8111-111111111111' });
  assert.equal(models.product, 'flow');
  assert.equal(status.state, 'SUCCEEDED');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer tok');
  assert.match(calls[1].url, /\/v1\/ai\/requests\/11111111-1111-4111-8111-111111111111$/);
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
          expires_at:new Date(Date.now()+60000).toISOString(),
          auth_expires_at:new Date(Date.now()+60000).toISOString(),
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

// ---- Sign-in, refresh, logout and usage ------------------------------------------------------------------------

const {
  requestFlowOtp,
  verifyFlowOtpAndLogin,
  refreshFlowSession,
  logoutFlowSession,
  fetchFlowUsage,
  fetchFlowUsageEvents,
  summarizeFlowUsage,
} = require('../gateway-client');

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    return handler(String(url), init, calls.length);
  };
  return { calls, fetchImpl };
}

test('OTP login registers a flow installation with the legacy token and returns the v2 session', async () => {
  const { calls, fetchImpl } = recordingFetch((url) => {
    if (url.endsWith('/auth/login')) return jsonResponse(200, { ok: true });
    if (url.endsWith('/auth/verify')) return jsonResponse(200, { token: 'legacy-token', user: { email: 'a@b.com' } });
    return jsonResponse(200, {
      installation_id: 'inst-1',
      product: 'flow',
      access_token: 'acc-1',
      access_expires_in: 900,
      refresh_token: 'ref-1',
      refresh_expires_at: '2099-01-01T00:00:00Z',
      user: { email: 'a@b.com', role: 'user', plan: 'free' },
    });
  });

  const otp = await requestFlowOtp({ gatewayUrl: 'https://api.example.com/', email: ' A@B.com ', fetchImpl });
  assert.equal(otp.email, 'a@b.com');
  assert.equal(calls[0].url, 'https://api.example.com/auth/login');
  assert.deepEqual(calls[0].body, { email: 'a@b.com' });

  const session = await verifyFlowOtpAndLogin({
    gatewayUrl: 'https://api.example.com',
    email: 'a@b.com',
    otp: '123456',
    platform: 'win32',
    version: '2.0.0',
    fetchImpl,
  });
  assert.deepEqual(calls[1].body, { email: 'a@b.com', otp: '123456', client: 'flow' });
  assert.equal(calls[2].url, 'https://api.example.com/auth/v2/installations/session');
  assert.equal(calls[2].init.headers.Authorization, 'Bearer legacy-token');
  assert.deepEqual(calls[2].body, { product: 'flow', platform: 'windows', version: '2.0.0' });
  assert.equal(session.installationId, 'inst-1');
  assert.equal(session.accessToken, 'acc-1');
  assert.equal(session.refreshToken, 'ref-1');
  assert.equal(session.accessExpiresIn, 900);
});

test('OTP login surfaces a wrong code as an error with the server message and status', async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse(401, { code: 'OTP_INVALID', error: 'Invalid code' }));
  await assert.rejects(
    verifyFlowOtpAndLogin({ gatewayUrl: 'https://api.example.com', email: 'a@b.com', otp: '000000', fetchImpl }),
    (err) => err instanceof GatewayError && err.status === 401 && err.code === 'OTP_INVALID' && err.message === 'Invalid code',
  );
});

test('refreshFlowSession sends the refresh token and installation id and returns the rotated pair', async () => {
  const { calls, fetchImpl } = recordingFetch(() =>
    jsonResponse(200, { installation_id: 'inst-1', access_token: 'acc-2', refresh_token: 'ref-2', access_expires_in: 900 }));
  const next = await refreshFlowSession({
    gatewayUrl: 'https://api.example.com',
    refreshToken: 'ref-1',
    installationId: 'inst-1',
    fetchImpl,
  });
  assert.equal(calls[0].url, 'https://api.example.com/auth/v2/installations/refresh');
  assert.deepEqual(calls[0].body, { refresh_token: 'ref-1', installation_id: 'inst-1' });
  assert.equal(next.accessToken, 'acc-2');
  assert.equal(next.refreshToken, 'ref-2');
  assert.notEqual(next.refreshToken, 'ref-1');
});

test('refreshFlowSession rejects a response without rotated tokens and an invalid refresh token', async () => {
  const missing = recordingFetch(() => jsonResponse(200, { access_token: 'only-access' }));
  await assert.rejects(
    refreshFlowSession({ gatewayUrl: 'https://api.example.com', refreshToken: 'r', installationId: 'i', fetchImpl: missing.fetchImpl }),
    (err) => err.code === 'GATEWAY_ERROR',
  );
  const denied = recordingFetch(() => jsonResponse(401, { error: 'Invalid refresh token' }));
  await assert.rejects(
    refreshFlowSession({ gatewayUrl: 'https://api.example.com', refreshToken: 'r', installationId: 'i', fetchImpl: denied.fetchImpl }),
    (err) => err.status === 401 && err.code === 'UNAUTHORIZED',
  );
});

test('logoutFlowSession revokes the installation on the server', async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(200, { ok: true }));
  const res = await logoutFlowSession({
    gatewayUrl: 'https://api.example.com',
    refreshToken: 'ref-1',
    installationId: 'inst-1',
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, 'https://api.example.com/auth/v2/installations/logout');
  assert.deepEqual(calls[0].body, { refresh_token: 'ref-1', installation_id: 'inst-1' });
  await assert.rejects(
    logoutFlowSession({ gatewayUrl: 'https://api.example.com', refreshToken: '', installationId: '', fetchImpl }),
    (err) => err.code === 'INVALID_REQUEST',
  );
});

test('a 401 on a usage call refreshes once and retries with the new access token', async () => {
  const { calls, fetchImpl } = recordingFetch((_url, init) =>
    init.headers.Authorization === 'Bearer old'
      ? jsonResponse(401, { code: 'UNAUTHORIZED', error: 'expired' })
      : jsonResponse(200, { observed: { event_count: 2, counters: { input_tokens: 10, output_tokens: 5 } } }));
  let refreshes = 0;
  const payload = await fetchFlowUsage({
    gatewayUrl: 'https://api.example.com',
    accessToken: 'old',
    from: '2026-12-01T00:00:00.000Z',
    onUnauthorizedRefresh: async () => {
      refreshes += 1;
      return 'new';
    },
    fetchImpl,
  });
  assert.equal(refreshes, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/v1\/ai\/usage\?from=2026-12-01/);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer new');
  assert.equal(payload.observed.event_count, 2);
});

test('a failed refresh leaves the original 401 as an UNAUTHORIZED error', async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(401, { error: 'expired' }));
  await assert.rejects(
    fetchFlowUsageEvents({
      gatewayUrl: 'https://api.example.com',
      accessToken: 'old',
      limit: 5,
      onUnauthorizedRefresh: async () => null,
      fetchImpl,
    }),
    (err) => err.status === 401 && err.code === 'UNAUTHORIZED',
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/ai\/usage\/events\?limit=5$/);
});

test('usage calls reject malformed successful responses but preserve real zero and empty history', async () => {
  const base = { gatewayUrl: 'https://api.example.com', accessToken: 'access' };
  for (const method of [fetchFlowUsage, fetchFlowUsageEvents]) {
    for (const body of ['<html>', '{}', 'null']) {
      await assert.rejects(method({ ...base, fetchImpl: async () => new Response(body) }),
        (error) => error.code === 'INVALID_RESPONSE');
    }
  }
  const usage = await fetchFlowUsage({ ...base, fetchImpl: async () => jsonResponse(200, { observed: { event_count: 0 } }) });
  const history = await fetchFlowUsageEvents({ ...base, fetchImpl: async () => jsonResponse(200, { events: [] }) });
  assert.equal(usage.observed.event_count, 0);
  assert.deepEqual(history.events, []);
});

test('usage calls refuse to run without an access token', async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(200, {}));
  await assert.rejects(
    fetchFlowUsage({ gatewayUrl: 'https://api.example.com', accessToken: '', fetchImpl }),
    (err) => err.status === 401,
  );
  assert.equal(calls.length, 0);
});

test('summarizeFlowUsage totals requests and tokens across observed and estimated usage', () => {
  const s = summarizeFlowUsage({
    from: 'a',
    to: 'b',
    observed: { event_count: 3, counters: { input_tokens: 100, output_tokens: 40, total_tokens: 140 } },
    estimated: { event_count: 1, counters: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } },
    missing: { event_count: 2 },
  });
  assert.equal(s.requests, null);
  assert.equal(s.attempts, 6);
  const fresh = summarizeFlowUsage({ request_count: 2, attempt_count: 6 });
  assert.equal(fresh.requests, 2);
  assert.equal(fresh.attempts, 6);
  assert.equal(summarizeFlowUsage({ request_count: 0 }).requests, 0);
  assert.equal(s.inputTokens, 110);
  assert.equal(s.outputTokens, 45);
  assert.equal(s.totalTokens, 155);
  assert.equal(s.estimatedAttempts, 1);
  assert.equal(s.missingAttempts, 2);
  const empty = summarizeFlowUsage({});
  assert.equal(empty.requests, null);
  assert.equal(empty.attempts, 0);
  assert.equal(empty.totalTokens, 0);
});

// ---- main.js wiring (Electron is not loadable here, so the source is checked) ------------------------------------

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r/g, '');

function extractFunction(name) {
  const start = mainSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `main.js defines ${name}`);
  const open = mainSource.indexOf('{', mainSource.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < mainSource.length; i += 1) {
    if (mainSource[i] === '{') depth += 1;
    if (mainSource[i] === '}' && --depth === 0) return mainSource.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name}`);
}

test('formatGatewayError names the real cause instead of one generic outage message', () => {
  const { friendlyAuthError } = require('../auth-messages');
  const { formatGatewayError } = new Function(
    `${extractFunction('formatGatewayError')}\nreturn { formatGatewayError };`,
  )();
  const signedOut = formatGatewayError({ status: 401, code: 'UNAUTHORIZED', message: 'x' });
  const quota = formatGatewayError({ status: 429, code: 'RATE_LIMITED', message: 'x' });
  const denied = formatGatewayError({ status: 403, code: 'FORBIDDEN', message: 'x' });
  const outage = formatGatewayError({ status: 503, code: 'GATEWAY_UNAVAILABLE', message: 'x' });
  const offline = formatGatewayError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
  assert.match(signedOut, /sign in again/i);
  assert.match(quota, /quota|rate limit/i);
  assert.match(denied, /not enabled/i);
  assert.match(outage, /temporarily unavailable/);
  assert.match(offline, /Cannot reach/);
  assert.match(formatGatewayError({ status: 503, code: 'COMPOSIO_SESSION_PENDING' }), /being prepared/i);
  assert.match(formatGatewayError({ status: 503, code: 'COMPOSIO_SESSION_UNCONFIRMED' }), /contact support before reconnecting/i);
  assert.match(formatGatewayError({ status: 429, code: 'COMPOSIO_LIMIT' }), /connected-app usage limit/i);
  assert.equal(new Set([signedOut, quota, denied, outage, offline]).size, 5);
  // A 401 or 429 carrying the outage code is still reported by status.
  assert.match(formatGatewayError({ status: 401, code: 'GATEWAY_UNAVAILABLE', message: 'x' }), /sign in again/i);
  assert.match(formatGatewayError({ status: 429, code: 'GATEWAY_UNAVAILABLE', message: 'x' }), /quota/i);
  // Unknown failures keep their own message.
  assert.equal(formatGatewayError({ status: 500, code: 'BOOM', message: 'Provider failed' }), 'Provider failed');
  // Login shows fixed friendly text, never the server's raw words.
  assert.match(friendlyAuthError({ status: 401, code: 'OTP_INVALID', message: 'invalid_otp' }), /not correct/);
});

test('every AI path in main.js is gated on a signed-in session', () => {
  assert.match(extractFunction('requireSignedInGatewayAuth'), /SIGN_IN_REQUIRED_MSG/);
  const wrapper=extractFunction('startChat');
  assert.match(wrapper,/engineOwnerSession\.capture\(\)/);
  assert.match(wrapper,/historyStore\.input\(/);
  assert.match(wrapper,/!bindingDigest/);
  assert.match(wrapper,/await protectedHostWorkflow\(/);
  const chat = extractFunction('startChatRuntime');
  assert.match(chat, /if \(!hasGatewayAuth\(\)\) return send\('chat:error', SIGN_IN_REQUIRED_MSG\)/);
  assert.match(chat, /requireSignedInGatewayAuth\(\)/);
  for (const name of ['solveMcqFromScreen', 'solveCodingFromScreen']) {
    const fn = extractFunction(name);
    assert.ok(fn.indexOf('hasGatewayAuth()') >= 0 && fn.indexOf('hasGatewayAuth()') < fn.indexOf('captureScreen()'), `${name} checks sign-in before it captures`);
    assert.match(fn, /requireSignedInGatewayAuth\(\)/);
    assert.match(fn, /onUnauthorizedRefresh/);
  }
  // Dictation, ask, command and live get the session through the engine gateway option only.
  assert.match(mainSource, /isSignedIn: hasGatewayAuth/);
  assert.match(mainSource, /config: getEngineGatewayConfig/);
});

test('main.js stores the session only through safeStorage and refreshes without clearing on network errors', () => {
  const save = extractFunction('saveGatewaySession');
  assert.match(save, /isSecureStorageAvailable\(\)/);
  assert.match(save, /safeStorage\.encryptString/);
  assert.ok(save.indexOf('isSecureStorageAvailable') < save.indexOf('writeFileSync'), 'fails closed before any write');
  const refresh = extractFunction('refreshGatewayAccessToken');
  assert.match(refresh, /status === 400 \|\| status === 401 \|\| status === 403/);
  assert.match(refresh, /scheduleGatewayRefresh\(0, 60_000\)/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  for (const channel of ['auth:request-otp', 'auth:verify-otp', 'auth:logout', 'auth:session-status', 'usage:summary', 'usage:events']) {
    assert.ok(mainSource.includes(`ipcMain.handle('${channel}'`), `${channel} is handled`);
    assert.ok(preload.includes(`'${channel}'`), `${channel} is exposed in preload`);
  }
  assert.doesNotMatch(mainSource, /console\.\w+\([^)]*(accessToken|refreshToken)/);
});

test('chat retains partial text and the durable id when the stream ends before completion', async () => {
  const requestId = '11111111-1111-4111-8111-111111111111';
  const frame = 'event: delta\ndata: ' + JSON.stringify({ request_id: requestId, text: 'part' }) + '\n\n';
  await assert.rejects(streamFlowChat({
    gatewayUrl: 'https://api.example.com', accessToken: 'tok', text: 'q',
    fetchImpl: async () => new Response(makeSseStream([frame])),
  }), (err) => err.code === 'OUTCOME_UNKNOWN' && err.partialText === 'part' && err.requestId === requestId);
});

test('a replay of a pending chat returns the durable id from the JSON response', async () => {
  await assert.rejects(streamFlowChat({
    gatewayUrl: 'https://api.example.com', accessToken: 'tok', text: 'q',
    fetchImpl: async () => Response.json({ request_id: 'request', state: 'RESERVED' }, { status: 202 }),
  }), (err) => err.code === 'REQUEST_PENDING' && err.requestId === 'request');
});

test('a FAILED replay remains status-only without automatic billable retry', async () => {
  const keys = [];
  const fetchImpl = async (_url, init) => {
    keys.push(init.headers['Idempotency-Key']);
    if (keys.length === 1) {
      return {
        ok: true, status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ request_id: 'r1', state: 'FAILED' }),
      };
    }
    return {
      ok: true, status: 200,
      headers: { get: () => 'text/event-stream' },
      body: makeSseStream([
        'event: delta\ndata: {"text":"hello"}\n\n',
        'event: completed\ndata: {"state":"SUCCEEDED","model_used":"m"}\n\n',
      ]),
    };
  };
  await assert.rejects(streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'hi',fetchImpl}),e=>e.code==='RESULT_NOT_REPLAYABLE');
  assert.equal(keys.length,1);
});

test('a FAILED replay under a caller-chosen key is reported, not resent', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ state: 'FAILED' }) };
  };
  await assert.rejects(
    streamFlowChat({ gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi', idempotencyKey: 'mine', fetchImpl }),
    (err) => err.code === 'RESULT_NOT_REPLAYABLE' && /failed on the server/.test(err.message),
  );
  assert.equal(calls, 1);
});

test('chat reports an ambiguous provider outcome without creating a fresh billable request', async () => {
  const keys = [];
  await assert.rejects(streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi',
    fetchImpl: async (_url, init) => {
      keys.push(init.headers['Idempotency-Key']);
      return Response.json({ code: 'OUTCOME_UNKNOWN', error: 'Unknown', request_id: 'r1' }, { status: 409 });
    },
  }), err => err.code === 'OUTCOME_UNKNOWN' && err.requestId === 'r1');
  assert.equal(keys.length, 1);
});

test('chat has no imposed first-byte timeout and can still be stopped by the user', async () => {
  let calls=0, reached;
  const ready=new Promise(resolve=>{reached=resolve;});
  const c=new AbortController();
  const result=streamFlowChat({
    gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'hi',signal:c.signal,
    fetchImpl:async (_url,init)=>{calls++;reached();return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));},
  });
  const rejection=assert.rejects(result,e=>e.name==='AbortError');
  await ready;
  await new Promise(resolve=>setTimeout(resolve,75));
  assert.equal(calls,1);
  c.abort();await rejection;
});

test('transient retry cannot restart the total first-byte deadline', async () => {
  let calls = 0;
  await assert.rejects(fetchWithRetry(async (_url, init) => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  }, 'https://gateway.aimagic.test', {}, { timeoutMs: 1000, totalTimeoutMs: 90, delaysMs: [5, 5], retryTimeout: false }),
  err => err.code === 'TIMEOUT');
  assert.equal(calls, 2);
});

test('concurrency denial is distinct from a daily usage limit', async () => {
  let calls = 0;
  await assert.rejects(streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi',
    fetchImpl: async () => { calls++; return Response.json({code:'QUOTA_EXCEEDED',quota_reason:'concurrent'}, {status:429}); },
  }), err => err.status === 429 && err.quotaReason === 'concurrent');
  assert.equal(calls, 1);
});

test('an OUTCOME_UNKNOWN replay under a caller-chosen key is reported, not resent', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 'OUTCOME_UNKNOWN', error: 'unknown', state: 'UNRESOLVED' }), {
      status: 409, headers: { 'content-type': 'application/json' },
    });
  };
  await assert.rejects(
    streamFlowChat({ gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi', idempotencyKey: 'mine', fetchImpl }),
    (err) => err.code === 'OUTCOME_UNKNOWN',
  );
  assert.equal(calls, 1);
});

// ---- structured tool calls (flow_apps profile) ----

const toolDeclarations = [{ name: 'composio_search', description: 'Find actions.', parameters: { type: 'object', properties: { query: { type: 'string' } } } }];
const sseFetch = (blocks, capture) => async (url, options) => {
  capture.body = JSON.parse(options.body);
  return { ok: true, status: 200, body: makeSseStream(blocks) };
};

test('streamFlowChat sends toolProfile and functionDeclarations and parses tool_call events', async () => {
  const capture = {};
  const calls = [];
  const result = await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'find mail',
    toolProfile: 'flow_apps', functionDeclarations: toolDeclarations,
    onToolCall: (c) => calls.push(c),
    fetchImpl: sseFetch([
      'event: started\ndata: {"request_id":"r1"}\n\n',
      'event: delta\ndata: {"text":"Looking. "}\n\n',
      'event: tool_call\ndata: {"id":"call-1","name":"composio_search","args":{"query":"from ravi"}}\n\n',
      'event: completed\ndata: {"request_id":"r1","state":"SUCCEEDED"}\n\n',
    ], capture),
  });
  assert.equal(capture.body.input.toolProfile, 'flow_apps');
  assert.deepEqual(capture.body.input.functionDeclarations, toolDeclarations);
  assert.deepEqual(capture.body.tools, []);
  assert.deepEqual(calls, [{ id: 'call-1', name: 'composio_search', args: { query: 'from ravi' } }]);
  assert.deepEqual(result.toolCalls, calls);
  assert.equal(result.text, 'Looking. ');
});

test('streamFlowChat leaves the request unchanged when no tool profile is given', async () => {
  const capture = {};
  const result = await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi', tools: ['google_search'],
    // Even if declarations are passed without a profile, nothing structured is sent.
    functionDeclarations: toolDeclarations,
    fetchImpl: sseFetch(['event: completed\ndata: {"text":"ok","state":"SUCCEEDED"}\n\n'], capture),
  });
  assert.equal('toolProfile' in capture.body.input, false);
  assert.equal('functionDeclarations' in capture.body.input, false);
  assert.deepEqual(capture.body.tools, ['google_search']);
  assert.deepEqual(result.toolCalls, []);
});

test('streamFlowChat rejects an unknown tool profile or empty declarations before sending', async () => {
  for (const extra of [{ toolProfile: 'bogus', functionDeclarations: toolDeclarations }, { toolProfile: 'flow_apps', functionDeclarations: [] }]) {
    await assert.rejects(
      streamFlowChat({ gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'hi', ...extra, fetchImpl: async () => { throw new Error('must not send'); } }),
      (err) => err.code === 'INVALID_CONFIG',
    );
  }
});

test('streamFlowChat carries toolCalls and toolResults in history and drops malformed ones', async () => {
  const capture = {};
  await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: '(tool results)',
    toolProfile: 'flow_apps', functionDeclarations: toolDeclarations,
    history: [
      { role: 'user', text: 'find mail' },
      { role: 'model', text: '', toolCalls: [{ id: 'c1', name: 'composio_search', args: { query: 'q' } }, { id: '', name: 'bad name', args: {} }] },
      { role: 'user', text: '', toolResults: [{ id: 'c1', name: 'composio_search', result: { status: 'ok' } }] },
    ],
    fetchImpl: sseFetch(['event: completed\ndata: {"text":"done","state":"SUCCEEDED"}\n\n'], capture),
  });
  assert.deepEqual(capture.body.input.history, [
    { role: 'user', text: 'find mail' },
    { role: 'model', text: '', toolCalls: [{ id: 'c1', name: 'composio_search', args: { query: 'q' } }] },
    { role: 'user', text: '', toolResults: [{ id: 'c1', name: 'composio_search', result: { status: 'ok' } }] },
  ]);
});

test('streamFlowChat replaces an oversized tool result instead of sending it', async () => {
  const capture = {};
  await streamFlowChat({
    gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', text: 'x',
    toolProfile: 'flow_apps', functionDeclarations: toolDeclarations,
    history: [
      { role: 'model', text: '', toolCalls: [{ id: 'c1', name: 'composio_search', args: {} }] },
      { role: 'user', text: '', toolResults: [{ id: 'c1', name: 'composio_search', result: { big: 'x'.repeat(20 * 1024) } }] },
    ],
    fetchImpl: sseFetch(['event: completed\ndata: {"text":"ok","state":"SUCCEEDED"}\n\n'], capture),
  });
  assert.deepEqual(capture.body.input.history[1].toolResults[0].result, { truncated: true });
});

// ---- flow_voice: two-way live voice ----------------------------------------------------------------------------

test('createFlowLiveSession opens flow_voice with live_voice and the delegate tool, and flow_live stays unchanged', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, body: JSON.parse(options.body) });
    return jsonResponse(400, { error: { code: 'INVALID_REQUEST', message: 'stop here' } });
  };
  const base = { gatewayUrl: 'https://gateway.aimagic.test', accessToken: 'tok', installationId: 'inst', fetchImpl, WebSocketImpl: function () {} };
  await assert.rejects(createFlowLiveSession({ ...base, operation: FLOW_OPERATIONS.VOICE, tools: ['flow_delegate'] }), GatewayError);
  await assert.rejects(createFlowLiveSession(base), GatewayError);
  await assert.rejects(createFlowLiveSession({ ...base, operation: 'flow_chat' }), /Unsupported Live operation/);
  assert.deepEqual(seen[0].body, { operation: 'flow_voice', model: 'live_voice', tools: ['flow_delegate'] });
  assert.deepEqual(seen[1].body, { operation: 'flow_live', model: 'live_stt', tools: [] });
  assert.equal(seen.length, 2, 'an unsupported operation never reaches the network');
});

test('flow_voice delivers spoken audio, tool calls, interruptions and sends tool results by call id', async () => {
  const received = [];
  const { server, state } = createLoopbackLiveServer((msg, bin, conn) => {
    if (msg) received.push(msg);
    if (msg?.type === 'hello') {
      conn.sendJson({ type:'ready',session_id:msg.session_id,expires_at:new Date(Date.now()+60000).toISOString(),auth_expires_at:new Date(Date.now()+60000).toISOString(),limits: { max_session_ms: 600000 } });
      conn.sendBinary([1, 0, 2, 0]);
      conn.sendJson({ type: 'tool_call', call_id: 'call-1', name: 'flow_delegate', args: { request: 'check my calendar' } });
      conn.sendJson({ type: 'interrupted' });
      conn.sendJson({ type: 'tool_cancel', call_ids: ['call-0'] });
      conn.sendJson({ type: 'auth_expiring', expires_at: '2026-12-01T00:30:00.000Z', grace_ms: 10000 });
      conn.sendJson({ type: 'turn_complete' });
    }
  },'inst-1');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const events = [];
    const session = await createFlowLiveSession({
      gatewayUrl: `http://127.0.0.1:${port}`,
      accessToken: 'tok-voice',
      installationId: 'inst-1',
      operation: FLOW_OPERATIONS.VOICE,
      tools: ['flow_delegate'],
      onAudio: (bytes) => events.push(['audio', [...bytes]]),
      onToolCall: (f) => events.push(['tool_call', f.call_id, f.name, f.args]),
      onToolCancel: (f) => events.push(['tool_cancel', f.call_ids]),
      onInterrupted: () => events.push(['interrupted']),
      onAuthExpiring: () => events.push(['auth_expiring']),
      onTurnComplete: () => events.push(['turn_complete']),
    });
    await new Promise((r) => setTimeout(r, 150));

    assert.deepEqual(state.httpRequests[0].body, { operation: 'flow_voice', model: 'live_voice', tools: ['flow_delegate'] });
    assert.deepEqual(events, [
      ['audio', [1, 0, 2, 0]],
      ['tool_call', 'call-1', 'flow_delegate', { request: 'check my calendar' }],
      ['interrupted'],
      ['tool_cancel', ['call-0']],
      ['auth_expiring'],
      ['turn_complete'],
    ]);

    session.sendToolResult('call-1', 'flow_delegate', { outcome: 'done' });
    session.sendText('Flow update: your earlier request finished and was confirmed.');
    assert.throws(() => session.sendToolResult('bad id', 'flow_delegate', {}), /Invalid tool result/);
    assert.throws(() => session.sendToolResult('call-1', 'Flow Delegate', {}), /Invalid tool result/);
    assert.throws(() => session.sendToolResult('call-1', 'flow_delegate', ['x']), /Invalid tool result/);
    assert.throws(() => session.sendText('   '), /Invalid text frame/);
    await new Promise((r) => setTimeout(r, 80));
    session.close();
    await new Promise((r) => setTimeout(r, 50));

    assert.deepEqual(received.find((f) => f.type === 'tool_result'), {
      type: 'tool_result', call_id: 'call-1', name: 'flow_delegate', response: { outcome: 'done' },
    });
    assert.equal(received.filter((f) => f.type === 'tool_result').length, 1);
    assert.equal(received.find((f) => f.type === 'text').text, 'Flow update: your earlier request finished and was confirmed.');
  } finally {
    server.close();
  }
});

test('flow_live ignores spoken audio callbacks it never asked for, and binary frames do not break transcription', async () => {
  const { server } = createLoopbackLiveServer((msg, bin, conn) => {
    if (msg?.type === 'hello') {
      conn.sendJson({ type:'ready',session_id:msg.session_id,expires_at:new Date(Date.now()+60000).toISOString(),auth_expires_at:new Date(Date.now()+60000).toISOString(),limits: {} });
      conn.sendBinary([9, 9]);
      conn.sendJson({ type: 'transcript', role: 'input', text: 'hi', final: true });
    }
  },'i');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const transcripts = [];
    const session = await createFlowLiveSession({
      gatewayUrl: `http://127.0.0.1:${port}`, accessToken: 't', installationId: 'i', onTranscript: (f) => transcripts.push(f.text),
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(transcripts, ['hi']);
    session.close();
  } finally {
    server.close();
  }
});

test('only a standalone greeting skips the connected-tool path', () => {
  for (const text of ['hi', 'Hello!', ' good morning ', 'Namaste']) assert.equal(isBareChatGreeting({text}), true);
  for (const options of [{text:'hi check email'}, {text:'hi', history:[{}]}, {text:'hi',images:[{}]}, {text:'hi',files:[{}]}]) {
    assert.equal(isBareChatGreeting(options), false);
  }
});

test('server-declared first-output timeout is surfaced without retrying', async () => {
  let calls = 0;
  await assert.rejects(streamFlowChat({
    gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'hi',
    fetchImpl: async () => {calls++;return Response.json({code:'GATEWAY_START_TIMEOUT',error:'Model not ready'}, {status:504});},
  }), e => e.code === 'GATEWAY_START_TIMEOUT');
  assert.equal(calls,1);
});
test('confirmed transient mid-stream failure continues once without duplicating the original request or calling tools', async () => {
  const requests=[], chunks=[];
  const result=await streamFlowChat({
    gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'Explain a topic',
    toolProfile:'flow_apps',functionDeclarations:[{name:'web_search',description:'Search',parameters:{type:'object'}}],
    onChunk:piece=>chunks.push(piece),
    fetchImpl:async (_url,init)=>{
      requests.push({body:JSON.parse(init.body),key:init.headers['Idempotency-Key']});
      const frames=requests.length===1?[
        'event: delta\ndata: {"text":"The first part."}\n\n',
        'event: error\ndata: {"code":"PROVIDER_INTERRUPTED","state":"FAILED"}\n\n',
      ]:[
        'event: delta\ndata: {"text":"The remaining part."}\n\n',
        'event: completed\ndata: {"state":"SUCCEEDED","usage":{"source":"observed","output_tokens":8}}\n\n',
      ];
      return new Response(makeSseStream(frames),{headers:{'content-type':'text/event-stream'}});
    },
  });
  assert.equal(requests.length,2);
  assert.notEqual(requests[0].key,requests[1].key);
  assert.equal(requests[1].body.input.toolProfile,undefined);
  assert.deepEqual(requests[1].body.tools,[]);
  assert.match(requests[1].body.input.text,/Continue/);
  assert.equal(requests[1].body.input.history.at(-1).text,'The first part.');
  assert.equal(result.text,'The first part.\n\nThe remaining part.');
  assert.equal(chunks.join(''),result.text);
  assert.equal(result.usage,null);
});

test('unknown outcome, prior tool history and a second partial failure never dispatch additional continuations', async () => {
  for (const code of ['OUTCOME_UNKNOWN','PROVIDER_INTERRUPTED']) {
    let calls=0;
    const history=code==='PROVIDER_INTERRUPTED'?[{role:'model',text:'',toolCalls:[{id:'a',name:'web_search',args:{query:'fixture'}}]},{role:'user',text:'',toolResults:[{id:'a',name:'web_search',result:{status:'done'}}]}]:[];
    await assert.rejects(streamFlowChat({
      gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'Question',
      ...(history.length&&{history,toolProfile:'flow_apps',functionDeclarations:[{name:'web_search',description:'Search',parameters:{type:'object'}}]}),
      fetchImpl:async()=>{calls++;return new Response(makeSseStream(['event: delta\ndata: {"text":"partial"}\n\n','event: error\ndata: '+JSON.stringify({code})+'\n\n']),{headers:{'content-type':'text/event-stream'}});},
    }),e=>e.code===code);
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'Question',
    fetchImpl:async()=>{calls++;return new Response(makeSseStream(['event: delta\ndata: {"text":"partial"}\n\n','event: error\ndata: {"code":"PROVIDER_INTERRUPTED"}\n\n']),{headers:{'content-type':'text/event-stream'}});},
  }),e=>e.code==='PROVIDER_INTERRUPTED');
  assert.equal(calls,2);
});
test('structured document stream passes JSON format explicitly, normal chat stays unchanged',async()=>{
 const a={},b={};
 const common={gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'document plan'};
 await streamFlowChat({...common,responseFormat:'json',fetchImpl:sseFetch(['event: completed\ndata: {"text":"{}","state":"SUCCEEDED"}\n\n'],a)});
 await streamFlowChat({...common,fetchImpl:sseFetch(['event: completed\ndata: {"text":"Hi","state":"SUCCEEDED"}\n\n'],b)});
 assert.equal(a.body.input.responseFormat,'json');assert.equal('responseFormat' in b.body.input,false);
 for(const extra of [{responseFormat:'xml'},{responseFormat:'json',tools:['google_search']},{responseFormat:'json',toolProfile:'flow_apps',functionDeclarations:toolDeclarations}]){
   await assert.rejects(streamFlowChat({...common,...extra,fetchImpl:async()=>{throw Error('must not send')}}),{code:'INVALID_CONFIG'});
 }
});
test('JSON format never uses the text suffix continuation after a partial provider failure',async()=>{
 let calls=0;
 await assert.rejects(streamFlowChat({gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',text:'document',responseFormat:'json',
   fetchImpl:async()=>{calls++;return {ok:true,status:200,body:makeSseStream(['event: started\ndata: {"request_id":"r-json"}\n\n','event: delta\ndata: {"text":"partial"}\n\n','event: error\ndata: {"code":"PROVIDER_INTERRUPTED","message":"temporary interruption","state":"FAILED"}\n\n'])}}
 }),{code:'PROVIDER_INTERRUPTED'});
 assert.equal(calls,1);
});
test('exact fast-admission concurrent denial waits with identical body/key and supports cancel',async()=>{
 const reqs=[],status=[];const denial=()=>Response.json({code:'QUOTA_EXCEEDED',error:'Gateway quota exceeded for this request',quota_reason:'concurrent'},{status:429,headers:{'Retry-After':'1'}});
 const result=await streamFlowChat({gatewayUrl:'https://gateway.example.invalid',accessToken:'fixture',text:'Test admission',onAdmissionWaiting:x=>status.push(x),admissionRetryDelayMs:1,fetchImpl:async(_url,req)=>{reqs.push(req);return reqs.length<3?denial():new Response('event: delta\ndata: {"text":"Success"}\n\nevent: completed\ndata: {"state":"SUCCEEDED"}\n\n',{headers:{'Content-Type':'text/event-stream'}})}});
 assert.equal(result.text,'Success');assert.equal(reqs.length,3);assert.equal(new Set(reqs.map(x=>x.headers['Idempotency-Key'])).size,1);assert.equal(new Set(reqs.map(x=>x.body)).size,1);assert.deepEqual(status,[true,true,false]);
 const stop=new AbortController();let calls=0;const waiting=[];await assert.rejects(streamFlowChat({gatewayUrl:'https://gateway.example.invalid',accessToken:'fixture',text:'Stop while waiting',signal:stop.signal,onAdmissionWaiting:x=>{waiting.push(x);if(x)stop.abort()},fetchImpl:async()=>{calls++;return denial()}}),{name:'AbortError'});assert.equal(calls,1);assert.deepEqual(waiting,[true,false]);
});
test('admission wait never retries a receipt, unknown response or another quota reason',async()=>{
 const base={code:'QUOTA_EXCEEDED',error:'Gateway quota exceeded for this request',quota_reason:'concurrent'};
 for(const response of [Response.json({...base,request_id:'existing'},{status:429,headers:{'Retry-After':'1'}}),Response.json(base,{status:429}),Response.json({...base,quota_reason:'tokens'},{status:429,headers:{'Retry-After':'1'}}),Response.json({...base,code:'OUTCOME_UNKNOWN'},{status:429,headers:{'Retry-After':'1'}})]){
  let calls=0;await assert.rejects(streamFlowChat({gatewayUrl:'https://gateway.example.invalid',accessToken:'fixture',text:'Test admission',onAdmissionWaiting:()=>assert.fail('unexpected wait'),fetchImpl:async()=>{calls++;return response}}));assert.equal(calls,1);
 }
});
test('Live distinguishes quota, concurrency and unknown limits without retry or chat admission',async()=>{
 const {friendlyError}=require('../flow-live-voice');
 for(const [reason,pattern] of [['quota',/AiMagic usage/],['concurrent',/Another session/],['untrusted',/did not specify/]]){
  let calls=0;
  await assert.rejects(createFlowLiveSession({gatewayUrl:'https://gateway.aimagic.test',accessToken:'tok',installationId:'inst-1',operation:FLOW_OPERATIONS.VOICE,tools:['flow_delegate'],
   fetchImpl:async()=>{calls++;return new Response(JSON.stringify({code:'QUOTA_EXCEEDED',error:'limited',session_id:'test',limit_reason:reason}),{status:429});}}),e=>{
   assert.match(friendlyError(e),pattern);assert.ok(!e.preAdmissionConcurrent);return true;
  });
  assert.equal(calls,1);
 }
});
