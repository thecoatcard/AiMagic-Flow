// Builds the engine into a scratch file and checks that its public surface matches the shipped bundle.
// The shipped bundle is only read as text here. It is never executed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const shipped = fs.readFileSync(path.join(root, '..', 'flow-dist', 'flow-engine.js'), 'utf8');
const entryStart = Math.max(shipped.lastIndexOf('// flow/apps/desktop/src/flow-entry.ts'), shipped.lastIndexOf('// src/flow-entry.ts'));
const entry = shipped.slice(entryStart);

test('the shipped bundle still has the entry marker this source tree reproduces', () => {
  assert.ok(entryStart > 0);
  assert.match(entry, /function startFlowEngine\(opts = \{\}\)/);
});

test('rebuilt engine exposes the same exports, members and IPC channels as the shipped one', () => {
  const out = path.join(root, '.build', 'smoke', 'flow-engine.js');
  execFileSync(process.execPath, [path.join(root, 'build.mjs'), out], { cwd: root, stdio: 'pipe' });
  const raw = execFileSync(process.execPath, [path.join(root, 'test-support', 'smoke-child.cjs'), out], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  });
  const got = JSON.parse(raw);

  const shippedMembers = [...entry.slice(entry.lastIndexOf('    openSettings,')).matchAll(/^ {4}(\w+)[,:]/gm)].map((m) => m[1]);
  const shippedChannels = [...entry.matchAll(/ipcMain\.handle\(\s*"([^"]+)"/g)].map((m) => m[1]);

  assert.deepEqual(got.exports, ['startFlowEngine']);
  assert.deepEqual(got.members, shippedMembers);
  assert.deepEqual(got.channels, shippedChannels);
  assert.equal(got.hasKey, false);
  assert.equal(got.model, got.models.cleanup);
});

test('members that main.js calls on the engine all exist', () => {
  const main = fs.readFileSync(path.join(root, '..', 'main.js'), 'utf8');
  const used = new Set([...main.matchAll(/flowEngine\.(\w+)\(/g)].map((m) => m[1]));
  const built = fs.readFileSync(path.join(root, '.build', 'smoke', 'flow-engine.js'), 'utf8');
  const members = [...built.slice(built.lastIndexOf('    openSettings,')).matchAll(/^ {4}(\w+)[,:]/gm)].map((m) => m[1]);
  assert.ok(used.size > 0);
  for (const name of used) assert.ok(members.includes(name), `main.js uses flowEngine.${name}`);
});

test('provenance.json matches the files in this tree', () => {
  const prov = JSON.parse(fs.readFileSync(path.join(root, 'provenance.json'), 'utf8'));
  const norm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  const sha = (p) => crypto.createHash('sha256').update(norm(p)).digest('hex');
  const listed = new Set(prov.files.map((f) => f.file));
  for (const dir of ['core', 'desktop']) {
    for (const f of fs.readdirSync(path.join(root, 'src', dir))) assert.ok(listed.has(`src/${dir}/${f}`), `unlisted src/${dir}/${f}`);
  }
  for (const f of prov.files) {
    assert.equal(sha(path.join(root, f.file)), f.sha256, `${f.file} changed, update provenance.json`);
  }
});

// Copies must stay identical to the sibling project. The sibling is a live project, so a file it has changed
// but not yet committed is skipped (its work in progress is not a reference). Line endings are ignored.
test('copied files match flow-dictation where that project has them committed', (t) => {
  const prov = JSON.parse(fs.readFileSync(path.join(root, 'provenance.json'), 'utf8'));
  const sibling = path.join(root, '..', '..', 'flow-dictation');
  if (!fs.existsSync(sibling)) return t.skip('flow-dictation is not next to this project');
  const isDirty = (rel) => {
    try {
      return execFileSync('git', ['status', '--porcelain', '--', rel], { cwd: sibling, encoding: 'utf8' }).trim() !== '';
    } catch {
      return true;
    }
  };
  const norm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  const sha = (p) => crypto.createHash('sha256').update(norm(p)).digest('hex');
  for (const f of prov.files) {
    if (f.origin !== 'flow-dictation') continue;
    const src = path.join(sibling, f.source);
    if (!fs.existsSync(src)) continue;
    if (isDirty(f.source)) {
      t.diagnostic(`skipped ${f.source}: uncommitted changes in flow-dictation`);
      continue;
    }
    assert.equal(sha(src), f.sha256, `${f.file} differs from flow-dictation/${f.source}`);
  }
});
