'use strict';

// Canonical runtime error taxonomy shared across chat, Live Voice, and connected apps.
// Never authorizes automatic replay of unknown outcomes or potential writes.
function classifyRuntimeError(err, { potentialWrite = false } = {}) {
  const status = Number(err?.status) || 0;
  const code = String(err?.code || '');
  const name = String(err?.name || '');
  const pending = err?.verifiedState ? ['ADMITTED','RESERVED','DISPATCHING'].includes(err.verifiedState) : code === 'REQUEST_PENDING';
  const resumeSafe = !pending && !potentialWrite && err?.textResumeAllowed === true &&
    typeof err?.partialText === 'string' && !!err.partialText.trim() &&
    ['OUTCOME_UNKNOWN','PROVIDER_INTERRUPTED'].includes(code);

  if (name === 'AbortError' || code === 'REQUEST_CANCELLED' || code === 'CANCELLED') {
    return {
      code: 'CANCELLED',
      message: 'The request was stopped before finishing.',
      retrySafe: !potentialWrite,
      resumeSafe: false,
      waitRecommended: false,
    };
  }
  if (status === 401 || status === 403 || ['UNAUTHORIZED','TOKEN_EXPIRED','FORBIDDEN','CAPABILITY_DENIED','COMPOSIO_AUTH','COMPOSIO_ACCESS_DENIED'].includes(code)) {
    const denied = status === 403 || ['FORBIDDEN','CAPABILITY_DENIED','COMPOSIO_ACCESS_DENIED'].includes(code);
    return {
      code: 'AUTH',
      message: code === 'COMPOSIO_AUTH'
        ? 'The connected apps service rejected its API key. Ask your administrator to check the Composio configuration.'
        : denied
          ? 'This AI capability is not enabled for your account.'
          : 'Session expired or unauthorized. Please sign in again.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: false,
    };
  }
  if (code === 'STALE_SLOT' || (err?.staleSlot === true && (status === 429 || code === 'REQUEST_PENDING'))) {
    return {
      code: 'STALE_SLOT',
      message: 'An earlier request slot appears stuck. Wait a moment or check active requests before trying again.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: true,
    };
  }
  if ((status === 429 && (err?.quotaReason === 'concurrent' || err?.liveLimitReason === 'concurrent')) || code === 'SESSION_LIMIT' || code === 'APP_CONCURRENCY') {
    return {
      code: 'APP_CONCURRENCY',
      message: err?.liveLimitReason === 'concurrent'
        ? 'Another session is using the available Live Voice capacity. Wait for it to finish before starting again.'
        : code === 'SESSION_LIMIT'
          ? 'Live Voice reached its session limit. Start it again.'
          : 'Another AI request is currently using your available capacity. Wait for it to finish before trying again.',
      retrySafe: err?.preAdmissionConcurrent === true && !potentialWrite,
      resumeSafe: false,
      waitRecommended: true,
    };
  }
  if (status === 429 || ['QUOTA_EXCEEDED','RATE_LIMITED','COMPOSIO_LIMIT','PROVIDER_LIMIT'].includes(code)) {
    return {
      code: 'PROVIDER_LIMIT',
      message: code === 'COMPOSIO_LIMIT'
        ? 'The connected-app usage limit was reached. Try again when the plan resets.'
        : code === 'RATE_LIMITED'
          ? 'Requests are arriving too quickly. Please wait and try again.'
          : err?.liveLimitReason === 'quota' || (!status && code === 'QUOTA_EXCEEDED')
            ? 'Usage limit reached. Try again later.'
            : 'Rate limit or usage limit exceeded. Please wait and try again.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: true,
    };
  }
  if (code === 'TOOL_BUDGET' || code === 'FLOW_TOOL_BUDGET' || err?.stopReason === 'budget') {
    return {
      code: 'TOOL_BUDGET',
      message: 'The bounded tool budget was reached before finishing. Review confirmed progress before continuing.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: false,
    };
  }
  if (status === 504 || name === 'TimeoutError' || ['TIMEOUT','GATEWAY_START_TIMEOUT','ETIMEDOUT','ABORT_ERR_TIMEOUT'].includes(code)) {
    return {
      code: 'TIMEOUT',
      message: code === 'GATEWAY_START_TIMEOUT'
        ? 'The answer took too long to start.'
        : 'The request timed out before finishing.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: true,
    };
  }
  if (status === 400 || status === 422 || ['VALIDATION_FAILED','INVALID_ARGUMENT','COMPOSIO_ACTION_REJECTED','INVALID_FRAME','FRAME_TOO_LARGE'].includes(code)) {
    return {
      code: 'VALIDATION_FAILED',
      message: 'The request could not be validated. Check the inputs and try again.',
      retrySafe: false,
      resumeSafe: false,
      waitRecommended: false,
    };
  }
  let message = 'AiMagic did not receive a complete answer. The previous request could not be confirmed.';
  if (pending) message = 'Your earlier request is still running. Wait before sending it again.';
  else if (err?.verifiedState === 'SUCCEEDED') message = 'The server finished the request, but the complete answer was not received. The original request was not repeated.';
  else if (['FAILED','CANCELLED'].includes(err?.verifiedState)) message = 'The earlier request ended before the complete answer was received. The original request was not repeated.';
  else if (code === 'PROVIDER_INTERRUPTED') message = 'The model was interrupted while answering. The partial answer is still here.';
  else if (code === 'RESULT_NOT_REPLAYABLE' && err?.state === 'SUCCEEDED') message = 'The previous answer could not be recovered.';
  return {
    code: 'OUTCOME_UNKNOWN',
    message,
    retrySafe: false,
    resumeSafe,
    waitRecommended: pending,
  };
}

