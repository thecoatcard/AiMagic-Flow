const test = require('node:test');
const assert = require('node:assert/strict');
const { FinishReason, ThinkingLevel, Modality } = require('@google/genai');
const { load } = require('../test-support/load.cjs');

const { DirectGeminiTransport, finishKind, getTransport, setTransport } = load('src/gemini-transport.ts');

function fakeSdk(overrides = {}) {
  const calls = { generate: [], connect: [], created: [] };
  const create = (apiKey) => {
    calls.created.push(apiKey);
    return {
      models: {
        async generateContent(params) {
          calls.generate.push(params);
          return (
            overrides.response ?? {
              text: 'ok',
              usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, thoughtsTokenCount: 5 },
            }
          );
        },
      },
      live: {
        async connect(params) {
          calls.connect.push(params);
          return { sendRealtimeInput() {}, close() {} };
        },
      },
    };
  };
  return { calls, create };
}

test('finishKind normalizes SDK finish reasons', () => {
  assert.equal(finishKind(undefined), undefined);
  assert.equal(finishKind(FinishReason.FINISH_REASON_UNSPECIFIED), undefined);
  assert.equal(finishKind(FinishReason.STOP), 'stop');
  assert.equal(finishKind(FinishReason.MAX_TOKENS), 'max-tokens');
  assert.equal(finishKind(FinishReason.SAFETY), 'other');
});

test('generate builds the same SDK request as the shipped cleanup client', async () => {
  const { calls, create } = fakeSdk();
  const t = new DirectGeminiTransport(create);
  const ac = new AbortController();
  const res = await t.generate('key-1', { model: 'm', system: 'sys', user: 'usr', signal: ac.signal });
  assert.deepEqual(calls.generate[0], {
    model: 'm',
    contents: 'usr',
    config: {
      systemInstruction: 'sys',
      temperature: 0,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      abortSignal: ac.signal,
    },
  });
  assert.equal(res.text, 'ok');
  assert.deepEqual(res.usage, { inputTokens: 3, outputTokens: 9 });
  assert.equal(res.finish, undefined);
});

test('generate adds Google Search only when asked', async () => {
  const { calls, create } = fakeSdk();
  const t = new DirectGeminiTransport(create);
  await t.generate('k', { model: 'm', system: 's', user: 'u', search: true });
  assert.deepEqual(calls.generate[0].config.tools, [{ googleSearch: {} }]);
  await t.generate('k', { model: 'm', system: 's', user: 'u' });
  assert.equal('tools' in calls.generate[1].config, false);
});

test('generate maps missing text and usage, and reads the finish reason', async () => {
  const { create } = fakeSdk({ response: { candidates: [{ finishReason: FinishReason.MAX_TOKENS }] } });
  const res = await new DirectGeminiTransport(create).generate('k', { model: 'm', system: 's', user: 'u' });
  assert.equal(res.text, '');
  assert.equal(res.usage, undefined);
  assert.equal(res.finish, 'max-tokens');
});

test('the SDK client is cached per key and dropped by reset', async () => {
  const { calls, create } = fakeSdk();
  const t = new DirectGeminiTransport(create);
  t.prepare('a');
  await t.generate('a', { model: 'm', system: 's', user: 'u' });
  assert.deepEqual(calls.created, ['a']);
  await t.generate('b', { model: 'm', system: 's', user: 'u' });
  assert.deepEqual(calls.created, ['a', 'b']);
  t.reset();
  await t.generate('b', { model: 'm', system: 's', user: 'u' });
  assert.deepEqual(calls.created, ['a', 'b', 'b']);
});

test('prepare builds the client eagerly and surfaces a setup failure at once', () => {
  const t = new DirectGeminiTransport(() => {
    throw new Error('bad key');
  });
  assert.throws(() => t.prepare('x'), /bad key/);
});

test('liveConnect sends the Live config and wraps onclose', async () => {
  const { calls, create } = fakeSdk();
  const t = new DirectGeminiTransport(create);
  const seen = [];
  await t.liveConnect(
    'k',
    { model: 'live-m', vocabulary: ['Flow', 'Gemini'] },
    { onmessage: () => {}, onerror: () => {}, onclose: (e) => seen.push(e) },
  );
  const p = calls.connect[0];
  assert.equal(p.model, 'live-m');
  assert.deepEqual(p.config.responseModalities, [Modality.TEXT]);
  assert.deepEqual(p.config.inputAudioTranscription, { customVocabulary: ['Flow', 'Gemini'] });
  p.callbacks.onclose('closed');
  assert.deepEqual(seen, ['closed']);
  await t.liveConnect('k', { model: 'live-m', vocabulary: [] }, { onmessage() {}, onerror() {}, onclose() {} });
  assert.deepEqual(calls.connect[1].config.inputAudioTranscription, {});
});

test('the default transport is disabled (fails closed) and can be swapped', async () => {
  const first = getTransport();
  assert.equal(first.kind, 'disabled');
  assert.throws(() => first.prepare('k'), /disabled/);
  await assert.rejects(first.generate('k', { model: 'm', system: '', user: '' }), /disabled/);
  await assert.rejects(first.liveConnect('k', { model: 'm', vocabulary: [] }, {}), /disabled/);
  const other = { kind: 'other' };
  setTransport(other);
  assert.equal(getTransport(), other);
  setTransport(first);
});
