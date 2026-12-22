/* Paint a growing chat answer at an adaptive cadence, with immediate first paint.
 * The terminal renderer draws the full final answer synchronously; cancel() only
 * removes queued partial paints. No content or account data lives here. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FlowChatRenderScheduler = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function renderInterval(chars, previousMs) {
    const floor = chars >= 16000 ? 100 : chars >= 4000 ? 65 : 40;
    return Math.max(floor, Math.min(180, Math.ceil(Math.max(0, previousMs) * 2)));
  }

  function create({ render, getLength, now = () => performance.now(), schedule = setTimeout, unschedule = clearTimeout }) {
    let timer = null;
    let lastPaintAt = null;
    let previousMs = 0;
    let generation = 0;
    function request() {
      if (timer !== null) return;
      const current = generation;
      const delay = lastPaintAt === null ? 0 : Math.max(0, lastPaintAt + renderInterval(getLength(), previousMs) - now());
      timer = schedule(() => {
        if (current !== generation) return;
        timer = null;
        const started = now();
        // Record start time before painting: a synchronous render may itself be expensive.
        lastPaintAt = started;
        try { render(); }
        finally { previousMs = Math.max(0, now() - started); }
      }, delay);
    }
    function cancel() {
      generation++;
      if (timer !== null) unschedule(timer);
      timer = null;
      lastPaintAt = null;
      previousMs = 0;
    }
    return { request, cancel };
  }
  return { create, renderInterval };
});