// UI-facing reliability messages. Never silently replay an unknown request;
// a text-only prompt may be restored for an explicit user retry. Possible
// app writes require review of the previous attempt rather than a resend hint.
function chatFailureMessage(error, formatted, potentialWrite = false) {
  const code = error?.code;
  const pending = error?.verifiedState ? ['ADMITTED','RESERVED','DISPATCHING'].includes(error.verifiedState) : code === 'REQUEST_PENDING';
  let message = formatted || 'AiMagic could not finish the answer.';
  if (pending) message = 'Your earlier request is still running. Wait before sending it again.';
  else if (code === 'OUTCOME_UNKNOWN' || code === 'REQUEST_PENDING' || error?.state === 'UNRESOLVED') {
    if (error?.verifiedState === 'SUCCEEDED') message = 'The server finished the request, but the complete answer was not received. The original request was not repeated.';
    else if (['FAILED','CANCELLED'].includes(error?.verifiedState)) message = 'The earlier request ended before the complete answer was received. The original request was not repeated.';
    else message = 'AiMagic did not receive a complete answer. The previous request could not be confirmed.';
  } else if (code === 'PROVIDER_INTERRUPTED') {
    message = 'The model was interrupted while answering. The partial answer is still here.';
  } else if (code === 'TIMEOUT' || code === 'GATEWAY_START_TIMEOUT') {
    message = 'The answer took too long to start.';
  } else if (code === 'RESULT_NOT_REPLAYABLE' && error?.state === 'SUCCEEDED') {
    message = 'The previous answer could not be recovered.';
  }
  if (potentialWrite) message += ' Check the earlier app actions before sending this request again.';
  const resumeSafe = !pending && !potentialWrite && error?.textResumeAllowed === true && typeof error?.partialText === 'string' && !!error.partialText.trim() && ['OUTCOME_UNKNOWN','PROVIDER_INTERRUPTED'].includes(code);
  if (resumeSafe) message += ' The partial answer is preserved. You can continue it as a new text-only request without repeating app actions.';
  return { message, retrySafe: !pending && !potentialWrite, ...(resumeSafe && {resumeSafe:true}) };
}
// Resolve only the server's scoped status receipt. Never re-dispatch an unknown request.
async function resolveChatOutcome(error, {lookup, signal} = {}) {
  if (!error || !['OUTCOME_UNKNOWN','REQUEST_PENDING'].includes(error.code) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(error.requestId || '') || typeof lookup !== 'function' || signal?.aborted) return error;
  const limit = AbortSignal.timeout(3000);
  const bounded = signal ? AbortSignal.any([signal, limit]) : limit;
  let stop;
  try {
    const cancelled = new Promise(resolve => { stop=()=>resolve(null); bounded.addEventListener('abort',stop,{once:true}); if (bounded.aborted) stop(); });
    const status = await Promise.race([Promise.resolve().then(()=>lookup(error.requestId,bounded)).catch(()=>null),cancelled]);
    if (!signal?.aborted && typeof status?.request_id === 'string' && status.request_id.toLowerCase() === error.requestId.toLowerCase() && status?.operation === 'flow_chat' && ['ADMITTED','RESERVED','DISPATCHING','FAILED','CANCELLED','SUCCEEDED','UNRESOLVED'].includes(status.state)) {
      error.verifiedState = status.state;
    }
  } finally { if (stop) bounded.removeEventListener('abort',stop); }
  return error;
}
module.exports = { classifyRuntimeError, chatFailureMessage, resolveChatOutcome };