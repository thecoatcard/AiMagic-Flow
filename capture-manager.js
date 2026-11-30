const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { validateScreenshot } = require('./image-validator');

class CaptureBridgeClient {
  constructor({ csPath, exePath, timeoutMs = 8000 } = {}) {
    this.csPath = csPath;
    this.exePath = exePath;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.outBuf = '';
    this.pending = new Map();
    this.disposed = false;
  }

  ensureCompiled() {
    if (!fs.existsSync(this.csPath)) return null;
    try {
      if (fs.existsSync(this.exePath)) {
        const csMtime = fs.statSync(this.csPath).mtimeMs;
        const exeMtime = fs.statSync(this.exePath).mtimeMs;
        if (exeMtime >= csMtime) return this.exePath;
      }
      const cscCandidates = [
        'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
        'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
      ];
      const csc = cscCandidates.find((p) => fs.existsSync(p));
      if (!csc) return null;

      fs.mkdirSync(path.dirname(this.exePath), { recursive: true });
      execFileSync(
        csc,
        [
          '/nologo',
          '/target:exe',
          '/optimize+',
          '/r:System.Windows.Forms.dll',
          '/r:System.Drawing.dll',
          '/r:System.Web.Extensions.dll',
          `/out:${this.exePath}`,
          this.csPath,
        ],
        { windowsHide: true, timeout: 15000 }
      );
      return fs.existsSync(this.exePath) ? this.exePath : null;
    } catch {
      return null;
    }
  }

  ensureStarted() {
    if (this.disposed) throw new Error('CaptureBridgeClient is disposed.');
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;

    const exe = this.ensureCompiled();
    if (!exe) throw new Error('Failed to compile capture-bridge.cs');

    const proc = spawn(exe, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    this.outBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      this.outBuf += chunk;
      const lines = this.outBuf.split(/\r?\n/);
      this.outBuf = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          const entry = this.pending.get(msg.requestId);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(msg.requestId);
            entry.resolve(msg);
          }
        } catch {
          // Ignore malformed stdout line
        }
      }
    });

    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = null;
      for (const [reqId, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Capture bridge exited unexpectedly (code ${code})`));
        this.pending.delete(reqId);
      }
    });

    proc.on('error', (err) => {
      if (this.proc === proc) this.proc = null;
      for (const [reqId, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
        this.pending.delete(reqId);
      }
    });
  }

  request(operation, payload = {}, { timeoutMs = this.timeoutMs, signal } = {}) {
    if (signal && signal.aborted) {
      return Promise.reject(new Error('Request aborted'));
    }

    this.ensureStarted();
    const requestId = `${operation}-${crypto.randomUUID()}`;
    const body = JSON.stringify({ requestId, operation, ...payload });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Capture bridge timeout after ${timeoutMs}ms (${operation})`));
      }, timeoutMs);

      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error('Request aborted'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.pending.set(requestId, {
        timer,
        resolve: (val) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      try {
        this.proc.stdin.write(body + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(err);
      }
    });
  }

  async shutdown() {
    this.disposed = true;
    const proc = this.proc;
    if (!proc) return;
    const exited = new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once('exit', resolve);
      setTimeout(resolve, 1500);
    });
    try {
      await this.request('shutdown', {}, { timeoutMs: 1200 });
    } catch {
      try {
        proc.kill();
      } catch {}
    }
    await exited;
    this.proc = null;
  }
}

class CaptureManager {
  constructor({ bridge, desktopCapturer, screen }) {
    this.bridge = bridge;
    this.desktopCapturer = desktopCapturer;
    this.screen = screen;
    this.lastFrameHash = null;
  }

  async listWindows() {
    return this.bridge.request('list_windows');
  }

  async diagnoseWindow(windowHandle) {
    return this.bridge.request('diagnose', { target: { windowHandle: String(windowHandle) } });
  }

  async captureWithElectron({ display } = {}) {
    const start = Date.now();
    const targetDisplay = display || this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
    const { size, id } = targetDisplay;
    const sources = await this.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(id)) || sources[0];
    if (!src) {
      return {
        success: false,
        provider: 'ElectronDesktopCapturer',
        errorCode: 'ERR_NO_DISPLAY_SOURCE',
        error: 'No screen source returned by desktopCapturer.',
        diagnostics: { protectionStatus: 'CaptureFailed', durationMs: Date.now() - start },
      };
    }

    const dataUrl = 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(82).toString('base64');
    const validation = validateScreenshot(dataUrl, { previousHash: this.lastFrameHash });
    if (validation.frameHash) this.lastFrameHash = validation.frameHash;

