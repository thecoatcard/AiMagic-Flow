const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateScreenshot } = require('../image-validator');
const { CaptureBridgeClient, CaptureManager } = require('../capture-manager');

const ROOT = path.resolve(__dirname, '..');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aimagic-test-'));
const BRIDGE_EXE = path.join(TMP_DIR, 'capture-bridge.exe');
const TEST_WIN_EXE = path.join(TMP_DIR, 'test-window.exe');

function makeBitmap(width, height, fillFn) {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [b, g, r, a] = fillFn(x, y);
      const idx = (y * width + x) * 4;
      buf[idx] = b;
      buf[idx + 1] = g;
      buf[idx + 2] = r;
      buf[idx + 3] = a;
    }
  }
  return buf;
}

function compileTestWindowApp() {
  const cs = `
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class TestWin : Form
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    public TestWin(uint affinity, bool minimized)
    {
        Text = "AiMagicControlledTestWindow";
        Width = 360;
        Height = 240;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(80, 80);
        BackColor = Color.FromArgb(30, 41, 59);
        var lbl = new Label { Text = "Controlled Test Surface", ForeColor = Color.White, AutoSize = true, Location = new Point(24, 24) };
        Controls.Add(lbl);
        if (minimized) WindowState = FormWindowState.Minimized;
        Load += (s, e) =>
        {
            if (affinity != 0) SetWindowDisplayAffinity(Handle, affinity);
            Console.Out.WriteLine("HWND:" + Handle.ToInt64());
            Console.Out.Flush();
        };
    }

    [STAThread]
    static void Main(string[] args)
    {
        uint aff = args.Length > 0 ? uint.Parse(args[0]) : 0;
        bool min = args.Length > 1 && args[1] == "min";
        Application.EnableVisualStyles();
        Application.Run(new TestWin(aff, min));
    }
}
`;
  const csPath = path.join(TMP_DIR, 'test-window.cs');
  fs.writeFileSync(csPath, cs);
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  execFileSync(csc, ['/nologo', '/target:winexe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', `/out:${TEST_WIN_EXE}`, csPath], {
    windowsHide: true,
  });
}

