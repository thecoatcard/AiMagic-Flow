// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 41108-41309.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// Seam edit: geminiLiveConnect now goes through GeminiTransport. Nothing else changed.
// @ts-nocheck
import { getTransport } from "../gemini-transport";

var STT_MIME = "audio/pcm;rate=16000";
// How long to wait for the gateway's cleaned text once it has said it started. Past this the caller cleans it itself.
var CLEANED_WAIT_MS = 3e3;
var SttError = class extends Error {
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
  finals = "";
  interim = "";
  error = null;
  closed = false;
  closeInfo = "";
  bytes = 0;
  released = false;
  cancelConnect = null;
  done = null;
  onProgress = null;
  finalAfterEnd = false;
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
        if (c.inputTranscription?.finished || this.finalAfterEnd && (c.turnComplete || c.generationComplete)) this.done?.("complete");
        else if (c.inputTranscription?.text || c.interimInputTranscription?.text) this.onProgress?.();
      },
      onerror: (e2) => {
        this.error = e2;
        this.done?.("error");
      },
      onclose: (e2) => {
        this.closed = true;
        this.closeInfo = describe(e2);
        this.done?.("closed");
      }
    };
  }
  /** One retry on connect failure; push-to-talk sessions are too short for anything fancier. */
  async open() {
    let lastErr;
    const handlers = this.handlers();
    for (let attempt = 0; attempt < 2; attempt++) {
      let active = true;
      let ready = false;
      let timer;
      try {
        const session = await new Promise((resolve2, reject) => {
          timer = setTimeout(() => reject(new SttError("connection timed out")), this.opts.connectTimeoutMs ?? 5e3);
          this.cancelConnect = () => reject(new SttError("transcription cancelled"));
          this.connect({
            onmessage: (m2) => {
              if (active && !this.released) handlers.onmessage(m2);
            },
            onerror: (e2) => {
              if (active && !this.released) ready ? handlers.onerror(e2) : reject(e2);
            },
            onclose: (e2) => {
              if (active && !this.released) ready ? handlers.onclose(e2) : reject(e2);
            }
          }).then((socket) => {
            if (!active || this.released) socket.close();
            else resolve2(socket);
          }, reject).catch(reject);
        });
        if (this.released) {
          session.close();
          return;
        }
        this.session = session;
        ready = true;
        for (const chunk of this.pending) this.send(chunk);
        this.pending = [];
        return;
      } catch (e2) {
        active = false;
        this.closeSession();
        if (this.released) return;
        lastErr = e2;
      } finally {
        clearTimeout(timer);
        this.cancelConnect = null;
      }
    }
    this.pending = [];
    this.error = lastErr;
    throw new SttError(`could not connect: ${describe(lastErr)}`);
  }
  closeSession() {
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
    this.cancelConnect?.();
    this.done?.("cancelled");
    this.closeSession();
  }
  send(chunk) {
    this.session?.sendRealtimeInput({
      audio: { data: chunk.toString("base64"), mimeType: STT_MIME }
    });
  }
  pushAudio(chunk) {
    if (this.released || this.closed || this.error) return;
    this.bytes += chunk.length;
    try {
      if (this.session) this.send(chunk);
      else this.pending.push(chunk);
    } catch (e2) {
      this.error = e2;
      this.closeSession();
    }
  }
  /** Best text so far (finals + interim). */
  get text() {
    const f3 = this.finals;
    const i2 = this.interim;
    if (f3 && i2 && (i2.startsWith(f3) || f3.trimEnd().endsWith(i2.trim()))) return (i2.startsWith(f3) ? i2 : f3).trim();
    return (f3 + i2).trim();
  }
  async finish(options = {}) {
    const cleanup = options.cleanup;
    let quietTimer;
    let deadline;
    try {
      await this.connecting;
      if (this.released) throw new SttError("transcription cancelled");
      const start = performance.now();
      let outcome;
      if (!this.closed && !this.error) {
        outcome = await new Promise((resolve2) => {
          this.done = resolve2;
          this.onProgress = () => {
            clearTimeout(quietTimer);
            const hasText = this.finals.trim() || this.interim.trim();
            quietTimer = setTimeout(() => resolve2("quiet"), hasText ? this.opts.quietMs ?? 550 : this.opts.emptyMs ?? 1500);
          };
          this.onProgress();
          deadline = setTimeout(() => resolve2("timeout"), this.opts.finalizeTimeoutMs ?? 1800);
          this.session.sendRealtimeInput({ audioStreamEnd: true, ...(cleanup && this.session.supportsCleanup ? { cleanup } : {}) });
        });
      }
      if (this.released) throw new SttError("transcription cancelled");
      const waitStart = performance.now();
      // The gateway cleans the transcript while we wait here, instead of the caller sending it back in a second request.
      if (cleanup && this.cleanupStarted && !this.cleaned && !this.closed && !this.error) {
        await new Promise((resolve2) => {
          const timer = setTimeout(resolve2, this.opts.cleanedWaitMs ?? CLEANED_WAIT_MS);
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
      const cleanedMs = this.cleaned ? Math.round(performance.now() - waitStart) : void 0;
      const text = this.text;
      if (!text && this.error) throw new SttError(`transcription failed: ${describe(this.error)}`);
      if (!text && this.closed && this.closeInfo.trim()) throw new SttError(`connection closed: ${this.closeInfo}`);
      return { text, finalizeMs: Math.round(performance.now() - start), timedOut: outcome === "timeout", audioSeconds: this.bytes / 32e3, cleaned: this.cleaned, cleanedMs };
    } finally {
      clearTimeout(quietTimer);
      clearTimeout(deadline);
      this.onProgress = null;
      this.done = null;
      this.cancel();
    }
  }
};

export { CLEANED_WAIT_MS, STT_MIME, SttError, describe, geminiLiveConnect, SttSession };
