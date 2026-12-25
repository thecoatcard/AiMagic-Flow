// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 41108-41309.
// The gateway sends 16 kHz mono PCM. Retain one bounded in-memory copy until the operation finishes.
// @ts-nocheck
import { getTransport } from "../gemini-transport";

var STT_MIME = "audio/pcm;rate=16000";
// Budget after inline cleanup starts. Do not repeat a slow, identical request over HTTP.
var CLEANED_WAIT_MS = 1500;
const MAX_CAPTURE_BYTES = 300 * 32000;
const LONG_CAPTURE_BYTES = 15 * 32000;
const LONG_QUIET_MS = 2200;
const LONG_EMPTY_MS = 3200;
const FINALIZE_TIMEOUT_MS = 6500;
const FRAME_BYTES = 32000;
const BURST_BYTES = 6 * FRAME_BYTES; // leave headroom below the 256 KiB/s relay limit
function retryable(error) {
  const status = Number(error?.status);
  return !(status >= 400 && status < 500 && status !== 408) &&
    !["SESSION_REVOKED", "SESSION_LIMIT", "INVALID_FRAME", "FRAME_TOO_LARGE", "RATE_LIMITED", "QUOTA_EXCEEDED", "TOKEN_EXPIRED", "OUTCOME_UNKNOWN"].includes(error?.code);
}
var SttError = class extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.code = cause?.code;
    this.status = cause?.status;
  }
};
function describe(e2) {
  if (e2 instanceof Error) return e2.message;
  if (typeof e2 === "object" && e2 !== null) {
    const o = e2;
    const parts = [o.code, o.reason, o.message].filter((x2) => x2 !== void 0 && x2 !== "");
    if (parts.length) return parts.map(String).join(" ");
  }
  return e2 === void 0 ? "" : String(e2);
}
function geminiLiveConnect(apiKey, model, vocabulary = []) {
  getTransport().prepare(apiKey);
  return (h2) => getTransport().liveConnect(apiKey, { model, vocabulary }, h2);
}
var SttSession = class {
  constructor(connect, opts = {}) {
    this.connect = connect;
    this.opts = opts;
    this.connecting = this.open();
    this.connecting.catch(() => void 0);
  }
  connect;
  opts;
  session = null;
  connecting;
  pending = [];
  recorded = [];
  replayed = false;
  savedText = "";
  finishing = false;
  epoch = 0;
  drainTimer = null;
  sentInWindow = 0;
  framesInWindow = 0;
  windowStart = 0;
  onDrained = null;
  finals = "";
  interim = "";
  error = null;
  closed = false;
  closeInfo = "";
  bytes = 0;
  released = false;
  cancelConnect = null;
  admissionExpired = false;
  done = null;
  onProgress = null;
  finalAfterEnd = false;
  confirmed = "";
  /** The gateway began cleaning the final transcript, and the result (or its failure) when it arrives. */
  cleanupStarted = false;
  cleaned = null;
  onCleaned = null;
  handlers() {
    return {
      onmessage: (m2) => {
        const c = m2.serverContent;
        if (!c) return;
        if (c.cleanupStarted) this.cleanupStarted = true;
        if (c.cleaned) {
          this.cleaned = c.cleaned;
          this.onCleaned?.();
        }
        if (c.inputTranscription?.text) {
          const t2 = c.inputTranscription.text;
          this.finals = this.finals && t2.startsWith(this.finals) ? t2 : this.finals + t2;
          this.interim = "";
          if (this.done) this.finalAfterEnd = true;
        }
        if (c.interimInputTranscription?.text) {
          this.interim = c.interimInputTranscription.text;
          this.finalAfterEnd = false;
        }
        // A model turn event alone does not guarantee that the input transcript has arrived.
        if (!this.interim && (c.inputTranscription?.finished || !this.longCapture && (this.finalAfterEnd || (this.cleanupStarted && this.finals)) && (c.turnComplete || c.generationComplete))) {
          this.confirmed = this.finals;
          this.done?.("complete");
        }
        else if (c.cleaned && !this.longCapture && !this.interim && this.finals.trim() === c.cleaned.source?.trim()) this.done?.("complete");
        else if (c.inputTranscription?.text || c.interimInputTranscription?.text) this.onProgress?.();
      },
      onerror: (e2) => {
        this.error ??= e2;
        this.onDrained?.();
        this.done?.("error");
      },
      onclose: (e2) => {
        this.closed = true;
        this.closeInfo = describe(e2);
        this.onDrained?.();
        this.done?.("closed");
      }
    };
  }
  /** One retry on connect failure; push-to-talk sessions are too short for anything fancier. */
  async open(maxAttempts = 2) {
    let lastErr;
    const handlers = this.handlers();
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const epoch = ++this.epoch;
      const active = () => this.epoch === epoch && !this.released;
      const controller = new AbortController();
      let ready = false;
      let timer;
      try {
        const session = await new Promise((resolve2, reject) => {
          timer = setTimeout(() => reject(new SttError("connection timed out")), this.opts.connectTimeoutMs ?? 5e3);
          this.cancelConnect = () => reject(new SttError(this.admissionExpired ? "connection timed out" : "transcription cancelled"));
          this.connect({
            onmessage: (m2) => {
              if (active()) handlers.onmessage(m2);
            },
            onerror: (e2) => {
              if (active()) ready ? handlers.onerror(e2) : reject(e2);
            },
            onclose: (e2) => {
              if (active()) ready ? handlers.onclose(e2) : reject(e2);
            }
          }, controller.signal).then((socket) => {
            if (!active()) socket.close();
            else resolve2(socket);
          }, reject).catch(reject);
        });
        if (this.released) {
          session.close();
          return;
        }
        this.session = session;
        ready = true;
        this.windowStart = performance.now();
        this.sentInWindow = this.framesInWindow = 0;
        this.drain();
        return;
      } catch (e2) {
        this.epoch++;
        controller.abort();
        this.closeSession();
        if (this.released) return;
        lastErr = e2;
        if (this.admissionExpired || !retryable(e2)) break;
      } finally {
        clearTimeout(timer);
        this.cancelConnect = null;
      }
    }
    this.pending = [];
    this.error = lastErr;
    throw new SttError(`could not connect: ${describe(lastErr)}`, lastErr);
  }
  closeSession() {
    this.epoch++;
    clearTimeout(this.drainTimer);
    this.drainTimer = null;
    this.onDrained?.();
    const session = this.session;
    this.session = null;
    try {
      session?.close();
    } catch {
      // The socket may have closed on its own.
    }
  }
  cancel() {
    if (this.released) return;
    this.released = true;
    this.pending = [];
    this.recorded = [];
    this.cancelConnect?.();
    this.done?.("cancelled");
    this.closeSession();
  }
  send(chunk) {
    if (this.session?.sendPcm) return this.session.sendPcm(chunk);
    this.session?.sendRealtimeInput({
      audio: { data: chunk.toString("base64"), mimeType: STT_MIME }
    });
  }
  // Batch audio queued during startup and pace replay, without delaying a normal live packet.
  drain() {
    if (this.drainTimer || !this.session || this.closed || this.error || this.released) return;
    try {
      while (this.pending.length) {
        const now = performance.now();
        if (now - this.windowStart >= 1000) { this.windowStart = now; this.sentInWindow = this.framesInWindow = 0; }
        const available = Math.min(FRAME_BYTES, BURST_BYTES - this.sentInWindow);
        // A stalled renderer can also deliver many small IPC events after ready.
        if (!available || this.framesInWindow >= 40) {
          this.drainTimer = setTimeout(() => {
            this.drainTimer = null;
            this.drain();
          }, Math.max(1, 1005 - (now - this.windowStart)));
          return;
        }
        let bytes = 0;
        const chunks = [];
        while (bytes < available && this.pending.length) {
          const first = this.pending[0];
          const n = Math.min(first.length, available - bytes);
          chunks.push(n === first.length ? this.pending.shift() : first.subarray(0, n));
          if (n < first.length) this.pending[0] = first.subarray(n);
          bytes += n;
        }
        this.send(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bytes));
        this.sentInWindow += bytes;
        this.framesInWindow++;
      }
    } catch (e2) {
      this.error = e2;
      this.closeSession();
    }
    this.onDrained?.();
  }
  pushAudio(chunk) {
    if (this.released || this.finishing || !chunk.length) return;
    if (this.bytes + chunk.length > MAX_CAPTURE_BYTES) {
      this.error = Object.assign(new Error("Recording limit reached"), { code: "SESSION_LIMIT" });
      this.onDrained?.();
      return;
    }
    this.bytes += chunk.length;
    this.recorded.push(chunk);
    if (this.closed || this.error) {
      if (this.session && !this.replayed && retryable(this.error)) this.reconnect();
      return;
    }
    this.pending.push(chunk);
    this.drain();
  }
  reconnect() {
    this.replayed = true;
    this.savedText = this.text;
    this.closeSession();
    this.finals = this.interim = this.closeInfo = this.confirmed = "";
    this.error = this.cleaned = null;
    this.finalAfterEnd = this.cleanupStarted = this.closed = false;
    this.pending = this.recorded.slice();
    this.connecting = this.open(1);
    this.connecting.catch(() => void 0);
  }
  get longCapture() { return this.bytes >= LONG_CAPTURE_BYTES; }
  /** Best text so far (finals + interim). */
  get text() {
    const f3 = this.finals;
    const i2 = this.interim;
    if (f3 && i2 && (i2.startsWith(f3) || f3.trimEnd().endsWith(i2.trim()))) return (i2.startsWith(f3) ? i2 : f3).trim();
    return (f3 + i2).trim();
  }
  async finish(options = {}) {
    this.finishing = true;
    try {
      while (true) {
        // Long connections can overlap speech. Bound the remaining wait once the user lets go.
        const timer = setTimeout(() => {
          if (!this.cancelConnect) return;
          this.admissionExpired = true;
          this.cancelConnect();
        }, this.opts.afterReleaseConnectMs ?? 4000);
        try { await this.connecting; } finally { clearTimeout(timer); }
        if (this.released) throw new SttError("transcription cancelled");
        if (this.pending.length && !this.closed && !this.error) {
          await new Promise(resolve => { this.onDrained = resolve; this.drain(); });
          this.onDrained = null;
        }
        if (this.released) throw new SttError("transcription cancelled");
        const beforeEnd = this.closed || this.error;
        let result;
        if (!beforeEnd) {
          try { result = await this.finalize(options); }
          catch (error) { this.error ??= error; }
        }
        if (this.released) throw new SttError("transcription cancelled");
        const complete = this.text && (this.confirmed.trim() === this.text || (this.cleanupStarted && !this.interim));
        if (result && ((!this.closed && !this.error) || complete)) {
          if (!result.text && this.savedText) throw new SttError("Speech connection interrupted");
          if ((!result.text || result.timedOut) && this.recorded.length) options.onRecovery?.(this.recorded);
          const session = this.session;
          if (session?.finishInput) {
            this.session = null;
            this.epoch++;
            const released = session.finishInput();
            this.opts.onRelease?.(released);
            if (options.cleanup && !result.cleaned?.text && !result.cleanupTimedOut) await released;
            if (this.released) throw new SttError("transcription cancelled");
          }
          return result;
        }
        if (this.replayed || !this.recorded.length || this.cleanupStarted || !retryable(this.error)) {
          throw new SttError("Speech connection interrupted", this.error);
        }
        this.reconnect();
      }
    } catch (error) {
      if (!this.released && error instanceof Error) {
        error.partialText = this.text.length >= this.savedText.length ? this.text : this.savedText;
        if (this.recorded.length && retryable(error)) options.onRecovery?.(this.recorded);
      }
      throw error;
    } finally {
      this.cancel();
    }
  }
  async finalize(options) {
    const cleanup = options.cleanup;
    // A brief pause or completed cleanup is not strong evidence that a long recording is fully transcribed.
    const long = this.longCapture;
    const quietMs = this.opts.quietMs ?? (long ? LONG_QUIET_MS : 550);
    const emptyMs = this.opts.emptyMs ?? (long ? LONG_EMPTY_MS : 1500);
    const finalizeTimeoutMs = this.opts.finalizeTimeoutMs ?? FINALIZE_TIMEOUT_MS;
    let quietTimer;
    let deadline;
    try {
      const start = performance.now();
      let outcome;
      if (!this.closed && !this.error) {
        outcome = await new Promise((resolve2) => {
          this.done = resolve2;
          this.onProgress = () => {
            clearTimeout(quietTimer);
            const hasText = this.finals.trim() || this.interim.trim();
            // A pause in provisional text is not a final transcript, even for a short clip.
            if (!this.interim) quietTimer = setTimeout(() => resolve2("quiet"), hasText ? quietMs : emptyMs);
          };
          this.onProgress();
          deadline = setTimeout(() => resolve2("timeout"), finalizeTimeoutMs);
          this.session.sendRealtimeInput({ audioStreamEnd: true, ...(cleanup && this.session.supportsCleanup ? { cleanup } : {}) });
        });
      }
      if (this.released) throw new SttError("transcription cancelled");
      clearTimeout(quietTimer);
      clearTimeout(deadline);
      this.onProgress = null;
      const waitStart = performance.now();
      const cleanupSource = this.finals.trim();
      let cleanupTimedOut = false;
      // The gateway cleans the transcript while we wait here, instead of the caller sending it back in a second request.
      if (cleanup && this.cleanupStarted && !this.cleaned && !this.closed && !this.error) {
        await new Promise((resolve2) => {
          const timer = setTimeout(() => { cleanupTimedOut = true; resolve2(); }, this.opts.cleanedWaitMs ?? CLEANED_WAIT_MS);
          const release = () => {
            clearTimeout(timer);
            resolve2();
          };
          this.onCleaned = release;
          // Only a closed, failed or cancelled session ends the wait early. More transcript events do not.
          this.done = (reason) => {
            if (reason === "closed" || reason === "error" || reason === "cancelled") release();
          };
        });
        this.onCleaned = null;
      }
      // Later input can invalidate inline cleanup. Its cancellation frame is not a final transcript.
      const changed = this.cleaned && this.cleaned.source?.trim() !== this.finals.trim();
      if ((this.interim || (changed && this.confirmed !== this.finals)) && this.cleanupStarted && !this.closed && !this.error && !this.released) {
        outcome = await new Promise(resolve => {
          this.done = resolve;
          this.onProgress = () => {
            clearTimeout(quietTimer);
            if (!this.interim) quietTimer = setTimeout(() => resolve("quiet"), quietMs);
          };
          this.onProgress();
          deadline = setTimeout(() => resolve("timeout"), finalizeTimeoutMs);
        });
      }
      const cleanedMs = this.cleaned ? Math.round(performance.now() - waitStart) : void 0;
      if (this.released) throw new SttError("transcription cancelled");
      const text = this.text;
      if (this.cleaned && this.cleaned.source?.trim() !== text) this.cleaned = null;
      return { text, finalizeMs: Math.round(performance.now() - start), timedOut: outcome === "timeout" || !!this.interim,
        audioSeconds: this.bytes / 32e3, cleaned: this.cleaned, cleanedMs, cleanupTimedOut: cleanupTimedOut && cleanupSource === text };
    } finally {
      clearTimeout(quietTimer);
      clearTimeout(deadline);
      this.onProgress = null;
      this.done = null;
    }
  }
};

export { CLEANED_WAIT_MS, STT_MIME, SttError, describe, geminiLiveConnect, SttSession };
