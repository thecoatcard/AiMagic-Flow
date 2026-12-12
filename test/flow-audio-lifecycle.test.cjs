const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../flow-dist', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function renderer({ noFlush = false, failedDevice, delayed } = {}) {
  const handlers = {}, messages = [], inputs = [], tracks = [], contexts = [], nodes = [];
  let Processor;
  vm.runInNewContext(source('audio-worklet.js'), {
    Int16Array,
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor(_name, constructor) { Processor = constructor; },
  });
  const audio = {
    onStart(fn) { handlers.start = fn; }, onStop(fn) { handlers.stop = fn; },
    onCue() {}, onList() {},
    started: () => messages.push('started'), stopped: () => messages.push('stopped'),
    failed: (channel, message) => messages.push([channel, message]),
    sendChunk: data => messages.push(new Int16Array(data)),
  };
  vm.runInNewContext(source('audio.js'), {
    ArrayBuffer, setTimeout, clearTimeout, flowApi: { audio },
    navigator: { mediaDevices: { async getUserMedia({ audio }) {
      inputs.push(audio.deviceId?.exact);
      if (failedDevice && audio.deviceId) throw Object.assign(new Error('missing'), { name: failedDevice });
      if (delayed) await delayed;
      const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } } },
    AudioContext: class {
      state = 'running';
      constructor({ sampleRate }) { this.sampleRate = sampleRate; contexts.push(this); }
      audioWorklet = { addModule: async () => {} };
      createMediaStreamSource() { return { connect() {} }; }
      async close() { this.state = 'closed'; }
    },
    AudioWorkletNode: class {
      constructor(_ctx, _name, options) {
        const worklet = this.worklet = new Processor(options);
        this.port = { postMessage: data => { if (!noFlush) worklet.port.onmessage({ data }); } };
        worklet.port.postMessage = data => this.port.onmessage?.({ data });
        nodes.push(this);
      }
    },
  });
  return { handlers, messages, inputs, tracks, contexts, nodes };
}

test('live renderer sends first 40 ms promptly, and the exact short PCM tail before stopped', async () => {
  const s = renderer();
  s.handlers.start();
  await tick();
  const worklet = s.nodes[0].worklet;
  for (let i = 0; i < 4; i++) worklet.process([[new Float32Array(128).fill(-1)]]);
  assert.deepEqual(s.messages, ['started']);
  worklet.process([[new Float32Array(128).fill(1)]]);
  assert.equal(s.messages[1].length, 640);
  assert.equal(s.messages[1][0], -32768);
  assert.equal(s.messages[1][639], 32767);
  worklet.process([[new Float32Array(77).fill(0.5)]]);
  s.handlers.stop();
  await tick();
  assert.equal(s.messages[2].length, 77);
  assert.equal(s.messages[2][76], 16383);
  assert.equal(s.messages[3], 'stopped');
  assert.equal(worklet.process([[new Float32Array(1)]]), false);
  assert.equal(s.messages.length, 4);
  assert.equal(s.tracks[0].readyState, 'ended');
  assert.equal(s.contexts[0].state, 'closed');
});

test('quick release during startup closes the late track, then a fresh recording owns the next frames', async () => {
  let grant;
  const s = renderer({ delayed: new Promise(resolve => { grant = resolve; }) });
  s.handlers.start(); s.handlers.stop(); s.handlers.start();
  await tick();
  assert.deepEqual(s.messages, []);
  grant();
  await tick();
  assert.deepEqual(s.messages, ['started', 'stopped', 'started']);
  assert.equal(s.tracks[0].readyState, 'ended');
  assert.equal(s.tracks[1].readyState, 'live');
  s.nodes[0].worklet.port.postMessage(new ArrayBuffer(640));
  assert.equal(s.messages.length, 3);
  s.handlers.stop();
  await tick();
});

test('a missing saved microphone falls back, but permission denial does not', async () => {
  for (const name of ['NotFoundError', 'OverconstrainedError', 'NotAllowedError']) {
    const s = renderer({ failedDevice: name });
    s.handlers.start('saved');
    await tick();
    if (name === 'NotAllowedError') {
      assert.deepEqual(s.inputs, ['saved']);
      assert.equal(s.messages[0][0], 'audio:started');
      assert.equal(s.contexts[0].state, 'closed');
    } else {
      assert.deepEqual(s.inputs, ['saved', undefined]);
      assert.deepEqual(s.messages, ['started']);
      s.handlers.stop(); await tick();
    }
  }
});

test('unplug and worklet failures emit one live error and release the microphone', async () => {
  for (const type of ['unplug', 'processor']) {
    const s = renderer();
    s.handlers.start();
    await tick();
    if (type === 'unplug') s.tracks[0].onended();
    else s.nodes[0].onprocessorerror();
    await tick();
    assert.equal(s.messages[1][0], 'audio:stream');
    assert.equal(s.messages.length, 2);
    assert.equal(s.contexts[0].state, 'closed');
    assert.equal(s.tracks[0].readyState, 'ended');
  }
});

test('a missing flush acknowledgement fails the stop instead of accepting a truncated recording', async () => {
  const s = renderer({ noFlush: true });
  s.handlers.start();
  await tick();
  s.handlers.stop();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(s.messages[1][0], 'audio:stopped');
  assert.match(s.messages[1][1], /flush timed out/);
  assert.equal(s.tracks[0].readyState, 'ended');
});
