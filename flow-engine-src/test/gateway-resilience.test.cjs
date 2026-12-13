// Cold start handling in the engine gateway, and the dictation cleanup fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../test-support/load.cjs');

const { createGatewayCleanupClient, fetchWithRetry, GatewayError } = load('src/core/gateway.ts');
const { processWithFallback, TAIL_WAIT_MS, CLEANUP_TIMEOUT_MS } = load('src/desktop/dictation.js');

const html502 = () => new Response('<html>Bad Gateway</html>', { status: 502 });
const ok = () => new Response(JSON.stringify({ text: 'done' }), { status: 200 });

test('generate retries a 502 and reuses the same Idempotency-Key', async () => {
  const keys = [];
  const answers = [html502, ok];
  const client = createGatewayCleanupClient({
    baseUrl: 'https://api.example.com',
    getAccessToken: () => 'tok',
    newIdempotencyKey: () => 'key-fixed',
    fetch: async (_url, init) => {
      keys.push(init.headers['Idempotency-Key']);
      return answers[keys.length - 1]();
    },
  }, { operation: 'flow_cleanup' });
  assert.equal(await client.generate('', 'hello'), 'done');
  assert.deepEqual(keys, ['key-fixed', 'key-fixed']);
});

test('fetchWithRetry retries network errors and 503, then gives up after 2 retries', async () => {
  let calls = 0;
  const res = await fetchWithRetry(async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed');
    return new Response('x', { status: 503 });
  }, 'https://x.test', {}, { delaysMs: [1, 1] });
  assert.equal(res.status, 503);
  assert.equal(calls, 3);
});

test('fetchWithRetry does not retry a 4xx and does not retry after the caller aborts', async () => {
  let calls = 0;
  const res = await fetchWithRetry(async () => { calls += 1; return new Response('', { status: 429 }); }, 'https://x.test', {}, { delaysMs: [1, 1] });
  assert.equal(res.status, 429);
  assert.equal(calls, 1);
  const ctl = new AbortController();
  ctl.abort();
  calls = 0;
  await assert.rejects(
    fetchWithRetry(async (_u, init) => { calls += 1; if (init.signal.aborted) throw new Error('aborted'); return ok(); }, 'https://x.test', { signal: ctl.signal }, { delaysMs: [1, 1] }),
  );
  assert.equal(calls, 1);
});

test('a hung first byte times out and ends as a TIMEOUT GatewayError', async () => {
  let calls = 0;
  await assert.rejects(
    fetchWithRetry((_u, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }, 'https://x.test', {}, { timeoutMs: 10, delaysMs: [1, 1] }),
    (e) => e instanceof GatewayError && e.code === 'TIMEOUT',
  );
  assert.equal(calls, 3);
});

test('dictation cancellation reaches the response body after headers', async () => {
  const controller = new AbortController();
  let received;
  await fetchWithRetry(async (_, init) => {
    received = init.signal;
    return ok();
  }, 'https://x.test', { signal: controller.signal });
  assert.equal(received.aborted, false);
  controller.abort();
  assert.equal(received.aborted, true);
});

test('dictation constants: tail wait is 120 ms and cleanup times out after 6 s', () => {
  assert.equal(TAIL_WAIT_MS, 120);
  assert.equal(CLEANUP_TIMEOUT_MS, 6000);
});

test('processWithFallback returns the raw transcript on error and on timeout', async () => {
  const onError = await processWithFallback(async () => { throw new Error('boom'); }, '  raw words ');
  assert.deepEqual(onError, { kind: 'insert', text: 'raw words' });
  const onTimeout = await processWithFallback(() => new Promise(() => {}), 'slow words', 20);
  assert.deepEqual(onTimeout, { kind: 'insert', text: 'slow words' });
  const fine = await processWithFallback(async () => ({ kind: 'insert', text: 'clean' }), 'raw');
  assert.equal(fine.text, 'clean');
});
