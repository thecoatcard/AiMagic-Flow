'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { authorizedFetch, current } = require('./gateway-wire-contract');

// Connect and first-byte timeout for one HTTP attempt. Bodies and streams have no overall cap.
const FIRST_BYTE_TIMEOUT_MS = 20_000;
// Waits before retry 1 and retry 2. A cold Render start can fail the first calls with 502, 503 or 504.
const RETRY_DELAYS_MS = Object.freeze([400, 1500]);
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

// Fixed milestones and opaque server IDs only. Never emit URLs, headers or payloads.
function startTiming() {
  if (process.env.FLOW_GATEWAY_TIMING !== '1') return;
  const started = performance.now();
  const seen = new Set();
  return (stage, requestId) => {
    if (!['firstText','firstToolCall','cancelled','streamError','streamComplete','generateComplete','speechComplete','liveSession','liveReady','firstAudioReceived'].includes(stage) || seen.has(stage)) return;
    seen.add(stage);
    const id = typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(requestId)
      ? requestId : undefined;
    console.info('[flow] gateway timing', { stage, requestId: id, elapsedMs: Math.round(performance.now() - started) });
  };
}

function createRetryFetch(GatewayError) {
  // fetch with a first-byte timeout and up to two retries on network errors and 502, 503, 504.
  // The caller builds the headers once, so every retry carries the SAME Idempotency-Key.
  return async function fetchWithRetry(fetchImpl, url, init = {}, {
    timeoutMs = FIRST_BYTE_TIMEOUT_MS,
    delaysMs = RETRY_DELAYS_MS,
    totalTimeoutMs = Infinity,
    retryTimeout = true,
    retryJsonErrors = true,
    canDispatch,
    isCurrent = canDispatch,
  } = {}) {
    const outer = init.signal;
    const deadline = performance.now() + totalTimeoutMs;
    const timeoutError = cause => new GatewayError('The AiMagic server did not respond in time.', { code: 'TIMEOUT', ...(cause && { cause }) });
    for (let attempt = 0; ; attempt += 1) {
      if (!current(isCurrent, outer)) throw Object.assign(new Error('Gateway request no longer current.'), { name: 'AbortError', code: 'REQUEST_CANCELLED' });
      const remaining = Math.min(timeoutMs, deadline - performance.now());
      if (remaining <= 0) throw timeoutError();
      const controller = new AbortController();
      let timedOut = false;
      const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
      const timer = Number.isFinite(remaining) ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, remaining) : null;
      try {
        const response = await authorizedFetch(fetchImpl, url, { ...init, signal }, isCurrent);
        if (RETRYABLE_STATUSES.has(response.status) && attempt < delaysMs.length &&
            (retryJsonErrors || !response.headers?.get?.('content-type')?.includes('application/json'))) {
          try { void Promise.resolve(response.body?.cancel?.()).catch(() => {}); } catch {}
        } else {
          return response;
        }
      } catch (err) {
        if (!current(isCurrent, outer)) throw err;
        if (timedOut && !retryTimeout) throw timeoutError();
        if (attempt >= delaysMs.length) {
          if (timedOut) throw timeoutError(err);
          throw err;
        }
      } finally {
        clearTimeout(timer);
      }
      if (deadline - performance.now() <= delaysMs[attempt]) throw timeoutError();
      await sleep(delaysMs[attempt], undefined, { signal: outer ?? undefined });
    }
  };
}

module.exports = { FIRST_BYTE_TIMEOUT_MS, RETRY_DELAYS_MS, RETRYABLE_STATUSES, createRetryFetch, startTiming };
