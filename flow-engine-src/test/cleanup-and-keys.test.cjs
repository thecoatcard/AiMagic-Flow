const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../test-support/load.cjs');

// One bundle, so the transport, cleanup client and key api share a single transport singleton.
const shared = load('test-support/shared-entry.ts');
const guard = load('src/core/guard.js');

function fakeTransport(result, log = []) {
  return {
    kind: 'fake',
    prepare: (k) => log.push(['prepare', k]),
    generate: async (k, req) => {
      log.push(['generate', k, req]);
      if (result instanceof Error) throw result;
      return result;
    },
    liveConnect: async () => ({ sendRealtimeInput() {}, close() {} }),
    reset: () => log.push(['reset']),
  };
}

async function withTransport(t, fn) {
  const prev = shared.getTransport();
  shared.setTransport(t);
  try {
    return await fn();
  } finally {
    shared.setTransport(prev);
  }
}

test('GeminiCleanupClient prepares eagerly, returns text and reports usage', async () => {
  const log = [];
  await withTransport(fakeTransport({ text: 'hello', usage: { inputTokens: 1, outputTokens: 2 } }, log), async () => {
    const usage = [];
    const c = new shared.GeminiCleanupClient('key', 'model', (u) => usage.push(u));
    assert.deepEqual(log[0], ['prepare', 'key']);
    assert.equal(await c.generate('sys', 'usr', undefined, { search: true }), 'hello');
    assert.deepEqual(usage, [{ inputTokens: 1, outputTokens: 2 }]);
    assert.deepEqual(log[1][2], { model: 'model', system: 'sys', user: 'usr', signal: undefined, search: true });
  });
});

test('requireComplete rejects early stops and passes normal ones', async () => {
  const ask = (t, opts) =>
    withTransport(t, () => new shared.GeminiCleanupClient('k', 'm').generate('s', 'u', undefined, opts));
  await assert.rejects(
    ask(fakeTransport({ text: 'cut', finish: 'max-tokens' }), { requireComplete: true }),
    (e) => e instanceof shared.CleanupOutputError && e.reason === 'token-limit' && e.name === 'CleanupOutputError',
  );
  await assert.rejects(
    ask(fakeTransport({ text: 'cut', finish: 'other' }), { requireComplete: true }),
    (e) => e.reason === 'generation-stopped',
  );
  assert.equal(await ask(fakeTransport({ text: 'cut', finish: 'max-tokens' })), 'cut');
  assert.equal(await ask(fakeTransport({ text: 'fine', finish: 'stop' }), { requireComplete: true }), 'fine');
  assert.equal(await ask(fakeTransport({ text: 'fine' }), { requireComplete: true }), 'fine');
});

test('a transport failure propagates unchanged', async () => {
  const boom = new Error('boom');
  await assert.rejects(
    withTransport(fakeTransport(boom), () => new shared.GeminiCleanupClient('k', 'm').generate('s', 'u')),
    boom,
  );
});

function fakeVault(initial = '') {
  let key = initial;
  return {
    has: () => !!key,
    get: () => key,
    set: (k) => {
      key = k.trim();
    },
    clear: () => {
      key = '';
    },
  };
}

test('key api: setKey rejects short or non-string keys without a request', async () => {
  let pings = 0;
  const api = shared.createKeyApi({
    vault: fakeVault(),
    testModel: () => 'm',
    ping: async () => {
      pings++;
    },
  });
  const bad = { ok: false, error: 'That does not look like a valid Gemini API key.' };
  assert.deepEqual(await api.setKey(undefined), bad);
  assert.deepEqual(await api.setKey('short'), bad);
  assert.equal(pings, 0);
});

test('key api: setKey tests the key, then saves it and notifies', async () => {
  const vault = fakeVault();
  const changes = [];
  const pings = [];
  const api = shared.createKeyApi({
    vault,
    testModel: () => 'model-x',
    onKeyChanged: (v) => changes.push(v),
    ping: async (k, m) => {
      pings.push([k, m]);
    },
  });
  assert.deepEqual(await api.setKey('  abcdefghijkl  '), { ok: true });
  assert.deepEqual(pings, [['abcdefghijkl', 'model-x']]);
  assert.equal(vault.get(), 'abcdefghijkl');
  assert.deepEqual(changes, [true]);
});

