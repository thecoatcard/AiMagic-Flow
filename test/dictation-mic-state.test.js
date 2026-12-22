const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

const flowDir = path.join(__dirname, '..', 'flow-dist');
const engine = path.join(flowDir, 'flow-engine.js');

function loadEngineExports() {
  const bundle = new Module(engine, module);
  bundle.filename = engine;
  bundle.paths = Module._nodeModulePaths(flowDir);
  bundle._compile(
    `${fs.readFileSync(engine, 'utf8')}\nmodule.exports = { Dictation, describeError, snapshot, restore, writePayload, migrateConfig };`,
    engine,
  );
  return bundle.exports;
}

function makeSilentChunk() {
  const buf = Buffer.alloc(3200);
  // Subtle ~0.004 RMS noise floor, matching a muted or very quiet mic.
  for (let i = 0; i < 1600; i++) buf.writeInt16LE(i % 2 === 0 ? 120 : -120, i * 2);
  return buf;
}

function makeSpeechChunk() {
  const buf = Buffer.alloc(3200);
  // Clear ~0.15 RMS voice-like signal.
  for (let i = 0; i < 1600; i++) buf.writeInt16LE(i % 2 === 0 ? 5000 : -5000, i * 2);
  return buf;
}

test('Dictation fails immediately when OS microphone is muted without opening STT', async () => {
  const { Dictation } = loadEngineExports();
  const states = [];
  let sttCreated = 0;
  let micStarted = 0;

  const d = new Dictation({
    isMicMuted: () => true,
    newStt: () => {
      sttCreated++;
      return { pushAudio() {}, finish: async () => ({ text: '', audioSeconds: 0, finalizeMs: 0, timedOut: false }), cancel() {} };
    },
    mic: {
      start: async () => { micStarted++; },
      stop: async () => {},
    },
    overlay: (s) => states.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  await d.keyDown();
  assert.equal(d.state, 'idle');
  assert.equal(sttCreated, 0);
  assert.equal(micStarted, 0);
  assert.deepEqual(states, [{ state: 'error', message: 'Microphone is muted' }]);
});

test('Dictation shows Starting mic before listening, warns on silence, recovers on voice, and reports silent failure', async () => {
  const { Dictation } = loadEngineExports();
  const states = [];
  let onChunk;
  let resolveMic;

  const d = new Dictation({
    isMicMuted: () => false,
    silenceWarnMs: 25,
    tailMs: 0,
    newStt: () => ({
      pushAudio() {},
      finish: async () => ({ text: '', audioSeconds: 1.0, finalizeMs: 10, timedOut: false }),
      cancel() {},
    }),
    mic: {
      start: (cb) => {
        onChunk = cb;
        return new Promise((res) => { resolveMic = res; });
      },
      stop: async () => {},
    },
    overlay: (s) => states.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  const downPromise = d.keyDown();
  assert.deepEqual(states, [{ state: 'processing', message: 'Starting mic\u2026' }]);

  resolveMic();
  await downPromise;
  assert.deepEqual(states.at(-1), { state: 'listening' });

  // Silent chunks trigger the live no-audio warning after silenceWarnMs.
  onChunk(makeSilentChunk());
  await new Promise((r) => setTimeout(r, 45));
  assert.deepEqual(states.at(-1), { state: 'listening', message: 'No mic audio' });

  // Finishing with only silent audio must show an explicit error, not hide silently.
  await d.keyUp();
  assert.equal(d.state, 'idle');
  assert.deepEqual(states.at(-1), { state: 'error', message: 'No speech heard' });
});

test('Dictation clears No mic audio warning when speech arrives and reports specific mic permission errors', async () => {
  const { Dictation, describeError } = loadEngineExports();
  const states = [];
  let onChunk;

  const d = new Dictation({
    isMicMuted: () => false,
    silenceWarnMs: 20,
    tailMs: 0,
    describeError,
    newStt: () => ({
      pushAudio() {},
      finish: async () => ({ text: 'hello world', audioSeconds: 1.0, finalizeMs: 10, timedOut: false }),
      cancel() {},
    }),
    mic: {
      start: async (cb) => { onChunk = cb; },
      stop: async () => {},
    },
    overlay: (s) => states.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  await d.keyDown();
  onChunk(makeSilentChunk());
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(states.at(-1), { state: 'listening', message: 'No mic audio' });

  onChunk(makeSpeechChunk());
  assert.deepEqual(states.at(-1), { state: 'listening' });

  await d.keyUp();
  assert.deepEqual(states.at(-1), { state: 'done' });

  // Mic start failure maps to a specific mic message rather than generic "Dictation failed."
  const failStates = [];
  const dFail = new Dictation({
    isMicMuted: () => false,
    describeError,
    newStt: () => ({ pushAudio() {}, finish: async () => ({}), cancel() {} }),
    mic: {
      start: async () => { throw new Error('NotAllowedError: Permission denied'); },
      stop: async () => {},
    },
    overlay: (s) => failStates.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  await dFail.keyDown();
  assert.deepEqual(failStates.at(-1), { state: 'error', message: 'Mic permission denied' });
});

test('Dictation reports No audio from mic when zero chunks arrive', async () => {
  const { Dictation } = loadEngineExports();
  const states = [];

  const d = new Dictation({
    isMicMuted: () => false,
    tailMs: 0,
    newStt: () => ({
      pushAudio() {},
      finish: async () => ({ text: '', audioSeconds: 0, finalizeMs: 10, timedOut: false }),
      cancel() {},
    }),
    mic: {
      start: async () => {},
      stop: async () => {},
    },
    overlay: (s) => states.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  await d.keyDown();
  await d.keyUp();
  assert.deepEqual(states.at(-1), { state: 'error', message: 'No audio from mic' });
});

test('Existing settings keep Dictation and Ask shortcuts and drop the old Command shortcut', () => {
  const { migrateConfig } = loadEngineExports();
  const { app } = migrateConfig({
    app: { hotkey: 'Ctrl+Alt+D', askHotkey: 'Ctrl+Alt+Q', commandHotkey: 'Ctrl+Alt+E' },
  });
  assert.equal(app.hotkey, 'Ctrl+Alt+D');
  assert.equal(app.askHotkey, 'Ctrl+Alt+Q');
  assert.equal(Object.hasOwn(app, 'commandHotkey'), false);
});

test('Dictation shortcut routes speech using the current selection', async (t) => {
  const { Dictation } = loadEngineExports();
  const selection = '  Original text  ';
  const speech = 'make it shorter';
  for (const [label, app, copies, expected] of [
    ['no selection', 'notepad', [''], ['cleanup', speech, ['paste', speech]]],
    ['selected text', 'notepad', [selection, selection], [['edit', selection, speech], ['paste', 'Shorter']]],
    ['selection cleared during the edit', 'notepad', [selection, ''], [['edit', selection, speech], 'selection changed']],
    ['terminal', 'windowsterminal', [], ['cleanup', speech, ['paste', speech]]],
  ]) {
    await t.test(label, async () => {
      const calls = [];
      const dictation = new Dictation({
        activeApp: async () => app,
        foregroundWindowId: () => 1,
        silenceWarnMs: 0,
        tailMs: 0,
        mic: {
          start: async (onChunk) => onChunk(makeSpeechChunk()),
          stop: async () => {},
        },
        newStt: () => ({
          pushAudio() {},
          finish: async () => ({ text: speech, audioSeconds: 1 }),
          cancel() {},
        }),
        cleanupSystem: async () => { calls.push('cleanup'); },
        process: async (text) => {
          calls.push(text);
          return { kind: 'insert', text };
        },
        command: async (text, instruction) => {
          calls.push(['edit', text, instruction]);
          return 'Shorter';
        },
        inserter: {
          copySelection: async () => {
            if (!copies.length) {
              calls.push('unexpected copy');
              return '';
            }
            return copies.shift();
          },
          insert: async (text) => { calls.push(['paste', text]); },
        },
        overlay: (state) => {
          if (state.message === 'Selection changed before the edit could be applied')
            calls.push('selection changed');
        },
        log: () => {},
        now: () => 0,
      });

      await dictation.keyDown();
      assert.deepEqual(calls, []);
      await dictation.keyUp();
      assert.deepEqual(calls, expected);
      assert.deepEqual(copies, []);
    });
  }
});

test('Inserter clipboard helpers support Electron 45 async ClipboardItem API without readHTML', async () => {
  const { snapshot, restore, writePayload } = loadEngineExports();
  let currentText = 'saved clipboard';
  let writtenItems = null;
  let cleared = false;

  class FakeClipboardItem {
    constructor(data) {
      this.data = data;
      this.types = Object.keys(data);
    }
    async getType(type) {
      return this.data[type];
    }
  }

  const asyncClipboard = {
    async read() {
      return [
        new FakeClipboardItem({
          'text/plain': new Blob([currentText], { type: 'text/plain' }),
          'text/html': new Blob(['<b>saved</b>'], { type: 'text/html' }),
        }),
      ];
    },
    async readText() {
      return currentText;
    },
    async write(items) {
      writtenItems = items;
      const plain = await items[0].getType('text/plain');
      currentText = await plain.text();
    },
    async writeText(text) {
      currentText = text;
    },
    async clear() {
      cleared = true;
      currentText = '';
    },
  };

  const saved = await snapshot(asyncClipboard);
  assert.equal(saved.legacy, false);
  assert.equal(saved.text, 'saved clipboard');
  assert.equal(saved.entries.length, 2);

  await writePayload('dictated text', '<p>dictated text</p>', asyncClipboard, FakeClipboardItem);
  assert.equal(currentText, 'dictated text');
  assert.ok(writtenItems[0] instanceof FakeClipboardItem);
  assert.deepEqual(writtenItems[0].types.sort(), ['text/html', 'text/plain']);

  await restore(saved, asyncClipboard, FakeClipboardItem);
  assert.equal(currentText, 'saved clipboard');
  assert.equal(cleared, false);
});

test('Dictation does not take the microphone while Live Voice owns it, and starts as soon as the call ends', async () => {
  const { Dictation } = loadEngineExports();
  let liveVoice = true;
  let micStarted = 0;
  const states = [];
  const d = new Dictation({
    canStart: () => !liveVoice,
    isMicMuted: () => false,
    newStt: () => ({ pushAudio() {}, finish: async () => ({ text: '', audioSeconds: 0, finalizeMs: 0, timedOut: false }), cancel() {} }),
    mic: { start: async () => { micStarted++; }, stop: async () => {} },
    overlay: (s) => states.push(s),
    log: () => {},
    now: () => 0,
    inserter: { insert: async () => {} },
    process: async (t) => ({ kind: 'insert', text: t }),
  });

  await d.keyDown();
  await d.keyDown('ask');
  assert.equal(d.state, 'idle');
  assert.equal(micStarted, 0, 'dictation and Ask leave the microphone to the call');

  liveVoice = false; // the call ended and released the microphone
  await d.keyDown();
  assert.equal(micStarted, 1);
  assert.notEqual(d.state, 'idle');
  d.reset();
});
