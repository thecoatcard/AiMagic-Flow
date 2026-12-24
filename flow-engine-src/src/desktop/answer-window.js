// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 42576-42578, 42672-42955.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_electron5 from "electron";
import * as path6 from "node:path";
import { speak, stopSpeaking } from "./speech";
import { spokenText, splitAnswer } from "../core/format";
import { PointerGate } from "./pointer-gate";

var WIN_W = 620;
var WIN_H = 560;
var GAP = 28;
var MARGIN = 12;
var PEEK_GRACE_MS = 450;
var MAX_COPY = 1e5;
var clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
var AnswerWindow = class {
  /** `anchor` returns the centre of the floating icon, which the card grows from. */
  constructor(anchor, reminders, canSpeak=()=>true, owner={}) {
    this.owner=owner;
    this.anchor = anchor;
    this.reminders = reminders;
    const mine=(e2)=>!!this.win&&e2.sender===this.win.webContents&&e2.senderFrame===this.win.webContents.mainFrame;
    const current=(e2)=>mine(e2)&&this.mode!=="none"&&owner.isOwnerCurrent?.(this.displayLease)===true;
    const copy=(text)=>{void Promise.resolve(owner.copyOwnedText?.(text,this.displayLease)).catch(()=>{});};
    const isBox = (b) => typeof b === "object" && b !== null && ["left", "top", "width", "height"].every((k) => Number.isFinite(b[k]));
    import_electron5.ipcMain.on("answer:rect", (e2, b) => {
      if (!mine(e2) || !isBox(b)) return;
      this.box = b;
      if (!this.moved) this.placeCard();
    });
    import_electron5.ipcMain.on("answer:copy", (e2) => current(e2) && copy(this.displayText));
    import_electron5.ipcMain.on("answer:copy-text", (e2, text) => {
      if (current(e2) && typeof text === "string") copy(text.slice(0, MAX_COPY));
    });
    import_electron5.ipcMain.on("answer:speak", (e2) => {
      if (!current(e2)) return;
      const lease=this.displayLease, win=this.win;
      const ended=()=>{if (this.win===win && !win.isDestroyed() && owner.isOwnerCurrent?.(lease)) win.webContents.send("answer:speech-end");};
      if(!canSpeak())return ended();
      if(!speak(spokenText(this.displayText),ended,'answer-window'))ended();
    });
    import_electron5.ipcMain.on("answer:stop", (e2) => mine(e2) && stopSpeaking('answer-window'));
    import_electron5.ipcMain.on("answer:close", (e2) => mine(e2) && this.close());
    import_electron5.ipcMain.on("answer:drag-start", (e2, b) => {
      if (!mine(e2) || !this.win) return;
      if (isBox(b)) this.box = b;
      const [x2, y] = this.win.getPosition();
      this.dragFrom = { x: x2, y };
      this.gate?.hold();
    });
    import_electron5.ipcMain.on("answer:drag", (e2, d) => {
      if (!mine(e2) || !this.win || !this.dragFrom) return;
      this.gate?.hold();
      const at = { x: this.dragFrom.x + d.dx, y: this.dragFrom.y + d.dy };
      const b = this.box;
      const area = import_electron5.screen.getDisplayNearestPoint({
        x: at.x + b.left + b.width / 2,
        y: at.y + b.top + b.height / 2
      }).workArea;
      const x2 = clamp(at.x, area.x - b.left, area.x + area.width - b.left - b.width);
      const y = clamp(at.y, area.y - b.top, area.y + area.height - b.top - b.height);
      this.win.setPosition(Math.round(x2), Math.round(y));
    });
    import_electron5.ipcMain.on("answer:drag-end", (e2) => {
      if (!mine(e2) || !this.win) return;
      this.gate?.release();
      if (!this.dragFrom) return;
      this.dragFrom = null;
      const [x2, y] = this.win.getPosition();
      this.moved = { x: x2, y };
    });
    import_electron5.ipcMain.on(
      "reminder:done",
      (e2) => current(e2) && this.act(() => this.reminders.done(this.current))
    );
    import_electron5.ipcMain.on(
      "reminder:snooze",
      (e2) => current(e2) && this.act(() => this.reminders.snooze(this.current))
    );
  }
  anchor;
  reminders;
  win = null;
  ready = null;
  answer = "";
  mode = "none";
  current = "";
  iconHover = false;
  cardHover = false;
  hideTimer = null;
  gate = null;
  /** Set once the user drags the card: it then stays where they dropped it until it closes. */
  moved = null;
  lastPlaced = { up: true, originX: WIN_W / 2 };
  dragFrom = null;
  /** Where the card is inside the window, as the page last measured it. */
  box = { left: MARGIN, top: MARGIN, width: 372, height: 110 };
  /** The pointer entered or left the floating icon. While reminders wait, resting on it opens them. */
  peek(on) {
    this.iconHover = on;
    if (on) {
      this.cancelHide();
      if (this.reminders.queue().length) this.showQueue();
    } else {
      this.scheduleHide();
    }
  }
  /** The queue changed (a reminder came due, or was cleared elsewhere): update the open reminder card. */
  refreshQueue() {
    if (this.mode === "reminder" && this.win?.isVisible()) this.showQueue();
  }
  show(question, answer) {
    this.moved = null;
    this.mode = "answer";
    this.answer = answer;
    this.send({ kind: "answer", question, answer, parts: splitAnswer(answer) });
  }
  async review() {
    if (this.reminders.queue().length) this.showQueue();
    else if (this.answer) this.show("", this.answer);
    else return false;
    const win=this.win;
    await this.ready;
    if(win!==this.win)return false;
    if (!win || win.isDestroyed() || this.mode === "none") return false;
    this.cancelHide();
    win.setFocusable(true);
    win.focus();
    win.webContents.focus();
    win.webContents.send("answer:review");
    return true;
  }
  resetOwner(){
    this.close();this.displayLease=null;this.displayText="";this.answer="";this.current="";this.dragFrom=null;this.iconHover=false;this.cardHover=false;
    const win=this.win;this.gate?.stop();this.gate=null;this.win=null;this.ready=null;
    if(win&&!win.isDestroyed())win.destroy();
  }
  close() {
    stopSpeaking('answer-window');
    this.cancelHide();
    this.mode = "none";
    this.displayLease=null;this.displayText="";
    this.current = "";
    this.moved = null;
    this.gate?.release();
    if (this.win && !this.win.isDestroyed()) {
      this.win.hide();
      this.win.setFocusable(false);
    }
  }
  /**
   * After the PC wakes, unlocks, or a display changes: keep the card on top and on a screen that exists, and make sure
   * the mouse setting is right.
   */
  reassert() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    win.setAlwaysOnTop(true, "screen-saver");
    if (win.isVisible()) {
      if (!this.moved) this.placeCard();
      else this.keepOnScreen();
    }
    this.gate?.tick();
  }
  showQueue() {
    const queue = this.reminders.queue();
    if (!queue.length) {
      if (this.mode === "reminder" && this.current) {
        this.current = "";
        this.cancelHide();
        this.win?.webContents.send("answer:fade");
      }
      return;
    }
    const first = queue[0];
    if (this.mode !== "reminder") this.moved = null;
    this.mode = "reminder";
    this.current = first.id;
    this.send({
      kind: "reminder",
      question: "",
      answer: first.text,
      parts: [{ kind: "text", text: first.text }],
      meta: queue.length > 1 ? `${first.when} \xB7 1 of ${queue.length}` : first.when
    });
  }
  /** Clears or snoozes the shown reminder, then shows the next one, or closes when the queue is empty. */
  act(change) {
    if (this.mode !== "reminder" || !this.current) return;
    change();
    this.showQueue();
  }
  scheduleHide() {
    if (this.mode !== "reminder") return;
    this.cancelHide();
    this.hideTimer = setTimeout(() => {
      if (this.iconHover || this.cardHover || this.win?.isFocused() || this.mode !== "reminder") return;
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send("answer:fade");
    }, PEEK_GRACE_MS);
  }
  cancelHide() {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }
  /** The pointer came onto the card or left it (decided from the real cursor, not from the page). */
  pointer(inside) {
    this.cardHover = inside;
    this.win?.webContents.send("answer:pointer", inside);
    if (inside) {
      this.cancelHide();
      if (this.mode === "reminder" && !this.current) this.win?.webContents.send("answer:fade");
    } else {
      this.scheduleHide();
    }
  }
  /** Builds the hidden window ahead of time, so the first answer does not wait for it to load. */
  warm() {
    if (!this.win || this.win.isDestroyed()) this.create();
  }
  send(payload) {
    const lease=this.owner.getOwnerLease?.();
    this.displayLease=lease;this.displayText=payload.answer;
    const win = this.win && !this.win.isDestroyed() ? this.win : this.create();
    if (!this.moved) this.placeCard();
    void this.ready?.then(() => {
      if (win!==this.win||win.isDestroyed()||this.displayLease!==lease||this.mode==="none") return;
      win.webContents.send("answer:show", { ...payload, ...this.lastPlaced });
      win.showInactive();
    });
  }
  /**
   * Puts the card next to the icon (above it, or below it when that has more room), centred on it, and entirely inside
   * the screen with a margin, never on top of the icon unless the screen is too small. The window is moved so
   * that the card, as the page measured it, lands exactly there.
   */
  placeCard() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const at = this.anchor();
    const area = import_electron5.screen.getDisplayNearestPoint(at).workArea;
    const b = this.box;
    const above = at.y - GAP - area.y - MARGIN;
    const below = area.y + area.height - (at.y + GAP) - MARGIN;
    const up = above >= b.height || above >= below;
    const x2 = clamp(at.x - b.width / 2, area.x + MARGIN, area.x + area.width - b.width - MARGIN);
    const wanted = up ? at.y - GAP - b.height : at.y + GAP;
    const y = clamp(wanted, area.y + MARGIN, area.y + area.height - b.height - MARGIN);
    const winX = Math.round(x2 - b.left);
    const winY = Math.round(y - b.top);
    const [cx, cy] = win.getPosition();
    if (cx !== winX || cy !== winY) win.setPosition(winX, winY);
    const placed = { up, originX: at.x - winX };
    const turned = placed.up !== this.lastPlaced.up || Math.abs(placed.originX - this.lastPlaced.originX) > 1;
    this.lastPlaced = placed;
    if (turned && win.isVisible()) win.webContents.send("answer:origin", placed);
  }
  /** A dragged card whose screen went away or changed size is pulled back inside the nearest one. */
  keepOnScreen() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const [wx, wy] = win.getPosition();
    const b = this.box;
    const area = import_electron5.screen.getDisplayNearestPoint({ x: wx + b.left + b.width / 2, y: wy + b.top + b.height / 2 }).workArea;
    const x2 = clamp(wx, area.x - b.left, area.x + area.width - b.left - b.width);
    const y = clamp(wy, area.y - b.top, area.y + area.height - b.top - b.height);
    if (x2 !== wx || y !== wy) win.setPosition(Math.round(x2), Math.round(y));
  }
  create() {
    const win = new import_electron5.BrowserWindow({
      width: WIN_W,
      height: WIN_H,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      resizable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path6.join(__dirname, "preload.js"),
        contextIsolation: true,
        sandbox: true,
        // Keep short renderer transitions running while another Flow window is in front.
        backgroundThrottling: false
      }
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    this.ready = win.loadFile(path6.join(__dirname, "answer.html"));
    win.on("blur", () => {
      win.setFocusable(false);
      this.scheduleHide();
    });
    this.win = win;
    this.gate = new PointerGate({
      win: () => this.win,
      area: () => ({ x: this.box.left, y: this.box.top, width: this.box.width, height: this.box.height }),
      onChange: (inside) => this.pointer(inside)
    });
    this.gate.start();
    win.once("closed", () => {
      if(this.win===win){this.gate?.stop();this.gate=null;}
    });
    return win;
  }
};

export { WIN_W, WIN_H, GAP, MARGIN, PEEK_GRACE_MS, MAX_COPY, clamp, AnswerWindow };
