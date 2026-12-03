// The gateway cleans the transcript while it transcribes. These tests cover the client side:
// the instruction goes with the end of the audio, and the cleaned text replaces the second request.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');

async function load(entry, name) {
  const outfile = path.join(__dirname, '..', '.build', `${name}.cjs`);
  await build({ entryPoints: [path.join(__dirname, '..', 'src', entry)], bundle: true, platform: 'node', format: 'cjs',
    outfile, external: ['electron', 'uiohook-napi', '@google/genai'], logLevel: 'silent' });
  return require(outfile);
}

const defaults = async () => (await load('core/config.ts', 'config-cleanup')).defaultConfig();
const config = async (extra = {}) => ({ ...(await defaults()), cleanupLevel: 'auto', smartFormatting: false, ...extra });

test('SttSession sends the instruction with audio end and waits for the cleaned text', async () => {
  const { SttSession } = await load('core/stt.js', 'stt-cleanup');
  let handlers;
  const sent = [];
  const session = new SttSession(async (h) => {
    handlers = h;
    return {
      supportsCleanup: true,
      sendRealtimeInput(p) {
        sent.push(p);
        if (p.audioStreamEnd) {
          setTimeout(() => {
            h.onmessage({ serverContent: { inputTranscription: { text: 'um hello world' } } });
            h.onmessage({ serverContent: { cleanupStarted: true } });
            h.onmessage({ serverContent: { turnComplete: true } });
          }, 5);
          setTimeout(() => h.onmessage({ serverContent: { cleaned: { source: 'um hello world', text: 'Hello world.', usage: { input_tokens: 9, output_tokens: 3 } } } }), 40);
        }
      },
      close() {},
    };
  });
  const result = await session.finish({ cleanup: { system: 'Fix it.' } });
  assert.deepEqual(sent.find((p) => p.audioStreamEnd), { audioStreamEnd: true, cleanup: { system: 'Fix it.' } });
  assert.equal(result.text, 'um hello world');
  assert.equal(result.cleaned.text, 'Hello world.');
  assert.ok(result.cleanedMs >= 0);
});

test('SttSession does not wait when the gateway never started cleaning, or cannot', async () => {
  const { SttSession } = await load('core/stt.js', 'stt-cleanup');
  for (const supportsCleanup of [true, false]) {
    const sent = [];
    const session = new SttSession(async (h) => ({
      supportsCleanup,
      sendRealtimeInput(p) {
        sent.push(p);
        if (p.audioStreamEnd) setTimeout(() => {
          h.onmessage({ serverContent: { inputTranscription: { text: 'hello' } } });
          h.onmessage({ serverContent: { turnComplete: true } });
        }, 5);
      },
      close() {},
    }), { quietMs: 30 });
    const started = Date.now();
    const result = await session.finish({ cleanup: { system: 'Fix it.' } });
    assert.ok(Date.now() - started < 1500, 'no long wait');
    assert.equal(result.cleaned, null);
    assert.equal('cleanup' in sent.find((p) => p.audioStreamEnd), supportsCleanup);
  }
});

test('cleanOne reuses the gateway text only for the same text and the same instruction', async () => {
  const { cleanupSystemFor, processTranscript } = await load('core/pipeline.js', 'pipeline-cleanup');
  const cfg = await config();
  const system = cleanupSystemFor(cfg, undefined, { app: undefined, title: undefined });
  assert.ok(system && typeof system === 'string');
  assert.equal(cleanupSystemFor(await config({ cleanupLevel: 'none' }), undefined, {}), null);

  let calls = 0;
  const client = { generate: async () => { calls++; return 'From the request.'; } };
  const base = { config: cfg, client, context: {} };
  const source = 'um this is the thing we said';

  const used = await processTranscript(source, { ...base, serverCleaned: { source, text: 'This is the thing we said.', system, usage: { input_tokens: 1 } }, onGatewayUsage: () => { calls += 100; } });
  assert.equal(used.text, 'This is the thing we said.');
  assert.equal(calls, 100, 'no request was made, and the usage was reported');

  calls = 0;
  const other = await processTranscript(source, { ...base, serverCleaned: { source: 'different words', text: 'Other.', system } });
  assert.equal(other.text, 'From the request.');
  const stale = await processTranscript(source, { ...base, serverCleaned: { source, text: 'Other.', system: 'another instruction' } });
  assert.equal(stale.text, 'From the request.');
  const failed = await processTranscript(source, { ...base, serverCleaned: { source, text: null, system } });
  assert.equal(failed.text, 'From the request.');
  assert.equal(calls, 3);
});
