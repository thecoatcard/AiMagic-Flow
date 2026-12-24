// Live Voice at the engine level: exclusive microphone ownership with dictation, playback, interruption, mute and release.
// The rebuilt engine runs in a child process against a fake Electron (test-support/live-voice-child.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, '.build', 'live-voice', 'flow-engine.js');

execFileSync(process.execPath, [path.join(root, 'build.mjs'), out], { cwd: root, stdio: 'pipe' });
const r = JSON.parse(execFileSync(process.execPath, [path.join(root, 'test-support', 'live-voice-child.cjs'), out], {
  cwd: root, encoding: 'utf8', timeout: 60000,
}));

test('the engine exposes the Live Voice controls', () => {
  for (const name of ['startLiveVoice', 'stopLiveVoice', 'playLiveVoice', 'interruptLiveVoice', 'muteLiveVoice', 'isLiveVoiceActive']) {
    assert.ok(r.members.includes(name), name);
  }
});

test('a call owns the microphone and forwards chunks only while it is not muted', () => {
  assert.deepEqual(r.start, { ok: true });
  assert.equal(r.activeAfterStart, true);
  assert.equal(r.heardAfterFirstChunk, 1);
  assert.equal(r.heardWhileMuted, 1);
  assert.equal(r.heardAfterUnmute, 2);
});

test('playback, interruption and mute reach the audio page, and idle comes only from that page', () => {
  assert.deepEqual(r.playCommands.map(c=>c.slice(0,2)), [
    ['audio:mute', true], ['audio:mute', false], ['audio:play', { bytes: 4800 }], ['audio:flush'], ['audio:play',{bytes:2400}],
  ]);
  assert.ok(r.playCommands[4][2]>r.playCommands[2][2]);
  assert.equal(r.staleIdleEvents,0);
  assert.equal(r.idleEvents, 1);
});

test('dictation, a second call and a mic test cannot start while a call owns the microphone', () => {
  assert.equal(r.chatVoiceWhileLive.ok, false);
  assert.match(r.chatVoiceWhileLive.error, /Live Voice is on/);
  assert.equal(r.secondCall.ok, false);
  assert.match(r.secondCall.error, /already running/);
  assert.equal(r.debugWhileLive.ok, false);
});

test('dictation can start immediately after ending a call and queues behind the release', () => {
  assert.equal(r.activeDuringStop, false);
  assert.equal(r.dictationAfterEnd.ok, true);
  assert.deepEqual(r.orderAfterEnd, ['audio:stop', 'audio:start']);
  assert.equal(r.playAfterEnd, false);
});

test('a denied microphone is reported with a code, owns nothing, and a later call can start', () => {
  assert.equal(r.denied.ok, false);
  assert.equal(r.denied.code, 'mic_denied');
  assert.equal(r.denied.error, 'Mic permission denied');
  assert.equal(r.activeAfterDenied, false);
  assert.deepEqual(r.afterDenied, { ok: true });
});

test('losing the microphone mid-call releases the speaker, tells the owner once and frees dictation', () => {
  assert.deepEqual(r.failures, ['Microphone unavailable']);
  assert.equal(r.activeAfterFailure, false);
  assert.equal(r.stopAfterFailure, true);
  assert.equal(r.flushBeforeStop, true);
});

test('sign-out and engine stop release a running call', () => {
  assert.deepEqual(r.again, { ok: true });
  assert.equal(r.activeAfterReset, false);
  assert.equal(r.stopAfterReset, true);
  assert.deepEqual(r.third, { ok: true });
  assert.equal(r.stopAfterEngineStop, true);
});

test('actual engine sensitive IPC fences account, frame and stale A-B-A lease',()=>assert.equal(r.ownerIsolation,true));
