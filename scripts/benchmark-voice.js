// Run with Electron: electron scripts/benchmark-voice.js path/to/16khz-mono-pcm16.wav [seconds]
// Uses the app's saved Gemini key, but never prints the key or transcript.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { setTimeout: delay } = require('node:timers/promises');

function loadPipeline() {
  const file = path.join(__dirname, '..', 'flow-dist', 'flow-engine.js');
  const source = fs.readFileSync(process.env.AIMAGIC_BENCH_ENGINE || file, 'utf8');
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  loaded._compile(source + '\nmodule.exports.benchmarkInternals = { SttSession, geminiLiveConnect, GeminiCleanupClient, processTranscript, ConfigStore };\n', file);
  return loaded.exports.benchmarkInternals;
}

function pcmFromWave(file) {
  const wav = fs.readFileSync(file);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Expected a WAV file.');
  }
  let format;
  let audio;
  for (let at = 12; at + 8 <= wav.length;) {
    const kind = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const body = at + 8;
    if (body + size > wav.length || (kind === 'fmt ' && size < 16)) throw new Error('Truncated WAV chunk.');
    if (kind === 'fmt ') {
      format = { codec: wav.readUInt16LE(body), channels: wav.readUInt16LE(body + 2), rate: wav.readUInt32LE(body + 4), bits: wav.readUInt16LE(body + 14) };
    }
    if (kind === 'data') audio = wav.subarray(body, body + size);
    at = body + size + (size & 1);
  }
  if (!format || format.codec !== 1 || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16 || !audio?.length || audio.length % 2) {
    throw new Error('Expected 16 kHz mono PCM16 WAV.');
  }
  return audio;
}

const savedProfile = path.join(app.getPath('appData'), 'aimagic-flow');

async function main() {
  const audio = pcmFromWave(process.argv[2]);
  const seconds = Number(process.argv[3] || 60);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Invalid duration.');
  const keyFile = path.join(savedProfile, 'api-key.bin');
  const key = process.env.GEMINI_API_KEY || safeStorage.decryptString(fs.readFileSync(keyFile));
  const { SttSession, geminiLiveConnect, GeminiCleanupClient, processTranscript, ConfigStore } = loadPipeline();
  const config = new ConfigStore(path.join(savedProfile, 'flow-config.json')).get();
  const connect = geminiLiveConnect(key, config.models.stt, config.dictionary.slice(0, 100).map(({ term }) => term));
  const streamEndEvents = [];
  let stoppedAt;
  const stt = new SttSession((handlers) => connect({
    ...handlers,
    onmessage: (message) => {
      const content = message.serverContent;
      if (stoppedAt !== undefined && content) {
        const transcription = content.inputTranscription;
        streamEndEvents.push({ ms: Math.round(performance.now() - stoppedAt), chars: transcription?.text?.length,
          finished: transcription?.finished, interimChars: content.interimInputTranscription?.text?.length,
          turnComplete: content.turnComplete, generationComplete: content.generationComplete });
      }
      handlers.onmessage(message);
    },
  }));
  try {
    const pcm = audio.subarray(0, Math.floor(seconds * 16000) * 2);
    const beganAt = performance.now();
    for (let offset = 0; offset < pcm.length; offset += 3200) {
      const end = Math.min(offset + 3200, pcm.length);
      await delay(Math.max(0, beganAt + end / 32 - performance.now()));
      stt.pushAudio(pcm.subarray(offset, end));
    }
    stoppedAt = performance.now();
    const transcript = await stt.finish();
    const sttMs = Math.round(performance.now() - stoppedAt);
    if (!transcript.text) throw new Error('Gemini returned no transcript.');
    async function clean(text, cleanupConfig) {
      const beganAt = performance.now();
      const errors = [];
      const result = await processTranscript(text, {
        config: cleanupConfig,
        client: new GeminiCleanupClient(key, config.models.cleanup),
        onError: (error) => errors.push({ name: error?.name, status: error?.status, reason: error?.name === 'CleanupOutputError' ? error.reason : undefined }),
      });
      return { ms: Math.round(performance.now() - beganAt), text: result.kind === 'insert' ? result.text : '', errors };
    }
    const processed = await clean(transcript.text, config);
    const dirty = 'Um, I I think we should meet on Friday. No wait, make that Monday.';
    const smoke = await clean(dirty, { ...config, cleanupLevel: 'light', outputLanguage: '' });
    const correctionKept = /\bMonday\b/i.test(smoke.text) && !/\b(?:Friday|no wait)\b/i.test(smoke.text);
    const fillersRemoved = !/\bum\b|\bI\s+I\b/i.test(smoke.text);
    const cleanupSmokePassed = correctionKept && fillersRemoved && !smoke.errors.length;
    const sentences = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(transcript.text)]
      .map(({ segment }) => segment.trim().toLowerCase());
    console.log(JSON.stringify({ audioSeconds: transcript.audioSeconds, transcriptChars: transcript.text.length,
      transcriptSentences: sentences.length, repeatedSentences: sentences.length - new Set(sentences).size,
      sttMs, finalizeMs: transcript.finalizeMs, timedOut: transcript.timedOut, streamEndEvents,
      cleanupLevel: config.cleanupLevel, cleanupMs: processed.ms, stopToTextMs: sttMs + processed.ms,
      cleanedChars: processed.text.length, cleanupChangedText: processed.text !== transcript.text, cleanupErrors: processed.errors,
      cleanupSmokeMs: smoke.ms, cleanupSmokePassed, correctionKept, fillersRemoved, cleanupSmokeErrors: smoke.errors }));
    return cleanupSmokePassed && !processed.errors.length ? 0 : 1;
  } finally {
    stt.cancel?.();
  }
}

const benchmarkProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'aimagic-voice-bench-'));
const localState = path.join(savedProfile, 'Local State');
if (!process.env.GEMINI_API_KEY && fs.existsSync(localState)) {
  fs.copyFileSync(localState, path.join(benchmarkProfile, 'Local State'));
}
app.setPath('userData', benchmarkProfile);
app.once('quit', () => {
  try {
    fs.rmSync(benchmarkProfile, { recursive: true, force: true });
  } catch {
    // Chromium can still have a cache file open during shutdown on Windows.
  }
});
app.whenReady().then(main).then((code) => app.exit(code), (error) => {
  console.error(String(error?.message || error).replace(/key=[^&\s]+|AIza[\w-]{20,}/gi, '[key]'));
  app.exit(1);
});
