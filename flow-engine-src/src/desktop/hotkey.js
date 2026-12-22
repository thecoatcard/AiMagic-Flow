// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 42351-42466.
// Flow tracks which key press owns the matching release.
// @ts-nocheck

var TAP_MS = 250;
// F23 is a tap-only key (the Copilot key). Some keyboard firmware/driver
// combinations omit its keyup event, so do not let one missed release latch
// the shortcut forever. This is longer than a normal tap and shorter than the
// OS key-repeat delay on supported platforms.
var TAP_ONLY_RECOVERY_MS = 350;
var NO_MODS = { ctrl: false, alt: false, shift: false, meta: false };
var sameMods = (a, b) => a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta;
var matches = (chord, code, mods) => code === chord.key && (!chord.mods || sameMods(chord.mods, mods));
var MODIFIER_NAMES = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  shift: "shift",
  meta: "meta",
  win: "meta",
  windows: "meta",
  cmd: "meta",
  command: "meta"
};
var MODIFIER_KEY = /^(Ctrl|Alt|Shift|Meta)(Right)?$/;
function parseCombo(text, keys) {
  const byLower = new Map(
    Object.keys(keys).filter((k) => typeof keys[k] === "number").map((k) => [k.toLowerCase(), k])
  );
  const mods = { ...NO_MODS };
  let keyName;
  for (const raw of text.split("+")) {
    const token = raw.trim();
    if (!token) return null;
    const mod = MODIFIER_NAMES[token.toLowerCase()];
    if (mod) {
      if (mods[mod]) return null;
      mods[mod] = true;
      continue;
    }
    const name = byLower.get(token.toLowerCase());
    if (!name || MODIFIER_KEY.test(name) || keyName) return null;
    keyName = name;
  }
  if (!keyName || !(mods.ctrl || mods.alt || mods.shift || mods.meta)) return null;
  const label = [
    mods.ctrl && "Ctrl",
    mods.alt && "Alt",
    mods.shift && "Shift",
    mods.meta && "Win",
    keyName
  ].filter(Boolean).join("+");
  return { chord: { key: keys[keyName], mods }, label };
}
function createHotkeyHandler(d, getMode, getChord, now = Date.now, opts = {}) {
  const latch = opts.latch ?? true;
  let heldKey = null;
  let latched = false;
  let downAt = 0;
  let lastDown = 0;
  let releaseRecording = false;
  return {
    down(code, mods = NO_MODS) {
      const chord = getChord();
      if (!matches(chord, code, mods)) return;
      const at = now();
      if (heldKey !== null) {
        const gap = at - lastDown;
        lastDown = at;
        // A repeat train must not turn into additional taps after 350 ms.
        if (code !== heldKey || !chord.tapOnly || gap < TAP_ONLY_RECOVERY_MS) return;
      }
      heldKey = code;
      lastDown = downAt = at;
      releaseRecording = false;
      if (getMode() === "toggle" || chord.tapOnly) {
        latched = false;
        void (d.state === "recording" ? d.keyUp() : d.keyDown());
        return;
      }
      if (latched && d.state === "recording") {
        latched = false;
        void d.keyUp();
        return;
      }
      latched = false;
      // A different shortcut may own the current recording. Its key-up is
      // the only one allowed to finish that recording.
      releaseRecording = d.state === "idle" || (opts.takeOver && d.state === "recording");
      void d.keyDown();
    },
    up(code) {
      if (code !== heldKey) return;
      heldKey = null;
      if (!releaseRecording || d.state !== "recording") return;
      releaseRecording = false;
      if (latch && now() - downAt < TAP_MS) latched = true;
      else void d.keyUp();
    }
  };
}
function createChatAwareHotkeyTarget(dictation, getChatVoice, stopChatVoice, onStopping, onResult) {
  const stopFromHotkey = () => {
    const active = getChatVoice();
    if (!active) return dictation.keyUp();
    if (active.stopping) return active.stopPromise;
    onStopping?.();
    const stopping = stopChatVoice();
    void stopping.then((result) => onResult?.(result));
    return stopping;
  };
  return {
    get state() {
      return getChatVoice() ? "recording" : dictation.state;
    },
    keyDown: () => getChatVoice() ? stopFromHotkey() : dictation.keyDown(),
    keyUp: () => getChatVoice() ? stopFromHotkey() : dictation.keyUp()
  };
}

export { TAP_MS, TAP_ONLY_RECOVERY_MS, NO_MODS, sameMods, matches, MODIFIER_NAMES, MODIFIER_KEY, parseCombo, createHotkeyHandler, createChatAwareHotkeyTarget };
