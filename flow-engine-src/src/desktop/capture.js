// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 41904-41906, 41924-42034.
// Flow serializes microphone ownership across dictation, chat and device checks.
// @ts-nocheck
import * as import_electron from "electron";
import * as path3 from "node:path";
import { level } from "./level";

var MicCapture = class {
  win = null;
  loading = null;
  starting = null;
  queuedStart = null;
  stopping = null;
  failure = null;
  onError = null;
  onChunk = null;
  /** Loudness 0..1 per chunk, for the overlay and the Settings mic check. */
  onLevel = null;
  /** Live Voice playback has played everything it was given. */
  onPlaybackIdle = null;
  playbackEpoch = 0;
  lastIdleEpoch = -1;
  constructor() {
    import_electron.ipcMain.on("audio:chunk", (e2, buf) => {
      if (!this.onChunk || this.failure || e2.sender !== this.win?.webContents) return;
      if (!(buf instanceof ArrayBuffer) || !buf.byteLength || buf.byteLength % 2) {
        this.interrupted(new Error("Invalid microphone audio frame"));
        return;
      }
      const chunk = Buffer.from(buf);
      try {
        this.onChunk(chunk);
      } catch (error) {
        this.interrupted(error);
        return;
      }
      try { this.onLevel?.(level(chunk)); } catch { /* A closed meter must not interrupt dictation. */ }
    });
    import_electron.ipcMain.on("audio:idle", (event, epoch) => {
      if (event.sender !== this.win?.webContents || !Number.isSafeInteger(epoch) || epoch !== this.playbackEpoch || epoch === this.lastIdleEpoch) return;
      this.lastIdleEpoch = epoch;
      this.onPlaybackIdle?.();
    });
    import_electron.ipcMain.on("audio:failed", (event, channel, message) => {
      if (channel === "audio:stream" && event.sender === this.win?.webContents)
        this.interrupted(new Error(message || "Microphone disconnected"));
    });
    import_electron.session.defaultSession.setPermissionRequestHandler(
      (wc, permission, cb, details) => cb(permission === "media" && wc === this.win?.webContents && !details?.mediaTypes?.includes("video"))
    );
  }
  interrupted(error) {
    if (!this.onChunk || this.failure) return;
    this.failure = error;
    // Start/stop failures go through the command promise. Only notify the
    // owner directly when no command is waiting for a response.
    if (!this.starting && !this.stopping) this.onError?.(error);
  }
  async window() {
    if (this.loading) return this.loading;
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new import_electron.BrowserWindow({
      show: false,
      webPreferences: {
        preload: path3.join(__dirname, "preload.js"),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    this.win = win;
    win.webContents.once("destroyed", () => {
      if (this.win === win) {
        this.win = null;
        this.interrupted(new Error("Audio renderer unavailable"));
      }
    });
    win.webContents.once("render-process-gone", () => {
      if (!win.isDestroyed()) win.destroy();
    });
    this.loading = win.loadFile(path3.join(__dirname, "audio.html")).then(() => win, (error) => {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }).finally(() => this.loading = null);
    return this.loading;
  }
  request(win, command, channel, ...args) {
    const contents = win.webContents;
    const ipc = import_electron.ipcMain;
    return new Promise((resolve2, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer);
        ipc.removeListener(channel, received);
        ipc.removeListener("audio:failed", failed);
        contents.removeListener("destroyed", lost);
        if (error) reject(error);
        else resolve2(value);
      };
      const received = (event, value) => {
        if (event.sender === contents) finish(null, value);
      };
      const failed = (event, failedChannel, message) => {
        if (event.sender === contents && failedChannel === channel) finish(new Error(message || "Microphone unavailable"));
      };
      const lost = () => finish(new Error("Audio renderer unavailable"));
      const timer = setTimeout(() => finish(new Error("Microphone request timed out")), 5e3);
      ipc.on(channel, received);
      ipc.on("audio:failed", failed);
      contents.once("destroyed", lost);
      try {
        contents.send(command, ...args);
      } catch {
        lost();
      }
    });
  }
  /** Input devices as the renderer sees them. Briefly opens the mic so labels are populated. */
  async listDevices() {
    const win = await this.window();
    return this.request(win, "audio:list", "audio:devices");
  }
  /** Resolves once the mic is live; rejects with the renderer's error (e.g. permission denied). */
  start(onChunk, deviceId) {
    if (this.queuedStart) return Promise.reject(new Error("Microphone already in use"));
    if (this.stopping) {
      this.queuedStart = this.stopping.catch(() => {}).finally(() => { this.queuedStart = null; })
        .then(() => this.start(onChunk, deviceId));
      return this.queuedStart;
    }
    if (this.starting || this.onChunk) return Promise.reject(new Error("Microphone already in use"));
    this.failure = null;
    this.onChunk = onChunk;
    this.starting = this.window().then(async (win) => {
      await this.request(win, "audio:start", "audio:started", deviceId);
      if (this.failure) throw this.failure;
    }).catch((error) => {
      this.onChunk = null;
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
      throw error;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }
  /** Loads the hidden audio page without opening an input device. */
  warm() {
    void this.window().catch(() => void 0);
  }
  /** Live Voice: queues 24 kHz PCM16 mono audio in the hidden audio page. Fire and forget. */
  play(pcm) {
    const win = this.win;
    if (!win || win.isDestroyed() || !pcm?.length) return;
    // A copy with its own buffer, so the page never sees a slice of a larger pooled buffer.
    const copy = new Uint8Array(pcm.length);
    copy.set(pcm);
    const epoch = ++this.playbackEpoch;
    try { win.webContents.send("audio:play", copy.buffer, epoch); } catch { /* the page is gone */ }
  }
  /** Live Voice: stops playback at once and drops everything queued. Fire and forget. */
  flush() {
    ++this.playbackEpoch;
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send("audio:flush"); } catch { /* the page is gone */ }
  }
  /** Live Voice: turns the microphone track off or on without releasing it. */
  setMuted(muted) {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send("audio:mute", muted === true); } catch { /* the page is gone */ }
  }
  /** Plays the start or stop tone in the hidden audio page. Fire and forget. */
  cue(kind) {
    void this.window().then((w) => w.webContents.send("audio:cue", kind)).catch(() => void 0);
  }
  /** Releases the mic. */
  stop() {
    ++this.playbackEpoch;
    if (this.queuedStart) return this.queuedStart.then(() => this.stop());
    if (this.stopping) return this.stopping;
    if (!this.starting && !this.onChunk) return Promise.resolve();
    this.stopping = Promise.resolve(this.starting).then(async () => {
      const win = this.win;
      if (!win || win.isDestroyed()) throw this.failure ?? new Error("Audio renderer unavailable");
      await this.request(win, "audio:stop", "audio:stopped");
      if (this.failure) throw this.failure;
    }).catch((error) => {
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
      throw error;
    }).finally(() => {
      this.onChunk = null;
      this.failure = null;
      this.stopping = null;
    });
    return this.stopping;
  }
};

export { MicCapture };