test('key api: a failing test does not save the key', async () => {
  const vault = fakeVault();
  const api = shared.createKeyApi({
    vault,
    testModel: () => 'm',
    ping: async () => {
      throw new Error('nope');
    },
    describeError: (e) => `described ${e.message}`,
  });
  assert.deepEqual(await api.setKey('abcdefghijkl'), { ok: false, error: 'described nope' });
  assert.equal(vault.has(), false);
});

test('key api: testKey needs a saved key and reports success', async () => {
  const empty = shared.createKeyApi({ vault: fakeVault(), testModel: () => 'm', ping: async () => {} });
  assert.deepEqual(await empty.testKey(), { ok: false, message: 'No API key saved.' });
  const saved = shared.createKeyApi({ vault: fakeVault('abcdefghijkl'), testModel: () => 'm', ping: async () => {} });
  assert.deepEqual(await saved.testKey(), { ok: true, message: 'Key works.' });
});

test('key api: the default ping goes through the transport', async () => {
  const log = [];
  await withTransport(fakeTransport({ text: 'OK' }, log), async () => {
    const api = shared.createKeyApi({ vault: fakeVault('abcdefghijkl'), testModel: () => 'cleanup-model' });
    assert.deepEqual(await api.testKey(), { ok: true, message: 'Key works.' });
    const gen = log.find((x) => x[0] === 'generate');
    assert.equal(gen[1], 'abcdefghijkl');
    assert.equal(gen[2].model, 'cleanup-model');
    assert.equal(gen[2].user, 'ping');
  });
});

test('key api: clearKey empties the vault, resets the client cache and notifies', () => {
  const vault = fakeVault('abcdefghijkl');
  const events = [];
  const api = shared.createKeyApi({
    vault,
    testModel: () => 'm',
    onKeyChanged: (v) => events.push(['changed', v]),
    resetClient: () => events.push(['reset']),
  });
  assert.equal(api.getKey(), 'abcdefghijkl');
  assert.equal(api.hasKey(), true);
  api.clearKey();
  assert.equal(api.hasKey(), false);
  assert.deepEqual(events, [['reset'], ['changed', false]]);
});

test('key api: the settings window handlers keep their shipped messages and skip the live test', () => {
  const vault = fakeVault();
  const events = [];
  const api = shared.createKeyApi({
    vault,
    testModel: () => 'm',
    onKeyChanged: (v) => events.push(v),
    resetClient: () => events.push('reset'),
  });
  assert.deepEqual(api.saveKeyUnchecked('x'), { ok: false, error: 'That does not look like an API key.' });
  assert.deepEqual(api.saveKeyUnchecked('abcdefghijkl'), { ok: true });
  api.clearKeyUnchecked();
  assert.deepEqual(events, [true, false]);
  const failing = fakeVault();
  failing.set = () => {
    throw new Error('Secure storage is not available on this system.');
  };
  const bad = shared.createKeyApi({ vault: failing, testModel: () => 'm' });
  assert.deepEqual(bad.saveKeyUnchecked('abcdefghijkl'), {
    ok: false,
    error: 'Secure storage is not available on this system.',
  });
});

test('recovered guard rejects bad model output with a reason', () => {
  const reason = (raw, out) => {
    try {
      guard.guardOutput(raw, out);
    } catch (e) {
      return e.reason;
    }
    return null;
  };
  assert.equal(guard.guardOutput('hello there friend', 'Hello there, friend.'), 'Hello there, friend.');
  assert.equal(reason('hello there friend', ''), 'empty');
  assert.equal(reason('send me the report today', 'Sure, here is the report.'), 'assistant-preface');
  assert.equal(reason('ok', 'ok '.repeat(40)), 'expanded');
  assert.equal(reason('one two three four five six seven eight nine ten eleven twelve thirteen', 'one'), 'shortened');
  assert.equal(guard.guardOutput('x', '```\nfenced\n```'), 'fenced');
});
