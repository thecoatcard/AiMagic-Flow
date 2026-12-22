// Rewritten for AiMagic Flow: backend neural voice only; local processes play returned audio, never synthesize it.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Longest text read aloud in one go. Longer text is cut, so a stray paste cannot talk for minutes. */
const MAX_SPOKEN_CHARS = 200000;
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
type SpeechEnd = (error?: 'unavailable') => void;
let currentEnd: SpeechEnd | undefined;

/** Registers the only permitted synthesizer: backend neural TTS. */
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
        const child = process.platform === 'darwin'
          ? spawn('afplay', [file], { stdio: 'ignore' })
          : spawn('powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference="Stop"; $player=New-Object System.Media.SoundPlayer $env:FLOW_WAV; $player.Load(); $player.PlaySync()'],
            { env: { ...process.env, FLOW_WAV: file }, windowsHide: true, stdio: 'ignore' });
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
async function speakNatural(text: string, onEnd?: SpeechEnd): Promise<void> {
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
    ctl.abort(); // Cancel prefetched clips; never switch to a different voice.
    if (pending === ctl) pending = null;
    onEnd?.('unavailable');
    return;
  }
  if (pending === ctl) pending = null;
  onEnd?.();
}

/** Backend audio only. Returns false if no supported audio playback path is available. */
export function speak(text: string, onEnd?: SpeechEnd, owner='shared'): boolean {
  const trimmed = text.trim();
  const notice = ' The rest of the response is on screen.';
  let end = MAX_SPOKEN_CHARS - notice.length;
  if (/[\uD800-\uDBFF]/.test(trimmed[end-1]) && /[\uDC00-\uDFFF]/.test(trimmed[end])) end--;
  const spoken = trimmed.length > MAX_SPOKEN_CHARS ? trimmed.slice(0,end).trimEnd() + notice : trimmed;
  if (!spoken || !synthesize || !['win32','darwin'].includes(process.platform)) return false;
  stopSpeaking();
  const id=session;
  currentOwner=owner;currentEnd=onEnd;
  const done: SpeechEnd = (error)=>{
    if(id!==session||currentOwner!==owner)return;
    currentOwner=null;currentEnd=undefined;
    try{onEnd?.(error);}catch{}
  };
  void speakNatural(spoken, done);
  return true;
}
