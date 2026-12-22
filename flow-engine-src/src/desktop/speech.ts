// Rewritten for AiMagic Flow: natural gateway voice with system-voice fallback. Same code as flow-dictation apps/desktop/src/speech.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Longest text read aloud in one go. Longer text is cut, so a stray paste cannot talk for minutes. */
const MAX_SPOKEN_CHARS = 5000;
/** One natural-voice request carries at most this many characters (the gateway limit). */
const CHUNK_CHARS = 1200;

/** Turns text into one WAV clip. Set by the app once it has a signed-in gateway. */
export type Synthesize = (text: string, signal: AbortSignal) => Promise<Buffer>;

let synthesize: Synthesize | null = null;
let current: ChildProcess | null = null;
let pending: AbortController | null = null;
/** Bumped on every stop, so a read that was stopped never plays its next clip. */
let session = 0;
let currentOwner: string | null = null;
let currentEnd: (() => void) | undefined;

/** Chooses the natural voice. Without it, or when it fails, the system voice reads the text. */
export function setSynthesizer(fn: Synthesize | null): void {
  synthesize = fn;
}

/** Stops whatever is being read. */
export function stopSpeaking(owner?: string): void {
  if(owner !== undefined && currentOwner !== owner)return;
  const ended=currentEnd;
  currentOwner=null;currentEnd=undefined;
  session++;
  pending?.abort();
  pending = null;
  try { current?.kill(); } catch { /* already exited */ }
  current = null;
  try { ended?.(); } catch { /* view may already be gone */ }
}

/** Cuts text into pieces of at most `max` characters, at sentence ends where it can. */
export function splitForSpeech(text: string, max = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let chunk = '';
  const push = () => {
    if (chunk.trim()) chunks.push(chunk.trim());
    chunk = '';
  };
  for (const sentence of text.match(/[^.!?\n]+[.!?]*\s*|[.!?]+|\n+/g) ?? []) {
    let rest = sentence;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(' ', max);
      let at = cut > max / 2 ? cut : max;
      if (at > 1 && /[\uD800-\uDBFF]/.test(rest[at-1]) && /[\uDC00-\uDFFF]/.test(rest[at])) at--;
      if (chunk.length + at > max) push();
      chunk += rest.slice(0, at);
      push();
      rest = rest.slice(at);
    }
    if (chunk.length + rest.length > max) push();
    chunk += rest;
  }
  push();
  return chunks;
}

function playWav(clip: Buffer, id: number): Promise<void> {
  return mkdtemp(join(tmpdir(), 'flow-speak-')).then(async (dir) => {
    try {
      const file = join(dir, 'clip.wav');
      await writeFile(file, clip);
      if (id !== session) return;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference="Stop"; $player=New-Object System.Media.SoundPlayer $env:FLOW_WAV; $player.Load(); $player.PlaySync()'],
          { env: { ...process.env, FLOW_WAV: file }, windowsHide: true, stdio: 'ignore' },
        );
        current = child;
        child.on('error', reject);
        child.on('exit', (code) => {
          if (current === child) current = null;
          // A killed player (stop) ends with a null code and is not a failure.
          if (code === null || code === 0) resolve();
          else reject(new Error(`player exited with ${code}`));
        });
      });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

/** Reads the text with the natural voice, one clip at a time. The next clip loads while one plays. */
async function speakNatural(text: string, onEnd?: () => void): Promise<void> {
  const id = session;
  const ctl = new AbortController();
  pending = ctl;
  const chunks = splitForSpeech(text);
  const load = (n: number) => {
    const clip = Promise.resolve().then(()=>{ctl.signal.throwIfAborted();return synthesize!(chunks[n], ctl.signal);});
    clip.catch(() => {}); // a failure is handled when the clip is awaited
    return clip;
  };
  let next: Promise<Buffer> | null = null;
  let i = 0;
  try {
    if(!chunks.length) { if(pending===ctl)pending=null;onEnd?.();return; }
    next = load(0);
    for (; i < chunks.length; i++) {
      const clip = await next!;
      if (id !== session) return;
      next = i + 1 < chunks.length ? load(i + 1) : null;
      await playWav(clip, id);
      if (id !== session) return;
    }
  } catch {
    if (id !== session) return;
    ctl.abort(); // Cancel any prefetched clip before starting the system fallback.
    if (pending === ctl) pending = null;
    // Quota used up, offline or any error: the system voice reads the rest.
    if (!speakSystem(chunks.slice(i).join(' '), onEnd)) onEnd?.();
    return;
  }
  if (pending === ctl) pending = null;
  onEnd?.();
}

/**
 * Reads text aloud with the operating system's own voice: no network, no cost, no audio leaves the PC.
 * The text goes in through the environment (Windows) or stdin (macOS), never into a command line, so
 * it cannot be read as part of a command. Returns false where there is no system voice to use.
 */
function speakSystem(spoken: string, onEnd?: () => void): boolean {
  let child: ChildProcess;
  try {
  if (process.platform === 'win32') {
    child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak($env:FLOW_SPEAK)',
      ],
      { env: { ...process.env, FLOW_SPEAK: spoken }, windowsHide: true, stdio: 'ignore' },
    );
  } else if (process.platform === 'darwin') {
    child = spawn('say', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin?.end(spoken);
  } else {
    return false;
  }
  } catch { return false; }
  let finished = false;
  const id = session;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (current === child) current = null;
    if (id === session) onEnd?.();
  };
  child.once('error', finish);
  child.once('exit', finish);
  current = child;
  return true;
}

/**
 * Reads text aloud. Uses the natural gateway voice on Windows when one is set, and the system voice
 * otherwise or when the natural voice fails. Returns false where nothing can read it.
 */
export function speak(text: string, onEnd?: () => void, owner='shared'): boolean {
  const trimmed = text.trim();
  const notice = ' The rest of the response is on screen.';
  let end = MAX_SPOKEN_CHARS - notice.length;
  if (/[\uD800-\uDBFF]/.test(trimmed[end-1]) && /[\uDC00-\uDFFF]/.test(trimmed[end])) end--;
  const spoken = trimmed.length > MAX_SPOKEN_CHARS ? trimmed.slice(0,end).trimEnd() + notice : trimmed;
  if (!spoken) return false;
  stopSpeaking();
  const id=session;
  currentOwner=owner;currentEnd=onEnd;
  const done=()=>{
    if(id!==session||currentOwner!==owner)return;
    currentOwner=null;currentEnd=undefined;
    try{onEnd?.();}catch{}
  };
  if (process.platform === 'win32' && synthesize) {
    void speakNatural(spoken, done);
    return true;
  }
  if(speakSystem(spoken,done))return true;
  done();return false;
}
