// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 42468-42574.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_electron3 from "electron";
import * as import_uiohook_napi from "uiohook-napi";

var MOD = process.platform === "darwin" ? import_uiohook_napi.UiohookKey.Meta : import_uiohook_napi.UiohookKey.Ctrl;
var RESTORE_DELAY_MS = 250;
var UNDO_WINDOW_MS = 6e4;
var sleep2 = (ms) => new Promise((r2) => setTimeout(r2, ms));
function snapshot() {
  return {
    text: import_electron3.clipboard.readText(),
    html: import_electron3.clipboard.readHTML(),
    rtf: import_electron3.clipboard.readRTF(),
    image: import_electron3.clipboard.readImage()
  };
}
function restore(s2) {
  import_electron3.clipboard.clear();
  import_electron3.clipboard.write({
    ...s2.text && { text: s2.text },
    ...s2.html && { html: s2.html },
    ...s2.rtf && { rtf: s2.rtf },
    ...!s2.image.isEmpty() && { image: s2.image }
  });
}
var Inserter = class {
  lastInsertAt = 0;
  /** The user's real clipboard, waiting to be put back after the last paste. */
  pending = null;
  async insert(text, html) {
    const saved = this.pending?.saved ?? snapshot();
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    if (html) import_electron3.clipboard.write({ text, html });
    else import_electron3.clipboard.writeText(text);
    try {
      import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.V, [MOD]);
    } catch (e2) {
      throw new Error(`paste failed; text left on clipboard (${String(e2)})`);
    }
    this.lastInsertAt = Date.now();
    const timer = setTimeout(() => {
      this.pending = null;
      if (import_electron3.clipboard.readText() === text) restore(saved);
    }, RESTORE_DELAY_MS);
    this.pending = { saved, timer };
  }
  /**
   * The selected text in the focused app ('' when nothing is selected), copied with Ctrl+C. The
   * clipboard is put back afterwards. The user is still holding the Command Mode shortcut's
   * modifiers, so they are released virtually first; otherwise the app would see Ctrl+Alt+C.
   */
  async copySelection(maxWaitMs = 480) {
    for (const key of [
      import_uiohook_napi.UiohookKey.Ctrl,
      import_uiohook_napi.UiohookKey.CtrlRight,
      import_uiohook_napi.UiohookKey.Alt,
      import_uiohook_napi.UiohookKey.AltRight,
      import_uiohook_napi.UiohookKey.Shift,
      import_uiohook_napi.UiohookKey.ShiftRight,
      import_uiohook_napi.UiohookKey.Meta,
      import_uiohook_napi.UiohookKey.MetaRight
    ])
      import_uiohook_napi.uIOhook.keyToggle(key, "up");
    if (this.pending) clearTimeout(this.pending.timer);
    const saved = this.pending?.saved ?? snapshot();
    this.pending = null;
    const marker = `flow-copy-${Date.now()}`;
    import_electron3.clipboard.writeText(marker);
    import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.C, [MOD]);
    let text = "";
    for (let i2 = 0; i2 < Math.ceil(maxWaitMs / 40) && !text; i2++) {
      await sleep2(40);
      const now = import_electron3.clipboard.readText();
      if (now !== marker) text = now;
    }
    restore(saved);
    return text;
  }
  /** Presses a key or shortcut in the focused app, for spoken commands like "press enter". */
  async press(key) {
    switch (key) {
      case "enter":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Enter);
        break;
      case "tab":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Tab);
        break;
      case "escape":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Escape);
        break;
      case "select-all":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.A, [MOD]);
        break;
      case "undo":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Z, [MOD]);
        break;
      case "delete":
        import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Backspace);
        break;
    }
  }
  async undoLast() {
    if (Date.now() - this.lastInsertAt > UNDO_WINDOW_MS) return;
    import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Z, [MOD]);
    this.lastInsertAt = 0;
  }
};

export { MOD, RESTORE_DELAY_MS, UNDO_WINDOW_MS, sleep2, sleep2 as sleep, snapshot, restore, Inserter };