    return {
      success: validation.valid,
      provider: 'ElectronDesktopCapturer',
      dataUrl,
      mimeType: 'image/jpeg',
      errorCode: validation.valid ? undefined : `ERR_${validation.reason}`,
      error: validation.valid ? undefined : `Screenshot validation failed: ${validation.reason}`,
      diagnostics: {
        protectionStatus: validation.isBlackFrame
          ? 'BlackFrameDetected'
          : validation.isBlankFrame
          ? 'BlankFrameDetected'
          : 'NoRestrictionDetected',
        imageValidated: validation.valid,
        durationMs: Date.now() - start,
        displayId: String(id),
        ...validation,
      },
    };
  }

  async captureWithBridge({ provider, target, region } = {}) {
    const payload = { provider };
    if (target) payload.target = target;
    if (region) payload.region = region;

    const resp = await this.bridge.request('capture', payload);
    if (!resp.success) return resp;

    const dataUrl = `data:${resp.mimeType || 'image/jpeg'};base64,${resp.imageBase64}`;
    const validation = validateScreenshot(dataUrl, { previousHash: this.lastFrameHash });
    if (validation.frameHash) this.lastFrameHash = validation.frameHash;

    return {
      success: validation.valid,
      provider: resp.provider || provider,
      dataUrl,
      mimeType: resp.mimeType || 'image/jpeg',
      errorCode: validation.valid ? undefined : `ERR_${validation.reason}`,
      error: validation.valid ? undefined : `Screenshot validation failed: ${validation.reason}`,
      diagnostics: {
        ...(resp.diagnostics || {}),
        ...validation,
        imageValidated: validation.valid,
      },
    };
  }

  /**
   * Provider-based capture orchestrator:
   * - For targeted windows: inspects display affinity/visibility first, then tries PrintWindow -> GdiWindow.
   * - For full-screen capture: tries ElectronDesktopCapturer -> Native GdiScreen fallback.
   */
  async capture({ target, region, hideOverlays, restoreOverlays } = {}) {
    if (hideOverlays) await hideOverlays();
    try {
      if (target && target.windowHandle) {
        const diagResp = await this.diagnoseWindow(target.windowHandle);
        const diag = diagResp.diagnostics || {};
        if (!diagResp.success || !diag.exists) {
          return {
            success: false,
            errorCode: 'ERR_INVALID_WINDOW',
            error: 'Target window no longer exists.',
            diagnostics: diag,
          };
        }
        if (
          diag.protectionStatus === 'ProtectedExcludeFromCapture' ||
          diag.protectionStatus === 'ProtectedMonitorOnly'
        ) {
          return {
            success: false,
            errorCode: 'ERR_PROTECTED_CONTENT',
            error: `Window is protected by Windows (${diag.displayAffinity}) and cannot be captured.`,
            diagnostics: diag,
          };
        }
        if (diag.protectionStatus === 'MinimizedWindow') {
          return {
            success: false,
            errorCode: 'ERR_MINIMIZED_WINDOW',
            error: 'Target window is minimized.',
            diagnostics: diag,
          };
        }

        for (const provider of ['PrintWindow', 'GdiWindow']) {
          try {
            const res = await this.captureWithBridge({ provider, target });
            if (res.success) return res;
          } catch {}
        }
        return {
          success: false,
          errorCode: 'ERR_CAPTURE_FAILED',
          error: 'All window capture providers failed.',
          diagnostics: diag,
        };
      }

      // Full-screen capture: ElectronDesktopCapturer primary, Native GdiScreen fallback
      let lastRes = null;
      try {
        lastRes = await this.captureWithElectron();
        if (lastRes.success) return lastRes;
      } catch (err) {
        lastRes = {
          success: false,
          provider: 'ElectronDesktopCapturer',
          errorCode: 'ERR_CAPTURE_FAILED',
          error: err.message,
        };
      }

      try {
        const targetDisplay = this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());
        const b = targetDisplay.bounds;
        const gdiRes = await this.captureWithBridge({
          provider: 'GdiScreen',
          region: region || { x: b.x, y: b.y, width: b.width, height: b.height },
        });
        if (gdiRes.success) return gdiRes;
        return gdiRes;
      } catch (err) {
        return lastRes || {
          success: false,
          provider: 'GdiScreen',
          errorCode: 'ERR_CAPTURE_FAILED',
          error: err.message,
        };
      }
    } finally {
      if (restoreOverlays) await restoreOverlays();
    }
  }
}

module.exports = {
  CaptureBridgeClient,
  CaptureManager,
};
