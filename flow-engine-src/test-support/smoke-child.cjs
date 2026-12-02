// Child process for the entry smoke test. Starts the rebuilt engine against a fake Electron and fake uiohook,
// prints what the engine exposes, and exits. No network, no real Electron, no Gemini call.
const Module = require('node:module');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const enginePath = process.argv[2];
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-smoke-'));
process.env.GEMINI_API_KEY = '';

const channels = [];
// A permissive stand-in: any property is another stand-in, any call returns one, numbers coerce to 0.
const loose = () =>
  new Proxy(function () {}, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : loose()),
    apply: () => loose(),
    construct: () => loose(),
  });

const electron = {
  ...{
    app: {
      getPath: () => userData,
      isPackaged: false,
      getLoginItemSettings: () => ({ openAtLogin: false }),
      setLoginItemSettings() {},
    },
    ipcMain: { handle: (ch) => channels.push(ch), on() {}, removeHandler() {} },
    nativeTheme: { shouldUseDarkColors: false },
    powerMonitor: { on() {} },
    screen: { on() {}, getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }) },
    clipboard: { writeText() {} },
    dialog: {},
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: class {
      constructor() {
        return loose();
      }
    },
  },
  // Named exports the engine modules import. A plain object, so esbuild interop can enumerate them.
  session: loose(),
  shell: loose(),
  systemPreferences: loose(),
  desktopCapturer: loose(),
  globalShortcut: loose(),
};

const uiohook = {
  UiohookKey: { CtrlRight: 3613, AltRight: 3640, ShiftRight: 54, F23: 100, F8: 66, F9: 67, F10: 68, F11: 87, F12: 88 },
  uIOhook: { on() {}, start() {}, stop() {} },
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  if (request === 'uiohook-napi') return uiohook;
  return origLoad.call(this, request, ...rest);
};

const mod = require(enginePath);
const engine = mod.startFlowEngine();
const out = {
  exports: Object.keys(mod).filter((k) => k !== '__esModule'),
  members: Object.keys(engine),
  channels,
  signedIn: engine.isSignedIn(),
};
engine.stop();
fs.rmSync(userData, { recursive: true, force: true });
process.stdout.write(JSON.stringify(out));
process.exit(0);
