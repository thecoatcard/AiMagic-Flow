// Runs the project's existing voice pipeline tests (test/voice-pipeline.test.js) against the rebuilt engine instead of
// the shipped one. The tests load flow-dist/flow-engine.js by relative path, so they run from a scratch copy of the
// layout. Only the rebuilt engine is executed here. The shipped bundle is only copied as a static file source.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const flowDist = path.join(root, '..', 'flow-dist');
const scratch = path.join(root, '.build', 'parity');

test('existing voice pipeline tests pass against the rebuilt engine', () => {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(path.join(scratch, 'flow-dist'), { recursive: true });
  fs.mkdirSync(path.join(scratch, 'test'), { recursive: true });
  for (const f of fs.readdirSync(flowDist)) {
    if (f === 'flow-engine.js') continue;
    fs.copyFileSync(path.join(flowDist, f), path.join(scratch, 'flow-dist', f));
  }
  fs.copyFileSync(path.join(root, '..', 'test', 'voice-pipeline.test.js'), path.join(scratch, 'test', 'voice-pipeline.test.js'));
  execFileSync(process.execPath, [path.join(root, 'build.mjs'), path.join(scratch, 'flow-dist', 'flow-engine.js')], {
    cwd: root,
    stdio: 'pipe',
  });
  // The runner marks child processes of a test run; drop that so the inner run reports normally.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--test'], { cwd: scratch, env, encoding: 'utf8', timeout: 120000 });
  assert.match(out, /# fail 0|ℹ fail 0/);
  assert.match(out, /(# pass|ℹ pass) 11/);
});
