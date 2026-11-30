// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 41904-41906, 41924-42034.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_electron from "electron";
import * as path3 from "node:path";
import { level } from "./level";

var MicCapture = class {
  win = null;
  loading = null;
  stopping = null;
  onChunk = null;
  /** Loudness 0..1 per 100 ms chunk, for the overlay and the Settings mic check. */
  onLevel = null;
  constructor() {
    import_electron.ipcMain.on("audio:chunk", (e2, buf) => {
      if (e2.sender !== this.win?.webContents) return;
      const chunk = Buffer.from(buf);
      this.onChunk?.(chunk);
      this.onLevel?.(level(chunk));
    });
    import_electron.session.defaultSession.setPermissionRequestHandler(
      (_wc, permission, cb) => cb(permission === "media")
    );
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
  async start(onChunk, deviceId) {
    const win = await this.window();
    this.onChunk = onChunk;
    try {
      await this.request(win, "audio:start", "audio:started", deviceId);
    } catch (error) {
      this.onChunk = null;
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }
  /** Loads the hidden audio page ahead of time so the first tone and the first recording are instant. */
  warm() {
    void this.window().catch(() => void 0);
  }
  /** Plays the start or stop tone in the hidden audio page. Fire and forget. */
  cue(kind) {
    void this.window().then((w) => w.webContents.send("audio:cue", kind)).catch(() => void 0);
  }
  /** Releases the mic. */
  stop() {
    if (this.stopping) return this.stopping;
    if (!this.onChunk) return Promise.resolve();
    const win = this.win;
    this.stopping = (win && !win.isDestroyed() ? this.request(win, "audio:stop", "audio:stopped").catch((error) => {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }) : Promise.resolve()).finally(() => {
      this.onChunk = null;
      this.stopping = null;
    });
    return this.stopping;
  }
};

export { MicCapture };
