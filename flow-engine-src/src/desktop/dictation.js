// Rewritten for AiMagic Flow: adapted from recovered dictation.js with synchronized mic start, OS mute detection, silence warning, and explicit failure states.
// @ts-nocheck
import { SpeechMeter } from "./speech-gate";
import { detectAsk } from "../core/ask";
import { isSpeakRequest } from "../core/command";
import { inlineCleanup } from "../core/pipeline";

var MAX_ASK_SELECTION = 4e3;
var SELECTION_PROBE_MS = 200;
// Extra recording time after the key is released, so the last word is not cut off.
var TAIL_WAIT_MS = 120;
// Cleanup must never block the text. After this long, or on any error, the raw transcript is inserted.
var CLEANUP_TIMEOUT_MS = 6e3;
// If the mic stays silent this long while actively listening, warn the user in the overlay.
var SILENCE_WARN_MS = 2500;
async function processWithFallback(process, transcript, timeoutMs = CLEANUP_TIMEOUT_MS, onFallback) {
  let timer;
  const controller = new AbortController();
  const raw = { kind: "insert", text: String(transcript ?? "").trim() };
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(raw), timeoutMs);
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => process(controller.signal)), deadline]);
    if (result && result !== raw && (result.kind === "command" || typeof result.text === "string")) return result;
    onFallback?.();
    return raw;
  } catch {
    onFallback?.();
    return raw;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
var TERMINALS = /* @__PURE__ */ new Set([
  "windowsterminal",
  "cmd",
  "powershell",
  "pwsh",
  "conhost",
  "openconsole",
  "wezterm-gui",
  "alacritty",
  "mintty",
  "wsl",
  "bash",
  "putty",
  "kitty",
  "hyper",
  "tabby"
]);
var COMMAND_KEYS = {
  "select-all": { key: "select-all", label: "Selected all" },
  undo: { key: "undo", label: "Undone" },
  "press-enter": { key: "enter", label: "Enter" },
  "press-tab": { key: "tab", label: "Tab" },
  "press-escape": { key: "escape", label: "Escape" }
};
var Dictation = class {
  constructor(d) {
    this.d = d;
  }
  d;
  state = "idle";
  /** Last text produced, kept even if insertion failed ("Copy last dictation"). */
  lastText = "";
  canCopy = false;
  recovery = null;
  recoveryTimer = null;
  timing = null;
  captureTimer = null;
  discardRetry() {
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    this.recovery = null;
  }
  rememberAudio(chunks) {
    this.discardRetry();
    this.recovery = chunks;
    this.recoveryTimer = setTimeout(() => {
      this.discardRetry();
      if (this.state === "idle") this.d.overlay({ state: "error", message: "Recording expired" });
    }, this.d.recoveryMs ?? 120000);
    this.recoveryTimer.unref?.();
  }
  // Recover only the transcript. A delayed retry must never repeat a command or type in a new window.
  async retryLast() {
    if (!this.recovery || this.state !== "idle" || this.d.canStart?.() === false)
      return { ok: false, error: "No recording available or microphone busy." };
    this.state = "transcribing";
    const chunks = this.recovery;
    this.d.overlay({ state: "processing", message: "Retrying transcription…" });
    let stt = null;
    try {
      stt = this.stt = this.d.newStt();
      for (const chunk of chunks) stt.pushAudio(chunk);
      const result = await stt.finish();
      if (this.stt !== stt) return { ok: false, error: "Session changed." };
      if (!result.text?.trim() || this.meter.rejects(result.text)) throw new Error("No speech recognized");
      if (!result.timedOut) this.discardRetry();
      this.lastText = result.text.trim();
      this.canCopy = true;
      this.lastInserted = false;
      this.finish(result.timedOut ? { state: "error", message: "Interrupted. Copy partial text" }
        : { state: "done", message: "Transcript ready to copy" });
      return { ok: true };
    } catch (error) {
      if (this.stt !== stt) return { ok: false, error: "Session changed." };
      const message = this.d.describeError?.(error) ?? "Transcription unavailable";
      this.finish({ state: "error", message });
      return { ok: false, error: message };
    } finally { stt?.cancel(); }
  }
  reset() {
    this.clearSilenceWatch();
    this.discardRetry();
    clearTimeout(this.captureTimer);
    this.askCapture?.revoke?.();this.askCapture=null;
    this.stt?.cancel();
    this.stt = this.starting = null;
    this.lastText = "";
    this.canCopy = this.lastInserted = this.cued = false;
    this.state = "idle";
    this.timing = null;
    this.micError = null;
    this.d.media?.end();
  }
  interruptMic(error) {
    if (!this.stt || this.state !== "recording") return;
    this.micError = error;
    void this.keyUp();
  }
  lastInserted = false;
  stt = null;
  starting = null;
  meter = new SpeechMeter();
  cued = false;
  silenceTimer = null;
  silenceWarned = false;
  // the start tone played, so the stop tone should too
  kind = "dictate";
  windowId = void 0;
  app = Promise.resolve(void 0);
  title = Promise.resolve(void 0);
  /** Ask: the selected text found when the key went down (empty when there is none), and whether it was taken. */
  probe = null;
  handled = false;
  clearSilenceWatch() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    this.silenceWarned = false;
  }
  armSilenceWatch(meter) {
    this.clearSilenceWatch();
    const waitMs = this.d.silenceWarnMs ?? SILENCE_WARN_MS;
    if (!(waitMs > 0)) return;
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      if (this.state !== "recording" || this.meter !== meter || meter.voiced > 0) return;
      this.silenceWarned = true;
      const muted = this.d.isMicMuted?.() === true;
      this.d.overlay({ state: "listening", message: muted ? "Mic is muted" : "No mic audio" });
    }, waitMs);
  }
  /** An explicit Ask chord can follow a modifier down that already started dictation.
   * Transfer the capture before either release is handled; Ask must never paste it. */
  takeOverAsk() {
    if (this.state !== "recording" || this.kind !== "dictate") return false;
    this.kind = "ask";
    if (this.timing) this.timing.kind = "ask";
    this.probe = null;
    this.canCopy = false;
    this.askCapture=this.d.onAskStart?.()??null;
    this.d.overlay({ state: "listening", message: "Ask: listening" });
    return true;
  }
  /** Hotkey pressed. Ignored unless idle, which also swallows key auto-repeat and double-presses. */
  async keyDown(kind = "dictate") {
    if (kind === "ask" && this.takeOverAsk()) return;
    if (this.state !== "idle" || this.d.canStart?.() === false) return;
    const started = this.d.now();
    const timing = this.timing = { kind, firstPcmMs: null, readyMs: null };
    this.canCopy = false;
    if (kind !== "ask" && this.d.isMicMuted?.() === true) {
      this.d.log("error", { stage: "mic", type: "MicMuted", detail: "Windows default microphone is muted" });
      return this.finish({ state: "error", message: "Microphone is muted" });
    }
    this.discardRetry();
    this.kind = kind;
    this.askCapture=kind === "ask"?this.d.onAskStart?.()??null:null;
    this.windowId = this.d.foregroundWindowId?.();
    this.state = "recording";
    this.handled = false;
    this.probe = null;
    this.clearSilenceWatch();
    if (kind !== "ask") this.d.overlay({ state: "processing", message: "Starting mic\u2026" });
    let stt;
    try { stt = this.stt = this.d.newStt(); }
    catch (error) { return this.fail("transcribing", "Speech unavailable", error); }
    stt.connecting?.then(() => {
      if (stt === this.stt) timing.readyMs = this.d.now() - started;
    }, () => {});
    const meter = this.meter = new SpeechMeter();
    // Stop before the gateway's five-minute cutoff, including after a missing key-up.
    this.captureTimer = setTimeout(() => {
      if (this.stt === stt && this.state === "recording") void this.keyUp();
    }, this.d.maxCaptureMs ?? 290000);
    this.captureTimer.unref?.();
    this.app = Promise.resolve().then(() => this.d.activeApp?.()).catch(() => void 0);
    this.title = Promise.resolve().then(() => this.d.activeTitle?.()).catch(() => void 0);
    const onChunk = (c) => {
      if (this.stt !== stt) return;
      timing.firstPcmMs ??= this.d.now() - started;
      meter.push(c);
      if (this.silenceWarned && meter.voiced > 0 && this.state === "recording" && this.meter === meter) {
        this.silenceWarned = false;
        this.d.overlay({ state: "listening" });
      }
      stt.pushAudio(c);
    };
    let starting;
    try { starting = this.starting = Promise.resolve(this.d.mic.start(onChunk)); }
    catch (error) { return this.fail("mic", "Microphone unavailable", error); }
    if (kind === "ask") {
      void starting.catch(() => void 0);
      const probe = this.probe = this.lookForSelection().then((text) => text?.trim() ?? "");
      const selection = await probe;
      if (stt !== this.stt) return;
      if (selection && this.state === "recording" && !this.handled) return this.askAbout(selection);
      if (this.state === "recording" && this.d.isMicMuted?.() === true) {
        return await this.fail("mic", "Microphone is muted", new Error("Microphone is muted"));
      }
      if (this.state === "recording") this.d.overlay({ state: "processing", message: "Starting mic\u2026" });
    }
    try {
      await starting;
      if (stt === this.stt && this.state === "recording") {
        this.cued = true;
        this.d.overlay({ state: "listening" });
        this.armSilenceWatch(meter);
        this.d.cue?.("start");
        this.d.media?.begin();
      }
    } catch (e2) {
      if (stt === this.stt && this.state === "recording") await this.fail("mic", "Microphone unavailable", e2);
    }
  }
  /** Hotkey released: run the rest of the pipeline. */
  async keyUp() {
    if (this.state !== "recording") return;
    const stt = this.stt;
    if (this.kind === "ask" && this.probe) {
      const selection = await this.probe;
      if (this.stt !== stt || this.handled || this.state !== "recording") return;
      if (selection) return this.askAbout(selection);
    }
    this.clearSilenceWatch();
    this.state = "transcribing";
    this.d.overlay(this.kind === "ask" ? { state: "processing", message: "Thinking\u2026" } : { state: "processing" });
    const t0 = this.d.now();
    const timing = this.timing;
    timing.releasedAt = t0;
    try {
      await this.starting;
      if (this.stt !== stt) return;
      // The shortcut has been released. Check selection during the final audio tail.
      const changedTarget = this.kind === "dictate" && !this.isSameWindow();
      const check = this.kind === "dictate" && this.d.editSelection?.() !== false && !this.micError && !changedTarget
        ? this.lookForSelection() : "";
      const tail = this.d.tailMs ?? TAIL_WAIT_MS;
      if (tail > 0) await new Promise((r3) => setTimeout(r3, tail));
      if (this.stt !== stt) return;
      // A lost device can still leave usable buffered audio. Never auto-insert an interrupted take.
      try { await this.d.mic.stop(); }
      catch (error) {
        if (!this.meter.voiced) throw error;
        this.micError = error;
      }
      if (this.stt !== stt) return;
      this.d.media?.end();
      if (this.cued) this.d.cue?.("stop");
      this.cued = false;
      let selection;
      let probeFailed = false;
      if (this.kind === "dictate") {
        const text = await check;
        if (this.stt !== stt) return;
        if (text == null) probeFailed = true;
        else if (text.trim()) {
          selection = text;
          this.d.overlay({ state: "processing", message: "Editing\u2026" });
        } else if (this.isSameWindow()) {
          this.d.inserter.prepare?.();
        }
      }
      // The cleanup instruction goes with the end of the audio, so the gateway cleans the transcript as it finishes.
      let system = null;
      if (this.kind === "dictate" && !selection && !changedTarget && !probeFailed && !this.micError) {
        try {
          const available = !stt.interim && stt.finals?.trim();
          if (!available || !detectAsk(available))
            system = await this.d.cleanupSystem?.(await this.app, await this.title, available) ?? null;
        } catch {
          system = null;
        }
      }
      if (this.stt !== stt) return;
      const muted = this.d.isMicMuted?.() === true;
      if (this.meter.chunks === 0 || this.meter.voiced === 0) {
        stt.cancel();
        return this.finish({ state: "error", message: muted ? "Microphone is muted" : this.meter.chunks ? "No speech heard" : "No audio from mic" });
      }
      const r2 = await stt.finish({
        ...(system ? { cleanup: { system } } : {}),
        ...(this.kind === "dictate" && { onRecovery: chunks => {
          if (this.stt === stt) this.rememberAudio(chunks);
        } }),
      });
      if (this.stt !== stt) return;
      timing.replayed = Boolean(stt.replayed);
      timing.finalizeMs = r2.finalizeMs;
      try { this.d.recordUsage?.({ audioSeconds: r2.audioSeconds, dictations: 1 },stt.ownerLease); } catch { this.d.log("usage-write-error", {}); }
      this.d.log("stt", { ms: this.d.now() - t0, finalizeMs: r2.finalizeMs, audioSeconds: r2.audioSeconds, timedOut: r2.timedOut, ...r2.cleanedMs !== void 0 && { cleanedMs: r2.cleanedMs } });
      if (this.meter.rejects(r2.text)) {
        this.d.log("gate", { peak: Math.round(this.meter.peak * 1e3), voiced: this.meter.voiced, chunks: this.meter.chunks, muted });
        const msg = muted ? "Microphone is muted" : this.meter.voiced === 0 ? "No speech heard" : "No speech recognized";
        return this.finish({ state: "error", message: msg });
      }
      if (!r2.text.trim()) {
        return this.finish({ state: "error", message: muted ? "Microphone is muted" : "No speech recognized" });
      }
      if (this.micError || r2.timedOut || changedTarget || probeFailed || (this.kind === "dictate" && !this.isSameWindow())) {
        this.lastText = r2.text.trim();
        this.canCopy = true;
        this.lastInserted = false;
        if (this.kind === "ask") {
          this.canCopy = false;
          this.lastText = "";
          return this.finish({ state: "error", message: "Ask interrupted. Try again" });
        }
        return this.finish({ state: "error", message: this.micError || r2.timedOut ? "Recording interrupted. Copy partial text"
          : probeFailed ? "Selection unavailable. Copy last dictation" : "Window changed. Copy last dictation" });
      }
      if (selection) return await this.runCommand(selection, r2.text, t0);
      if (this.kind === "ask") return await this.runAsk(r2.text,"finalized_stt");
      const spoken = detectAsk(r2.text);
      if (spoken) return await this.runAsk(spoken,"implicit_stt");
      this.state = "cleaning";
      const t1 = this.d.now();
      const appId = await this.app;
      const title = await this.title;
      if (this.stt !== stt) return;
      const result = await processWithFallback(signal => this.d.process(r2.text, appId, title, inlineCleanup(r2, system), signal),
        r2.text, this.d.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS, () => { timing.fallback = true; });
      if (result.fallback) timing.fallback = true;
      if (this.stt !== stt) return;
      this.d.log("cleanup", { ms: this.d.now() - t1 });
      if (result.kind === "command") {
        timing.action = "command";
        if (result.command === "delete-last") {
          const removed = this.lastInserted && this.isSameWindow() && await this.d.inserter.undoLast(this.windowId) !== false;
          if (this.stt !== stt) return;
          if (!removed)
            return this.finish({ state: "error", message: "Nothing recent to undo" });
          this.lastInserted = false;
          return this.finish({ state: "done", message: "Removed" });
        }
        if (result.command === "read-back") {
          const text = this.lastText || this.d.lastSaved?.() || "";
          if (!text) return this.finish({ state: "error", message: "Nothing to read back" });
          if (this.d.speak?.(text) === false)
            return this.finish({ state: "error", message: "No voice available to read it" });
          return this.finish({ state: "done", message: "Reading it back" });
        }
        const action = COMMAND_KEYS[result.command];
        this.state = "inserting";
        if (!this.isSameWindow()) return this.finish({ state: "error", message: "Active window changed" });
        await this.d.inserter.press(action.key, this.windowId);
        if (this.stt !== stt) return;
        return this.finish({ state: "done", message: action.label });
      }
      if (!result.text && !result.pressEnter) return this.finish({ state: "hidden" });
      this.state = "inserting";
      const t2 = this.d.now();
      if (result.text) {
        timing.action = "paste";
        this.lastText = result.text;
        this.canCopy = true;
        this.lastInserted = false;
        if (!this.isSameWindow()) return this.finish({ state: "error", message: "Window changed. Copy last dictation" });
        await this.d.inserter.insert(result.text, result.html, this.windowId);
        if (this.stt !== stt) return;
        this.lastInserted = true;
        this.canCopy = false;
        try { this.d.recordHistory?.({ text: result.text, app: appId },stt.ownerLease); } catch { this.d.log("history-write-error", {}); }
      }
      if (result.pressEnter && this.isSameWindow()) await this.d.inserter.press("enter", this.windowId);
      if (this.stt !== stt) return;
      this.d.log("insert", { ms: this.d.now() - t2, total: this.d.now() - t0 });
      this.finish(timing.fallback ? { state: "done", message: "Inserted without full cleanup" } : { state: "done" });
    } catch (e2) {
      if (this.stt === stt) await this.fail(this.state, "Dictation failed", e2);
    }
  }
  isSameWindow() {
    return !this.d.foregroundWindowId || (this.windowId != null && this.d.foregroundWindowId() === this.windowId);
  }
  /** The text selected in the focused app, or '' (also in terminals, where Ctrl+C would interrupt the program). */
  async lookForSelection() {
    const stt = this.stt;
    const app3 = (await this.app)?.toLowerCase();
    if (this.stt !== stt || !this.isSameWindow()) return null;
    if (app3 && TERMINALS.has(app3)) return "";
    try {
      return await this.d.inserter.copySelection?.(SELECTION_PROBE_MS, this.windowId) ?? "";
    } catch {
      return null;
    }
  }
  /**
   * The Ask key went down with text selected: that text is the question. The recording the press started is dropped,
   * and the answer is shown like any other, without ever listening.
   */
  async askAbout(selection) {
    if (this.handled || this.state !== "recording") return;
    const stt = this.stt;
    this.handled = true;
    this.clearSilenceWatch();
    this.state = "transcribing";
    this.d.overlay({ state: "processing", message: "Thinking\u2026" });
    this.stt?.cancel();
    try {
      await this.starting?.catch(() => void 0);
      if (this.stt !== stt) return;
      await this.d.mic.stop();
      if (this.stt !== stt) return;
      this.d.media?.end();
      if (this.cued) this.d.cue?.("stop");
      this.cued = false;
      await this.runAsk(selection.slice(0, MAX_ASK_SELECTION),"clipboard_selection");
    } catch (e2) {
      if (this.stt === stt) await this.fail(this.state, "Ask failed", e2);
    }
  }
  /** Rewrites the user's selection by the spoken instruction and pastes the result over it. */
  async runCommand(selection, instruction, t0) {
    // A selected or revoked draft capture must never slip into an editor/speech
    // adapter via a delayed selection probe. Claim before any await/effect.
    if(this.askCapture&&this.d.claimAskDraft&&this.d.claimAskDraft(this.askCapture,instruction,this.stt?.ownerLease,"selection_command")!=="ordinary")
      return this.finish({state:"error",message:"Draft capture changed. Nothing was sent."});
    this.timing.action = "edit";
    const stt = this.stt;
    const appId = await this.app;
    if (this.stt !== stt) return;
    if (isSpeakRequest(instruction)) {
      if (this.d.speak?.(selection) === false)
        return this.finish({ state: "error", message: "No voice available to read it" });
      return this.finish({ state: "done", message: "Reading it aloud" });
    }
    this.state = "cleaning";
    const t1 = this.d.now();
    let rejection;
    const edited = await this.d.command?.(selection, instruction, appId, reason => { rejection = reason; });
    if (this.stt !== stt) return;
    this.d.log("command", { ms: this.d.now() - t1 });
    if (edited == null) return this.finish({ state: "error", message: rejection === "too-long"
      ? "Select less text and try again" : "Could not edit that text" });
    if (edited === selection) return this.finish({ state: "done", message: "No change" });
    if (edited) { this.lastText = edited; this.canCopy = true; }
    const unchanged = this.isSameWindow() && await this.lookForSelection() === selection && this.isSameWindow();
    if (this.stt !== stt) return;
    if (!unchanged)
      return this.finish({ state: "error", message: "Selection changed before the edit could be applied" });
    if (edited === "") {
      this.state = "inserting";
      await this.d.inserter.press("delete", this.windowId);
      if (this.stt !== stt) return;
      this.lastInserted = false;
      return this.finish({ state: "done", message: "Deleted" });
    }
    this.state = "inserting";
    this.lastText = edited;
    await this.d.inserter.insert(edited, void 0, this.windowId);
    if (this.stt !== stt) return;
    this.lastInserted = true;
    this.canCopy = false;
    this.d.log("insert", { total: this.d.now() - t0 });
    this.finish({ state: "done", message: "Edited" });
  }
  /** Answers the spoken question in the popup. Nothing is typed into the user's app. */
  async runAsk(question,origin="unverified") {
    this.timing.action = "ask";
    const stt = this.stt;
    this.state = "cleaning";
    const t1 = this.d.now();
    // The exact current finalized STT input may be explicitly claimed for a
    // draft before any Ask, memory or connected adapter is invoked.
    if(this.askCapture&&this.d.claimAskDraft){
      const disposition=this.d.claimAskDraft(this.askCapture,question,stt?.ownerLease,origin);
      if(disposition==='draft')return this.finish({state:'hidden',draftReady:true});
      if(disposition!=='ordinary')return this.finish({state:'error',message:'Draft capture changed. Nothing was sent.'});
    }
    const answer = await this.d.ask?.(question);
    if (this.stt !== stt) return;
    this.d.log("ask", { ms: this.d.now() - t1 });
    if (answer == null) return this.finish({ state: "error", message: "Could not answer that" });
    this.d.showAnswer?.(question, answer, this.askCapture);
    this.finish({ state: "hidden" });
  }
  finish(o) {
    if(!o.draftReady)this.askCapture?.revoke?.();this.askCapture=null;
    if (this.timing) {
      const { releasedAt, ...metrics } = this.timing;
      if (releasedAt != null) metrics.releaseMs = this.d.now() - releasedAt;
      this.d.log("voice-turn", { ...metrics, outcome: o.state, copy: this.canCopy, retry: Boolean(this.recovery) });
      this.timing = null;
    }
    clearTimeout(this.captureTimer);
    this.micError = null;
    this.clearSilenceWatch();
    this.stt = null;
    this.starting = null;
    this.state = "idle";
    this.d.overlay(o);
  }
  async fail(stage, message, e2) {
    const stt = this.stt;
    this.state = "stopping";
    this.clearSilenceWatch();
    this.d.log("error", {
      stage,
      type: e2 instanceof Error ? e2.constructor.name : typeof e2,
      status: Number(e2?.status) || 0
    });
    message = this.d.describeError?.(e2, stage) ?? message;
    if (e2?.partialText && !this.meter.rejects(e2.partialText)) {
      this.lastText = e2.partialText;
      this.canCopy = true;
      this.lastInserted = false;
      message = "Interrupted. Copy partial text";
    }
    if (stage === "inserting" && this.canCopy) message = "Paste failed. Copy last dictation";
    this.stt?.cancel();
    try { await this.d.mic.stop(); } catch {}
    if (this.stt !== stt) return;
    this.d.media?.end();
    this.cued = false;
    this.finish({ state: "error", message });
  }
};

export { TAIL_WAIT_MS, CLEANUP_TIMEOUT_MS, SILENCE_WARN_MS, processWithFallback, MAX_ASK_SELECTION, SELECTION_PROBE_MS, TERMINALS, COMMAND_KEYS, Dictation };
