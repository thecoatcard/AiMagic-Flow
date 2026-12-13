// Against benchmark-integrations.mjs --flow-live --quota-check only.
// Exercise the actual sign-in, refresh wrapper and live client without a real email, key or mic.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { requestFlowOtp, verifyFlowOtpAndLogin, refreshFlowSession, logoutFlowSession } = require('../gateway-client');
const { createAuthedFetch, createSessionGuard } = require('../startup-auth');
const { load } = require('../flow-engine-src/test-support/load.cjs');
const { createGatewayLiveConnect } = load('src/core/gateway.ts');
const { SttSession } = load('src/core/stt.js');

async function run() {
  const file = path.resolve(process.argv[2]);
  const { base, mailbox, flowLive } = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(flowLive, true);
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(path.resolve(mailbox), path.join(path.dirname(file), 'otp.json'));
  const responses = [];
  const fetchImpl = async (url, init) => {
    assert.equal(new URL(url).origin, base);
    const res = await fetch(url, { ...init, redirect: 'error' });
    responses.push([new URL(url).pathname, res.status]);
    return res;
  };
  const email = 'audio-' + randomUUID() + '@example.test';
  const opts = { gatewayUrl: base, email, fetchImpl, platform: 'windows' };
  await requestFlowOtp(opts);
  let otp;
  for (let i = 0; i < 40 && !otp; i++) {
    await sleep(50);
    try { otp = JSON.parse(await readFile(mailbox, 'utf8'))[email]; } catch {}
  }
  assert.ok(otp, 'The loopback fixture did not intercept an OTP');
  let session = await verifyFlowOtpAndLogin({ ...opts, otp });
  assert.equal(session.product, 'flow');
  const guard = createSessionGuard();
  let refreshCount = 0;
  let token = 'expired-fixture-token';
  const refresh = guard.bindRefresh(() => token, async () => {
    refreshCount++;
    const rotated = await refreshFlowSession({ ...session, fetchImpl });
    assert.equal(rotated.installationId, session.installationId);
    assert.ok(rotated.refreshToken && rotated.refreshToken !== session.refreshToken, 'refresh did not rotate');
    session = rotated;
    return token = rotated.accessToken;
  });
  const auth = {
    baseUrl: base, installationId: session.installationId, getAccessToken: () => token,
    fetch: createAuthedFetch({ fetchFn: fetchImpl, refresh }),
    createWebSocket(url, protocols) {
      assert.equal(url, base.replace('http:', 'ws:') + '/v1/ai/live/connect');
      return new WebSocket(url, protocols);
    },
  };
  const connect = createGatewayLiveConnect(auth, { operation: 'flow_live' });
  const first = new SttSession(connect);
  let second;
  // Serialize admission so only the first attempt sees the bad token.
  try {
    await first.connecting;
    second = new SttSession(connect);
    await second.connecting;
    assert.equal(refreshCount, 1);
    const third = new SttSession(connect);
    await assert.rejects(third.finish(), error => {
      if (error.status !== 429 || error.code !== 'QUOTA_EXCEEDED') throw error;
      return true;
    });
    first.pushAudio(Buffer.alloc(1280, 1));
    assert.equal((await first.finish()).text, 'The quick brown fox.');
    assert.equal(responses.filter(([p, s]) => p.endsWith('/sessions') && s === 429).length, 1);
    assert.ok(responses.some(([p, s]) => p.endsWith('/sessions') && s === 401));
  } finally {
    first.cancel();
    second?.cancel();
    guard.bump();
    await logoutFlowSession({ ...session, fetchImpl });
  }
  const revoked = new SttSession(connect);
  await assert.rejects(revoked.finish(), e => e.status === 401 || e.status === 403);
  assert.equal(refreshCount, 1);
  console.log('Passed OTP, installation, 401 recovery, token rotation, live PCM, concurrent quota, logout and revoked access.');
}

run().catch(error => {
  console.error('Auth fixture failed', error.code ?? error.name, error.status ?? '', error.stack?.split('\n').find(line => line.includes('dictation-auth-smoke.cjs:')));
  process.exitCode = 1;
});