function launchControlledWindow(affinity = 0, minimized = false) {
  return new Promise((resolve, reject) => {
    const args = [String(affinity), minimized ? 'min' : 'normal'];
    const proc = spawn(TEST_WIN_EXE, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('Timed out waiting for controlled test window HWND'));
    }, 5000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      out += chunk;
      const m = out.match(/HWND:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, hwnd: m[1] });
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('image-validator: detects black, blank, low-res, invalid, duplicate, and accepts dark IDE content', () => {
  assert.equal(validateScreenshot('not-a-data-url').reason, 'INVALID_DATA_URL');
  assert.equal(validateScreenshot(null).reason, 'INVALID_INPUT');

  const tiny = makeBitmap(16, 16, () => [255, 255, 255, 255]);
  assert.equal(validateScreenshot({ width: 16, height: 16, bitmap: tiny }).reason, 'RESOLUTION_TOO_LOW');

  const black = makeBitmap(128, 128, () => [0, 0, 0, 255]);
  const blackRes = validateScreenshot({ width: 128, height: 128, bitmap: black });
  assert.equal(blackRes.valid, false);
  assert.equal(blackRes.isBlackFrame, true);
  assert.equal(blackRes.reason, 'BLACK_FRAME');

  const blank = makeBitmap(128, 128, () => [200, 200, 200, 255]);
  const blankRes = validateScreenshot({ width: 128, height: 128, bitmap: blank });
  assert.equal(blankRes.valid, false);
  assert.equal(blankRes.isBlankFrame, true);
  assert.equal(blankRes.reason, 'BLANK_FRAME');

  // Naturally dark UI (e.g. dark IDE background #1e1e1e with bright text/syntax lines)
  const darkIde = makeBitmap(128, 128, (x, y) => (y % 12 < 2 && x > 10 && x < 90 ? [220, 180, 90, 255] : [30, 30, 30, 255]));
  const ideRes = validateScreenshot({ width: 128, height: 128, bitmap: darkIde });
  assert.equal(ideRes.valid, true);
  assert.equal(ideRes.reason, 'OK');
  assert.ok(ideRes.stdDev > 2);

  // Duplicate frame detection
  const dupRes = validateScreenshot({ width: 128, height: 128, bitmap: darkIde }, { previousHash: ideRes.frameHash });
  assert.equal(dupRes.valid, true);
  assert.equal(dupRes.isDuplicateFrame, true);
});

test('CaptureBridge + CaptureManager: controlled WinForms windows, protection diagnostics, recovery & shutdown', async (t) => {
  compileTestWindowApp();

  const bridge = new CaptureBridgeClient({
    csPath: path.join(ROOT, 'capture-bridge.cs'),
    exePath: BRIDGE_EXE,
    timeoutMs: 8000,
  });

  t.after(async () => {
    await bridge.shutdown();
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  });

  // 1. Ping & unknown operation
  const ping = await bridge.request('ping');
  assert.equal(ping.success, true);
  assert.ok(ping.pid > 0);

  const unknown = await bridge.request('nonexistent_op');
  assert.equal(unknown.success, false);
  assert.equal(unknown.errorCode, 'ERR_UNKNOWN_OPERATION');

  // 2. List windows
  const listResp = await bridge.request('list_windows');
  assert.equal(listResp.success, true);
  assert.ok(Array.isArray(listResp.windows));

  // 3. Controlled normal WinForms window (WDA_NONE)
  const normalWin = await launchControlledWindow(0, false);
  try {
    await new Promise((r) => setTimeout(r, 250));
    const diag = await bridge.request('diagnose', { target: { windowHandle: normalWin.hwnd } });
    assert.equal(diag.success, true);
    assert.equal(diag.diagnostics.displayAffinity, 'WDA_NONE');
    assert.equal(diag.diagnostics.protectionStatus, 'NoRestrictionDetected');

    const cap = await bridge.request('capture', {
      provider: 'PrintWindow',
      target: { windowHandle: normalWin.hwnd },
    });
    assert.equal(cap.success, true);
    assert.equal(cap.provider, 'PrintWindow');
    assert.ok(cap.imageBase64 && cap.imageBase64.length > 100);
    assert.equal(cap.diagnostics.width, diag.diagnostics.bounds.width);
    assert.equal(cap.diagnostics.height, diag.diagnostics.bounds.height);
    assert.ok(cap.diagnostics.width >= 360 && cap.diagnostics.height >= 240);
  } finally {
    normalWin.proc.kill();
  }

  // 4. Controlled protected window (WDA_EXCLUDEFROMCAPTURE = 0x11 = 17)
  const protectedWin = await launchControlledWindow(0x11, false);
  try {
    await new Promise((r) => setTimeout(r, 250));
    const diag = await bridge.request('diagnose', { target: { windowHandle: protectedWin.hwnd } });
    assert.equal(diag.success, true);
    assert.equal(diag.diagnostics.displayAffinity, 'WDA_EXCLUDEFROMCAPTURE');
    assert.equal(diag.diagnostics.protectionStatus, 'ProtectedExcludeFromCapture');

    const cap = await bridge.request('capture', {
      provider: 'PrintWindow',
      target: { windowHandle: protectedWin.hwnd },
    });
    assert.equal(cap.success, false);
    assert.equal(cap.errorCode, 'ERR_PROTECTED_CONTENT');
  } finally {
    protectedWin.proc.kill();
  }

  // 5. Controlled monitor-only protected window (WDA_MONITOR = 0x01)
  const monWin = await launchControlledWindow(0x01, false);
  try {
    await new Promise((r) => setTimeout(r, 250));
    const diag = await bridge.request('diagnose', { target: { windowHandle: monWin.hwnd } });
    assert.equal(diag.success, true);
    assert.equal(diag.diagnostics.displayAffinity, 'WDA_MONITOR');
    assert.equal(diag.diagnostics.protectionStatus, 'ProtectedMonitorOnly');
  } finally {
    monWin.proc.kill();
  }

  // 6. Controlled minimized window
  const minWin = await launchControlledWindow(0, true);
  try {
    await new Promise((r) => setTimeout(r, 250));
    const diag = await bridge.request('diagnose', { target: { windowHandle: minWin.hwnd } });
    assert.equal(diag.success, true);
    assert.equal(diag.diagnostics.minimized, true);
    assert.equal(diag.diagnostics.protectionStatus, 'MinimizedWindow');

    const cap = await bridge.request('capture', {
      provider: 'PrintWindow',
      target: { windowHandle: minWin.hwnd },
    });
    assert.equal(cap.success, false);
    assert.equal(cap.errorCode, 'ERR_MINIMIZED_WINDOW');
  } finally {
    minWin.proc.kill();
  }

  // 7. Full-screen GdiScreen capture
  const gdiCap = await bridge.request('capture', {
    provider: 'GdiScreen',
    region: { x: 0, y: 0, width: 320, height: 240 },
  });
  assert.equal(gdiCap.success, true);
  assert.equal(gdiCap.provider, 'GdiScreen');
  assert.equal(gdiCap.diagnostics.width, 320);
  assert.equal(gdiCap.diagnostics.height, 240);

  // 8. Abort signal cancellation
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => bridge.request('ping', {}, { signal: ac.signal }), /aborted/i);

  // 9. Process termination & automatic recovery on next request
  const oldPid = ping.pid;
  bridge.proc.kill();
  await new Promise((r) => setTimeout(r, 150));
  const pingAfterCrash = await bridge.request('ping');
  assert.equal(pingAfterCrash.success, true);
  assert.notEqual(pingAfterCrash.pid, oldPid);

  // 10. CaptureManager orchestration fallback (when ElectronDesktopCapturer fails, falls back to GdiScreen)
  const mockScreen = {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ id: 1, size: { width: 320, height: 240 }, bounds: { x: 0, y: 0, width: 320, height: 240 } }),
  };
  const failingElectronCapturer = {
    getSources: async () => {
      throw new Error('Simulated desktopCapturer failure');
    },
  };
  const cm = new CaptureManager({ bridge, desktopCapturer: failingElectronCapturer, screen: mockScreen });
  const fallbackRes = await cm.capture({ region: { x: 0, y: 0, width: 320, height: 240 } });
  // Note: validateScreenshot in plain Node (without Electron nativeImage) returns NO_IMAGE_DECODER,
  // so verify bridge itself returned GdiScreen or validation reported cleanly without throwing.
  assert.equal(fallbackRes.provider, 'GdiScreen');
});
