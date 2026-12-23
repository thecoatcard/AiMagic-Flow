'use strict';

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
module.exports = { chatFailureMessage, resolveChatOutcome };