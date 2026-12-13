// Run from AiMagic-Flow with the isolated AiMagicBackend benchmark-integrations.mjs --flow-live fixture.
// Loads the actual Flow engine sources. Never opens a physical microphone or sends a key.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { load } = require('../flow-engine-src/test-support/load.cjs');
const { SttSession } = load('src/core/stt.js');
const { Dictation } = load('src/desktop/dictation.js');
const { createGatewayLiveConnect, createGatewayCleanupClient } = load('src/core/gateway.ts');
const { processTranscript, cleanupSystemFor } = load('src/core/pipeline.js');
const { defaultConfig } = load('src/core/config.ts');
const { base, tokens, flowLive } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.equal(flowLive, true);
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const clock = () => performance.now();
const expected = 'The quick brown fox.';
let previousRelease;
const direct = process.argv.includes('--direct');

async function run(scenario, cleanupLevel, token, take = 20) {
  const { installation_id: installationId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  const config = { ...defaultConfig(), cleanupLevel };
  const start = clock();
  let ready, session, output = [], errors = [], cleanupCalls = 0, setupCalls = 0;
  const auth = { baseUrl: base, installationId, getAccessToken: () => token, fetch: async (url, init) => {
    assert.equal(new URL(url).origin, base);
    if (url.endsWith('/generate')) cleanupCalls++;
    if (url.endsWith('/sessions')) setupCalls++;
    const response = await fetch(url, { ...init, redirect: 'error' });
    if (!response.ok) errors.push(init.method + ' ' + new URL(url).pathname + ' ' + response.status);
    return response;
  }};
  const cleanup = createGatewayCleanupClient(auth, { operation: 'flow_cleanup' });
  const connect = createGatewayLiveConnect(auth, { operation: 'flow_live' });
  const d = new Dictation({
    now: clock, log() {}, activeApp: async () => 'notepad', foregroundWindowId: () => 1,
    editSelection: () => !direct,
    newStt() {
      session = new SttSession(async (h, signal) => {
        await previousRelease;
        const socket = await connect(h, signal);
        ready ??= clock() - start;
        return socket;
      }, { onRelease: release => { previousRelease = release; } });
      return session;
    },
    mic: {
      async start(push) {
        const pcm = Buffer.alloc(1280, 20);
        pcm[0] = scenario;
        pcm[1] = take;
        const count = scenario === 6 ? 290 * 25 : scenario === 4 ? 80 : 1;
        for (let i = 0; i < count; i++) push(pcm);
      },
      async stop() {},
    },
    cleanupSystem: (app, title, available) => cleanupSystemFor(config, app, { app, title }, available),
    process: (text, appId, title, serverCleaned, signal) =>
      processTranscript(text, { client: cleanup, config, appId, context: { app: appId, title }, serverCleaned, signal }),
    overlay(s) { if (s.state === 'error') errors.push(s.message); },
    inserter: {
      async copySelection(waitMs) { await sleep(waitMs); return ''; },
      async insert(text) { output.push(text); },
    },
  });
  await d.keyDown();
  await session.connecting.catch(() => {});
  await sleep(35); // voice may already have a final transcript at release
  const release = clock();
  await d.keyUp();
  const elapsed = clock() - release;
  assert.equal(d.state, 'idle');
  return { ready, elapsed, setupCalls, cleanupCalls, errors, success: output.length === 1 && output[0] === expected };
}
async function main() {
  if (process.argv.includes('--long')) {
    const row = await run(6, 'none', tokens.flow);
    await previousRelease;
    console.log('290s buffered audio', JSON.stringify(row));
    assert.ok(row.success && row.setupCalls === 1 && !row.errors.length);
    return;
  }
  const results = {};
  const stress = process.argv.includes('--stress');
  const n = stress ? 10 : Number(process.argv[3] ?? 10);
  assert(Number.isInteger(n) && n >= 1 && n <= 11, 'Use 1 to 11 samples per case per fresh fixture');
  const warmup = await run(5, 'light', tokens.flow);
  assert.ok(warmup.success, JSON.stringify(warmup));
  const scenarios = stress ? [
    ['replayTrials', 3, 'none'], ['bufferTrials', 4, 'none'],
  ] : [
    ['light', 5, 'light'], ['preFinal', 2, 'light'], ['raw', 1, 'none'],
    ['interrupted', 3, 'none'], ['buffered', 4, 'none'],
  ];
  for (const [name, scenario, mode] of scenarios) {
    const rows = [];
    for (let i = 0; i < (!stress && [3, 4].includes(scenario) ? 1 : n); i++) {
      rows.push(await run(scenario, mode, tokens[name], stress ? 30 + i : 20));
    }
    const timings = key => {
      const sorted = rows.map(r => r[key]).sort((a, b) => a - b);
      return [0.50, 0.95].map(q => Math.round(sorted[Math.ceil(q * sorted.length) - 1] * 10) / 10);
    };
    results[name] = {
      samples: rows.length, readyMs: timings('ready'), releaseToInsertMs: timings('elapsed'),
      success: rows.filter(r => r.success).length, admissions: rows.reduce((a,r) => a + r.setupCalls, 0),
      httpCleanups: rows.reduce((a,r) => a + r.cleanupCalls, 0), errors: rows.flatMap(r => r.errors),
    };
    console.log(name, JSON.stringify(results[name]));
  }
  await previousRelease;
  assert.ok(Object.values(results).every(r => r.success === r.samples), 'Incomplete or missing dictation');
  const dropped = results.interrupted ?? results.replayTrials;
  assert.equal(dropped.admissions, 2 * dropped.samples, 'Dropped sessions should replay once each');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
