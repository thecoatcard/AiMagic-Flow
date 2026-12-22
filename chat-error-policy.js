'use strict';

// UI-facing reliability messages. Never silently replay an unknown request;
// a text-only prompt may be restored for an explicit user retry. Possible
// app writes require review of the previous attempt rather than a resend hint.
function chatFailureMessage(error, formatted, potentialWrite = false) {
  const code = error?.code;
  const pending = code === 'REQUEST_PENDING';
  let message = formatted || 'AiMagic could not finish the answer.';
  if (pending) message = 'Your earlier request is still running. Wait before sending it again.';
  else if (code === 'OUTCOME_UNKNOWN' || error?.state === 'UNRESOLVED') {
    message = 'AiMagic did not receive a complete answer. The previous request could not be confirmed.';
  } else if (code === 'PROVIDER_INTERRUPTED') {
    message = 'The model was interrupted while answering. The partial answer is still here.';
  } else if (code === 'TIMEOUT' || code === 'GATEWAY_START_TIMEOUT') {
    message = 'The answer took too long to start.';
  } else if (code === 'RESULT_NOT_REPLAYABLE' && error?.state === 'SUCCEEDED') {
    message = 'The previous answer could not be recovered.';
  }
  if (potentialWrite) message += ' Check the earlier app actions before sending this request again.';
  return { message, retrySafe: !pending && !potentialWrite };
}
module.exports = { chatFailureMessage };