const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../flow-dist', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function renderer({ noFlush = false, failedDevice, delayed } = {}) {
  let epoch=0;
  const handlers = {}, messages = [], inputs = [], tracks = [], contexts = [], nodes = [], sources = [];
  let Processor;
  vm.runInNewContext(source('audio-worklet.js'), {
    Int16Array,
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor(_name, constructor) { Processor = constructor; },
  });
  const audio = {
    onStart(fn) { handlers.start = fn; }, onStop(fn) { handlers.stop = fn; },
    onCue() {}, onList() {},
    onPlay(fn) { handlers.play = (bytes, explicit = ++epoch) => fn(bytes, explicit); }, onFlush(fn) { handlers.flush = fn; }, onMute(fn) { handlers.mute = fn; },
    idle: epoch => messages.push(['idle',epoch]),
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
      currentTime = 0;
      destination = {};
      constructor({ sampleRate }) { this.sampleRate = sampleRate; contexts.push(this); }
      createBuffer(_channels, length, rate) {
        const data = new Float32Array(length);
        return { length, duration: length / rate, getChannelData: () => data };
      }
      createBufferSource() {
        const src = {
          buffer: null, startedAt: null, stopped: false, onended: null,
          connect() {}, start(at) { this.startedAt = at; sources.push(this); }, stop() { this.stopped = true; },
        };
        return src;
      }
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
  return { handlers, messages, inputs, tracks, contexts, nodes, sources };
}
const speaker = (s) => s.contexts.filter((c) => c.sampleRate === 24000).at(-1);
const pcmBuffer = (...values) => new Int16Array(values).buffer;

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

// ---- Live Voice playback, interruption and mute ----------------------------------------------------------------------

test('spoken audio plays at 24 kHz back to back and invalid chunks are ignored', () => {
  const s = renderer();
  s.handlers.play(pcmBuffer(16384, -16384, 0, 8192));
  s.handlers.play(pcmBuffer(1, 2));
  s.handlers.play(new ArrayBuffer(3));
  s.handlers.play(new ArrayBuffer(0));
  s.handlers.play('not audio');
  const ctx = speaker(s);
  assert.equal(ctx.sampleRate, 24000);
  assert.equal(s.sources.length, 2);
  assert.equal(s.sources[0].buffer.getChannelData(0)[0], 0.5);
  assert.equal(s.sources[0].buffer.getChannelData(0)[1], -0.5);
  assert.ok(s.sources[0].startedAt > 0, 'a short lead so the first sample is not clipped');
  assert.ok(Math.abs(s.sources[1].startedAt - (s.sources[0].startedAt + 4 / 24000)) < 1e-9, 'no gap between chunks');
});

test('interruption stops everything queued at once, reports no idle, and the next reply starts fresh', () => {
  const s = renderer();
  s.handlers.play(pcmBuffer(1, 2, 3, 4));
  s.handlers.play(pcmBuffer(5, 6, 7, 8));
  s.handlers.flush();
  assert.ok(s.sources.every((src) => src.stopped));
  assert.ok(s.sources.every((src) => src.onended === null), 'a stopped source cannot report idle');
  assert.ok(!s.messages.some(m=>Array.isArray(m)&&m[0]==='idle'));
  s.handlers.flush(); // nothing queued: harmless
  s.handlers.play(pcmBuffer(9, 9));
  assert.equal(s.sources.length, 3);
  assert.equal(s.sources[2].stopped, false);
  assert.ok(s.sources[2].startedAt < s.sources[0].startedAt + 1, 'the queue clock restarted after the flush');
});

test('idle is reported once, when the last queued chunk finishes', () => {
  const s = renderer();
  s.handlers.play(pcmBuffer(1, 2));
  s.handlers.play(pcmBuffer(3, 4));
  s.sources[0].onended();
  assert.ok(!s.messages.some(m=>Array.isArray(m)&&m[0]==='idle'));
  s.sources[1].onended();
  assert.deepEqual(s.messages.filter(m=>Array.isArray(m)&&m[0]==='idle'), [['idle',2]]);
});

test('mute turns the live track off without releasing it, and unmute restores it', async () => {
  const s = renderer();
  s.handlers.start();
  await tick();
  s.handlers.mute(true);
  assert.equal(s.tracks[0].enabled, false);
  assert.equal(s.tracks[0].readyState, 'live', 'the call still owns the microphone');
  s.handlers.mute(false);
  assert.equal(s.tracks[0].enabled, true);
  s.handlers.stop();
  await tick();
});

test('a mute pressed before the microphone opens applies to it, and ending the call clears the mute', async () => {
  const s = renderer();
  s.handlers.mute(true);
  s.handlers.start();
  await tick();
  assert.equal(s.tracks[0].enabled, false);
  s.handlers.stop();
  await tick();
  s.handlers.start();
  await tick();
  assert.equal(s.tracks[1].enabled, true, 'the next recording starts unmuted');
  s.handlers.stop();
  await tick();
});

test('ending the call closes the speaker and the microphone, and dictation right after starts clean', async () => {
  const s = renderer();
  s.handlers.start();
  await tick();
  s.handlers.play(pcmBuffer(1, 2, 3, 4));
  const firstSpeaker = speaker(s);
  s.handlers.stop();
  s.handlers.start(); // dictation immediately after the call
  await tick();
  assert.equal(firstSpeaker.state, 'closed');
  assert.ok(s.sources[0].stopped);
  assert.equal(s.tracks[0].readyState, 'ended');
  assert.equal(s.tracks[1].readyState, 'live');
  assert.deepEqual(s.messages.filter((m) => typeof m === 'string'), ['started', 'stopped', 'started']);
  // A late reply chunk from the ended call opens a new speaker only if the page is asked to play again.
  s.handlers.play(pcmBuffer(7, 7));
  assert.notEqual(speaker(s), firstSpeaker);
  s.handlers.stop();
  await tick();
});

test('a failed stop still closes the speaker', async () => {
  const s = renderer({ noFlush: true });
  s.handlers.start();
  await tick();
  s.handlers.play(pcmBuffer(1, 2));
  s.handlers.stop();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(speaker(s).state, 'closed');
  assert.match(s.messages.find((m) => Array.isArray(m) && m[0] === 'audio:stopped')[1], /flush timed out/);
});

test('duplicate or interrupted audio source completion cannot emit idle for newer playback',()=>{
  const s=renderer();
  s.handlers.play(pcmBuffer(1,2),100);
  const stale=s.sources[0].onended;
  s.handlers.flush();
  s.handlers.play(pcmBuffer(3,4),102);
  stale();
  assert.deepEqual(s.messages,[]);
  const current=s.sources[1].onended;
  current();current();stale();
  assert.deepEqual(s.messages,[['idle',102]]);
});
