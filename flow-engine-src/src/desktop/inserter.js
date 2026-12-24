// Rewritten for AiMagic Flow: supports Electron 45 async ClipboardItem API with fallback to legacy synchronous clipboard methods.
// @ts-nocheck
import * as import_electron3 from "electron";
import * as import_uiohook_napi from "uiohook-napi";
import { clipboardVersion, foregroundWindowId } from "./win-foreground";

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
  const plain = entries.find(([type]) => type === "text/plain");
  if (plain) text = Buffer.from(plain[1]).toString("utf8");
  else if (!entries.length) text = String(await cb.readText() ?? "");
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

function checkTarget(windowId) {
  if (windowId !== undefined && foregroundWindowId() !== windowId) throw new Error("Active window changed");
}

async function ownsClipboard(version, text) {
  if (version !== undefined) return clipboardVersion() === version;
  return await import_electron3.clipboard.readText() === text;
}

async function captureSnapshot() {
  const version = clipboardVersion();
  const saved = await snapshot();
  return version === clipboardVersion() ? { saved, version, at: Date.now() } : null;
}

var Inserter = class {
  constructor(captureGuard=()=>()=>true,runEffect=(_current,work)=>work(),runCleanup=work=>work(),onCopyUncertain=()=>{}){this.captureGuard=captureGuard;this.runEffect=runEffect;this.runCleanup=runCleanup;this.onCopyUncertain=onCopyUncertain;}
  resetOwner(){
    this.prepared=null;this.lastInsertAt=0;this.lastWindowId=undefined;
    const pending=this.pending;
    if(pending){clearTimeout(pending.timer);void this.runCleanup(()=>this.exclusive(async()=>{
      if(this.pending!==pending)return;this.pending=null;
      // Restore the original OS clipboard only while it is still ours; never
      // overwrite a newer copy from the next account.
      if(await ownsClipboard(pending.version,pending.text))await restore(pending.saved);
    })).catch(()=>{});}
  }
  checkGuard(current){if(!current())throw Error("Session changed");}
  lastInsertAt = 0;
  lastWindowId = undefined;
  operations = Promise.resolve();
  // A delayed restore must never run in the middle of a new copy or paste.
  exclusive(work) {
    const result = this.operations.then(work);
    this.operations = result.catch(() => {});
    return result;
  }
  /** The user's real clipboard, waiting to be put back after the last paste. */
  pending = null;
  /** A clipboard snapshot taken while the model is still working, so the paste does not wait for it. */
  prepared = null;
  /** Starts the clipboard snapshot early. Never throws, and a failure just means insert() takes it later. */
  prepare() {
    if (this.pending) return;
    this.prepared = captureSnapshot().catch(() => null);
  }
  async takeSnapshot() {
    const prepared = this.prepared;
    this.prepared = null;
    if (this.pending && await ownsClipboard(this.pending.version, this.pending.text)) return this.pending.saved;
    const ready = prepared ? await prepared : null;
    if (ready && ready.version === clipboardVersion() && Date.now() - ready.at <= PREPARED_MAX_AGE_MS) return ready.saved;
    const fresh = await captureSnapshot();
    if (!fresh) throw new Error("Clipboard changed during capture");
    return fresh.saved;
  }
  insert(text, html, windowId) {
    const current=this.captureGuard();return this.runEffect(current,()=>this.exclusive(()=>this.paste(text,html,windowId,current)));
  }
  async paste(text, html, windowId,current=()=>true) {
    this.checkGuard(current);checkTarget(windowId);
    const saved = await this.takeSnapshot();
    this.checkGuard(current);checkTarget(windowId);
    await writePayload(text, html);
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    const version = clipboardVersion();
    try {
      this.checkGuard(current);checkTarget(windowId);
    } catch (error) {
      if (await ownsClipboard(version, text)) await restore(saved);
      throw error;
    }
    try {
      import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.V, [MOD]);
    } catch (e2) {
      throw new Error(`paste failed; text left on clipboard (${String(e2)})`);
    }
    this.lastInsertAt = Date.now();
    this.lastWindowId = windowId;
    const pending = this.pending = { saved, text, version };
    pending.timer = setTimeout(() => {
      void this.exclusive(async () => {
        if (this.pending !== pending) return;
        this.pending = null;
        if (await ownsClipboard(version, text)) await restore(saved);
      }).catch(() => {});
    }, RESTORE_DELAY_MS);
  }
  copyTextOwned(text,current=this.captureGuard()){
    return this.runEffect(current,()=>this.exclusive(async()=>{
      this.checkGuard(current);
      const saved=await this.takeSnapshot();this.checkGuard(current);
      const before=clipboardVersion();
      if(!Number.isInteger(before))return false;
      await import_electron3.clipboard.writeText(text);
      if(this.pending)clearTimeout(this.pending.timer);this.pending=null;
      const version=clipboardVersion();
      if(current())return true;
      // A native asynchronous write can finish after sign-out, but the next
      // private owner is held locked until this effect drains. Restore only
      // if a known clipboard version and exact text still prove our copy.
      if(Number.isInteger(version)&&((version-before)>>>0)===1&&await import_electron3.clipboard.readText()===text&&clipboardVersion()===version)await restore(saved);
      else if(await import_electron3.clipboard.readText()===text)this.onCopyUncertain();
      return false;
    }));
  }
  /**
   * The selected text in the focused app ('' when nothing is selected), copied with Ctrl+C. The
   * clipboard is put back afterwards. Release any shortcut modifiers still held so the
   * focused app receives Ctrl+C.
   */
  copySelection(maxWaitMs = 480, windowId) {
    const current=this.captureGuard();return this.runEffect(current,()=>this.exclusive(()=>this.copy(maxWaitMs,windowId,current)));
  }
  async copy(maxWaitMs,windowId,current=()=>true) {
    this.checkGuard(current);checkTarget(windowId);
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
    const saved=await this.takeSnapshot();
    this.checkGuard(current);checkTarget(windowId);
    const marker = `flow-copy-${Date.now()}`;
    await import_electron3.clipboard.writeText(marker);
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    let version = clipboardVersion();
    let copied = marker;
    try {
      this.checkGuard(current);checkTarget(windowId);
      import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.C, [MOD]);
      const started = Date.now();
      const deadline = started + maxWaitMs;
      while (Date.now() < deadline) {
        // Probe early for ordinary editors, back off for slow applications.
        await sleep2(Math.min(Date.now() - started < 40 ? 8 : 32, deadline - Date.now()));
        this.checkGuard(current);checkTarget(windowId);
        const clipboardState=clipboardVersion();
        if (clipboardState!==undefined&&clipboardState===version)continue;
        const value=await import_electron3.clipboard.readText();
        this.checkGuard(current);checkTarget(windowId);
        if (clipboardState !== clipboardVersion()) throw new Error("Clipboard changed during copy");
        if (value !== marker) {
          version=clipboardState;
          copied=value;
          return value || "";
        }
      }
      return "";
    } finally {
      if (await ownsClipboard(version, copied)) await restore(saved);
    }
  }
  /** Presses a key or shortcut in the focused app, for spoken commands like "press enter". */
  async press(key, windowId) {
    this.checkGuard(this.captureGuard());checkTarget(windowId);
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
  async undoLast(windowId) {
    this.checkGuard(this.captureGuard());
    if (!this.lastInsertAt || Date.now() - this.lastInsertAt > UNDO_WINDOW_MS) return false;
    checkTarget(windowId);
    checkTarget(this.lastWindowId);
    import_uiohook_napi.uIOhook.keyTap(import_uiohook_napi.UiohookKey.Z, [MOD]);
    this.lastInsertAt = 0;
    return true;
  }
};

export { MOD, RESTORE_DELAY_MS, UNDO_WINDOW_MS, PREPARED_MAX_AGE_MS, sleep2, sleep2 as sleep, snapshot, restore, Inserter };
