// Rewritten for AiMagic Flow: supports Electron 45 async ClipboardItem API with fallback to legacy synchronous clipboard methods.
// @ts-nocheck
import * as import_electron3 from "electron";
import * as import_uiohook_napi from "uiohook-napi";

var MOD = process.platform === "darwin" ? import_uiohook_napi.UiohookKey.Meta : import_uiohook_napi.UiohookKey.Ctrl;
var RESTORE_DELAY_MS = 250;
var UNDO_WINDOW_MS = 6e4;
// A clipboard snapshot taken ahead of the paste is used only if it is this fresh.
var PREPARED_MAX_AGE_MS = 15e3;
var sleep2 = (ms) => new Promise((r2) => setTimeout(r2, ms));
var PRESERVED_MIME_TYPES = ["text/plain", "text/html", "image/png"];

function isLegacyClipboard(cb) {
  return typeof cb?.readHTML === "function";
}

async function snapshot(cb = import_electron3.clipboard) {
  if (isLegacyClipboard(cb)) {
    return {
      legacy: true,
      text: cb.readText(),
      html: cb.readHTML(),
      rtf: cb.readRTF(),
      image: cb.readImage()
    };
  }
  const entries = [];
  let text = "";
  try {
    if (typeof cb.read === "function") {
      const items = await cb.read();
      const first = Array.isArray(items) ? items[0] : null;
      if (first && Array.isArray(first.types) && typeof first.getType === "function") {
        for (const type of PRESERVED_MIME_TYPES) {
          if (!first.types.includes(type)) continue;
          try {
            const blob = await first.getType(type);
            if (blob) entries.push([type, await blob.arrayBuffer()]);
          } catch {}
        }
      }
    }
  } catch {}
  try {
    text = String(await cb.readText() ?? "");
  } catch {}
  return { legacy: false, entries, text };
}

async function restore(s2, cb = import_electron3.clipboard, ClipboardItemCtor = import_electron3.ClipboardItem) {
  if (!s2) return;
  if (s2.legacy) {
    cb.clear();
    cb.write({
      ...s2.text && { text: s2.text },
      ...s2.html && { html: s2.html },
      ...s2.rtf && { rtf: s2.rtf },
      ...s2.image && !s2.image.isEmpty() && { image: s2.image }
    });
    return;
  }
  if (s2.entries?.length && typeof ClipboardItemCtor === "function" && typeof Blob === "function") {
    const data = {};
    for (const [type, buf] of s2.entries) {
      data[type] = new Blob([buf], { type });
    }
    await cb.write([new ClipboardItemCtor(data)]);
    return;
  }
  if (s2.text) {
    await cb.writeText(s2.text);
  } else {
    await cb.clear();
  }
}

async function writePayload(text, html, cb = import_electron3.clipboard, ClipboardItemCtor = import_electron3.ClipboardItem) {
  if (html) {
    if (isLegacyClipboard(cb)) {
      cb.write({ text, html });
      return;
    }
    if (typeof ClipboardItemCtor === "function" && typeof Blob === "function") {
      const item = new ClipboardItemCtor({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" })
      });
      await cb.write([item]);
      return;
    }
  }
  await cb.writeText(text);
}

var Inserter = class {
  lastInsertAt = 0;
  /** The user's real clipboard, waiting to be put back after the last paste. */
  pending = null;
  /** A clipboard snapshot taken while the model is still working, so the paste does not wait for it. */
  prepared = null;
  /** Starts the clipboard snapshot early. Never throws, and a failure just means insert() takes it later. */
  prepare() {
    if (this.pending) return;
    const taken = snapshot().then((saved) => ({ saved, at: Date.now() }), () => null);
    this.prepared = taken;
  }
  async takeSnapshot() {
    const prepared = this.prepared;
    this.prepared = null;
    const ready = prepared ? await prepared : null;
    if (ready && Date.now() - ready.at <= PREPARED_MAX_AGE_MS) return ready.saved;
    return snapshot();
  }
  async insert(text, html) {
    const saved = this.pending?.saved ?? await this.takeSnapshot();
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    await writePayload(text, html);
    try {
      import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.V, [MOD]);
    } catch (e2) {
      throw new Error(`paste failed; text left on clipboard (${String(e2)})`);
    }
    this.lastInsertAt = Date.now();
    const timer = setTimeout(() => {
      this.pending = null;
      void (async () => {
        try {
          if (await import_electron3.clipboard.readText() === text) await restore(saved);
        } catch {}
      })();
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
    const saved = this.pending?.saved ?? await snapshot();
    this.pending = null;
    const marker = `flow-copy-${Date.now()}`;
    await import_electron3.clipboard.writeText(marker);
    import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.C, [MOD]);
    let text = "";
    for (let i2 = 0; i2 < Math.ceil(maxWaitMs / 40) && !text; i2++) {
      await sleep2(40);
      const now = await import_electron3.clipboard.readText();
      if (now !== marker) text = now;
    }
    await restore(saved);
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

export { MOD, RESTORE_DELAY_MS, UNDO_WINDOW_MS, PREPARED_MAX_AGE_MS, sleep2, sleep2 as sleep, snapshot, restore, Inserter };
