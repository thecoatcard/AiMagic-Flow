const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('../test-support/load.cjs');
const { Dictation } = load('src/desktop/dictation.js');
const { SttSession } = load('src/core/stt.js');

const expected = 'कल 10:30 पर deployment review है; api.example.test मत बदलना।';
const first = Buffer.alloc(1280, 18);
const next = Buffer.alloc(1280, 22);

for (const focusChanges of [false, true]) {
  test('mixed Hindi/English replay, focus changes=' + focusChanges, async () => {
    let event;
    let hwnd = 91;
    const calls = [], buffered = [], pastes = [], overlays = [];
    const speech = new SttSession(async h => {
      calls.push(h);
      return {
        supportsCleanup: true,
        sendPcm(b) { if (calls.length === 2) buffered.push(b); },
        sendRealtimeInput(p) {
          if (p.audioStreamEnd) {
            h.onmessage({ serverContent: { inputTranscription: { text: expected, finished: true } } });
          }
        },
        close() {},
      };
    });
    const d = new Dictation({
      tailMs: 0, silenceWarnMs: 0, overlay: v => overlays.push(v), now: Date.now, log() {},
      foregroundWindowId: () => hwnd, newStt: () => speech,
      mic: { start: async f => { event = f; }, stop: async () => {} },
      process: async text => ({ kind: 'insert', text }),
      inserter: { insert: async (text, html, window) => pastes.push({ text, window }) },
    });
    await d.keyDown();
    await speech.connecting;
    event(first);
    calls[0].onmessage({ serverContent: { inputTranscription: { text: 'कल 10:30', finished: true } } });
    calls[0].onclose({ code: 1006 });
    event(next);
    await speech.connecting;
    calls[0].onmessage({ serverContent: { inputTranscription: { text: 'stale wrong words', finished: true } } });
    if (focusChanges) hwnd = 99;
    await d.keyUp();
    assert.equal(calls.length, 2);
    assert.deepEqual(Buffer.concat(buffered), Buffer.concat([first, next]));
    assert.equal(d.lastText, expected);
    assert.equal(d.canCopy, focusChanges);
    assert.deepEqual(pastes, focusChanges ? [] : [{ text: expected, window: 91 }]);
    assert.equal(overlays.at(-1).state, focusChanges ? 'error' : 'done');
  });
}
