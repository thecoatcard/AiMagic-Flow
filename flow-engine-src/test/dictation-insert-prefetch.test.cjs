// The paste should not wait for the clipboard snapshot: it is taken while the model works.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

test('Inserter takes the clipboard snapshot at prepare() and reuses it for the paste', async () => {
  const reads = [];
  const fakeClipboard = {
    readText: () => { reads.push('readText'); return 'user clipboard'; },
    writeText: async () => {},
    clear: async () => {},
    write: async () => {},
  };
  const taps = [];
  const stubs = {
    electron: { clipboard: fakeClipboard, ClipboardItem: undefined },
    'uiohook-napi': {
      UiohookKey: { Ctrl: 1, V: 2, Meta: 3 },
      uIOhook: { keyTap: (...args) => taps.push(args) },
    },
  };
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    return request in stubs ? stubs[request] : originalLoad.call(this, request, ...rest);
  };
  try {
    const { build } = require('esbuild');
    const out = path.join(__dirname, '..', '.build', 'inserter-test.cjs');
    await build({
      entryPoints: [path.join(__dirname, '..', 'src', 'desktop', 'inserter.js')],
      bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['electron', 'uiohook-napi', 'koffi'], logLevel: 'silent',
    });
    const { Inserter } = require(out);
    const inserter = new Inserter();
    inserter.prepare();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const readsAtPrepare = reads.length;
    assert.ok(readsAtPrepare > 0, 'prepare() reads the clipboard');
    await inserter.insert('hello');
    assert.equal(reads.length, readsAtPrepare, 'insert() does not read the clipboard again');
    assert.equal(taps.length, 1, 'the paste key was sent once');
    clearTimeout(inserter.pending?.timer);
  } finally {
    Module._load = originalLoad;
  }
});
