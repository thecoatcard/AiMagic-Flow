'use strict';

// One chat request owns one batcher. The first chunk is immediate; subsequent small chunks
// share a short IPC window, and all non-chunk events flush the prefix in order.
function createChatEventBatcher({ emit, intervalMs = 16, maxChars = 4096, schedule = setTimeout, unschedule = clearTimeout }) {
  let seenFirst = false;
  let pending = '';
  let timer = null;
  let closed = false;

  function flush() {
    if (timer !== null) unschedule(timer);
    timer = null;
    if (closed || !pending) return;
    const text = pending;
    pending = '';
    emit('chat:chunk', text);
  }

  function close() {
    closed = true;
    if (timer !== null) unschedule(timer);
    timer = null;
    pending = '';
  }

  function send(channel, value) {
    if (closed) return;
    if (channel === 'chat:chunk') {
      if (typeof value !== 'string' || !value) return;
      if (!seenFirst) {
        seenFirst = true;
        emit(channel, value);
        return;
      }
      pending += value;
      if (pending.length >= maxChars) flush();
      else if (timer === null) timer = schedule(flush, intervalMs);
      return;
    }
    flush();
    emit(channel, value);
    if (channel === 'chat:done' || channel === 'chat:error') close();
  }

  return { send, flush, close };
}
module.exports = { createChatEventBatcher };
