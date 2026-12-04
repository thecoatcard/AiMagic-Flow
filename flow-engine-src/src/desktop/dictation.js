// Rewritten for AiMagic Flow: adapted from recovered dictation.js with synchronized mic start, OS mute detection, silence warning, and explicit failure states.
// @ts-nocheck
import { SpeechMeter } from "./speech-gate";
import { detectAsk } from "../core/ask";
import { isSpeakRequest } from "../core/command";

var MAX_ASK_SELECTION = 4e3;
var SELECTION_PROBE_MS = 200;
// Extra recording time after the key is released, so the last word is not cut off.
var TAIL_WAIT_MS = 120;
// Cleanup must never block the text. After this long, or on any error, the raw transcript is inserted.
var CLEANUP_TIMEOUT_MS = 6e3;
// If the mic stays silent this long while actively listening, warn the user in the overlay.
var SILENCE_WARN_MS = 2500;
async function processWithFallback(process, transcript, timeoutMs = CLEANUP_TIMEOUT_MS) {
  let timer;
  const raw = { kind: "insert", text: String(transcript ?? "").trim() };
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(raw), timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(process), deadline]);
  } catch {
    return raw;
  } finally {
    clearTimeout(timer);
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
  lastInserted = false;
  stt = null;
  starting = null;
  meter = new SpeechMeter();
  cued = false;
  silenceTimer = null;
  silenceWarned = false;
  // the start tone played, so the stop tone should too
  /** 'command': the speech is an instruction for the selected text, not text to insert. */
  kind = "dictate";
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
  /** Hotkey pressed. Ignored unless idle, which also swallows key auto-repeat and double-presses. */
  async keyDown(kind = "dictate") {
    if (this.state !== "idle" || this.d.canStart?.() === false) return;
    if (kind !== "ask" && this.d.isMicMuted?.() === true) {
      this.d.log("error", { stage: "mic", type: "MicMuted", detail: "Windows default microphone is muted" });
      return this.finish({ state: "error", message: "Microphone is muted" });
    }
    this.kind = kind;
    this.state = "recording";
    this.handled = false;
    this.probe = null;
    this.clearSilenceWatch();
    if (kind !== "ask") this.d.overlay({ state: "processing", message: "Starting mic\u2026" });
    const stt = this.d.newStt();
    this.stt = stt;
    const meter = this.meter = new SpeechMeter();
    this.app = (this.d.activeApp?.() ?? Promise.resolve(void 0)).catch(() => void 0);
    this.title = (this.d.activeTitle?.() ?? Promise.resolve(void 0)).catch(() => void 0);
    const starting = this.starting = this.d.mic.start((c) => {
      meter.push(c);
      if (this.silenceWarned && meter.voiced > 0 && this.state === "recording" && this.meter === meter) {
        this.silenceWarned = false;
        this.d.overlay({ state: "listening" });
      }
      stt.pushAudio(c);
    });
    if (kind === "ask") {
      void starting.catch(() => void 0);
      const probe = this.probe = this.lookForSelection();
      const selection = await probe;
      if (selection && this.state === "recording" && !this.handled) return this.askAbout(selection);
      if (this.state === "recording" && this.d.isMicMuted?.() === true) {
        return await this.fail("mic", "Microphone is muted", new Error("Microphone is muted"));
      }
      if (this.state === "recording") this.d.overlay({ state: "processing", message: "Starting mic\u2026" });
    }
    try {
      await starting;
      if (this.state === "recording") {
        this.cued = true;
        this.d.overlay({ state: "listening" });
        this.armSilenceWatch(meter);
        this.d.cue?.("start");
        this.d.media?.begin();
      }
    } catch (e2) {
      if (this.state === "recording") await this.fail("mic", "Microphone unavailable", e2);
    }
  }
  /** Hotkey released: run the rest of the pipeline. */
  async keyUp() {
    if (this.state !== "recording") return;
    if (this.kind === "ask" && this.probe) {
      const selection = await this.probe;
      if (this.handled || this.state !== "recording") return;
      if (selection) return this.askAbout(selection);
    }
    this.clearSilenceWatch();
    this.state = "transcribing";
    if (this.kind === "dictate") this.d.inserter.prepare?.();
    this.d.overlay(
      this.kind === "command" ? { state: "processing", message: "Editing\u2026" } : this.kind === "ask" ? { state: "processing", message: "Thinking\u2026" } : { state: "processing" }
    );
    const t0 = this.d.now();
    const stt = this.stt;
    try {
      await this.starting;
      const tail = this.d.tailMs ?? TAIL_WAIT_MS;
      if (tail > 0) await new Promise((r3) => setTimeout(r3, tail));
      await this.d.mic.stop();
      this.d.media?.end();
      if (this.cued) this.d.cue?.("stop");
      this.cued = false;
      // The cleanup instruction goes with the end of the audio, so the gateway cleans the transcript as it finishes.
      let system = null;
      if (this.kind === "dictate") {
        try {
          system = await this.d.cleanupSystem?.(await this.app, await this.title) ?? null;
        } catch {
          system = null;
        }
      }
      const r2 = await stt.finish(system ? { cleanup: { system } } : {});
      this.d.recordUsage?.({ audioSeconds: r2.audioSeconds, dictations: 1 });
      this.d.log("stt", { ms: this.d.now() - t0, finalizeMs: r2.finalizeMs, audioSeconds: r2.audioSeconds, timedOut: r2.timedOut, ...r2.cleanedMs !== void 0 && { cleanedMs: r2.cleanedMs } });
      const muted = this.d.isMicMuted?.() === true;
      if (this.meter.chunks === 0) {
        this.d.log("gate", { peak: 0, voiced: 0, chunks: 0, muted });
        return this.finish({ state: "error", message: muted ? "Microphone is muted" : "No audio from mic" });
      }
      if (this.meter.rejects(r2.text)) {
        this.d.log("gate", { peak: Math.round(this.meter.peak * 1e3), voiced: this.meter.voiced, chunks: this.meter.chunks, muted });
        const msg = muted ? "Microphone is muted" : this.meter.voiced === 0 ? "No speech heard" : "No speech recognized";
        return this.finish({ state: "error", message: msg });
      }
      if (!r2.text.trim()) {
        return this.finish({ state: "error", message: muted ? "Microphone is muted" : "No speech recognized" });
      }
      if (this.kind === "command") return await this.runCommand(r2.text, t0);
      if (this.kind === "ask") return await this.runAsk(r2.text);
      const spoken = this.kind === "dictate" ? detectAsk(r2.text) : null;
      if (spoken) return await this.runAsk(spoken);
      this.state = "cleaning";
      const t1 = this.d.now();
      const appId = await this.app;
      const title = await this.title;
      const result = await processWithFallback(() => this.d.process(r2.text, appId, title, r2.cleaned && system ? { ...r2.cleaned, system } : void 0), r2.text, this.d.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS);
      this.d.log("cleanup", { ms: this.d.now() - t1 });
      if (result.kind === "command") {
        if (result.command === "delete-last") {
          if (this.lastInserted) await this.d.inserter.undoLast();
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
        await this.d.inserter.press(action.key);
        return this.finish({ state: "done", message: action.label });
      }
      if (!result.text && !result.pressEnter) return this.finish({ state: "hidden" });
      this.state = "inserting";
      const t2 = this.d.now();
      if (result.text) {
        this.lastText = result.text;
        await this.d.inserter.insert(result.text, result.html);
        this.lastInserted = true;
        this.d.recordHistory?.({ text: result.text, app: appId });
      }
      if (result.pressEnter) await this.d.inserter.press("enter");
      this.d.log("insert", { ms: this.d.now() - t2, total: this.d.now() - t0 });
      this.finish({ state: "done" });
    } catch (e2) {
      await this.fail(this.state, "Dictation failed", e2);
    }
  }
  /** The text selected in the focused app, or '' (also in terminals, where Ctrl+C would interrupt the program). */
  async lookForSelection() {
    const app3 = (await this.app)?.toLowerCase();
    if (app3 && TERMINALS.has(app3)) return "";
    try {
      return (await this.d.inserter.copySelection?.(SELECTION_PROBE_MS) ?? "").trim();
    } catch {
      return "";
    }
  }
  /**
   * The Ask key went down with text selected: that text is the question. The recording the press started is dropped,
   * and the answer is shown like any other, without ever listening.
   */
  async askAbout(selection) {
    if (this.handled || this.state !== "recording") return;
    this.handled = true;
    this.clearSilenceWatch();
    this.state = "transcribing";
    this.d.overlay({ state: "processing", message: "Thinking\u2026" });
    this.stt?.cancel();
    try {
      await this.starting?.catch(() => void 0);
      await this.d.mic.stop();
      this.d.media?.end();
      if (this.cued) this.d.cue?.("stop");
      this.cued = false;
      await this.runAsk(selection.slice(0, MAX_ASK_SELECTION));
    } catch (e2) {
      await this.fail(this.state, "Ask failed", e2);
    }
  }
  /** Rewrites the user's selection by the spoken instruction and pastes the result over it. */
  async runCommand(instruction, t0) {
    const appId = await this.app;
    const selection = await this.d.inserter.copySelection?.() ?? "";
    if (!selection.trim())
      return this.finish({ state: "error", message: "Select some text first" });
    if (isSpeakRequest(instruction)) {
      if (this.d.speak?.(selection) === false)
        return this.finish({ state: "error", message: "No voice available to read it" });
      return this.finish({ state: "done", message: "Reading it aloud" });
    }
    this.state = "cleaning";
    const t1 = this.d.now();
    const edited = await this.d.command?.(selection, instruction, appId);
    this.d.log("command", { ms: this.d.now() - t1 });
    if (edited == null) return this.finish({ state: "error", message: "Could not edit that text" });
    if (edited === selection) return this.finish({ state: "done", message: "No change" });
    if (edited === "") {
      this.state = "inserting";
      await this.d.inserter.press("delete");
      this.lastInserted = false;
      return this.finish({ state: "done", message: "Deleted" });
    }
    this.state = "inserting";
    this.lastText = edited;
    await this.d.inserter.insert(edited);
    this.lastInserted = true;
    this.d.log("insert", { total: this.d.now() - t0 });
    this.finish({ state: "done", message: "Edited" });
  }
  /** Answers the spoken question in the popup. Nothing is typed into the user's app. */
  async runAsk(question) {
    this.state = "cleaning";
    const t1 = this.d.now();
    const answer = await this.d.ask?.(question);
    this.d.log("ask", { ms: this.d.now() - t1 });
    if (answer == null) return this.finish({ state: "error", message: "Could not answer that" });
    this.d.showAnswer?.(question, answer);
    this.finish({ state: "hidden" });
  }
  finish(o) {
    this.clearSilenceWatch();
    this.stt = null;
    this.starting = null;
    this.state = "idle";
    this.d.overlay(o);
  }
  async fail(stage, message, e2) {
    this.clearSilenceWatch();
    this.d.log("error", {
      stage,
      type: e2 instanceof Error ? e2.constructor.name : typeof e2,
      detail: e2 instanceof Error ? e2.message.slice(0, 300) : ""
    });
    message = this.d.describeError?.(e2, stage) ?? message;
    this.stt?.cancel();
    await this.d.mic.stop().catch(() => void 0);
    this.d.media?.end();
    this.cued = false;
    this.finish({ state: "error", message });
  }
};

export { TAIL_WAIT_MS, CLEANUP_TIMEOUT_MS, SILENCE_WARN_MS, processWithFallback, MAX_ASK_SELECTION, SELECTION_PROBE_MS, TERMINALS, COMMAND_KEYS, Dictation };
