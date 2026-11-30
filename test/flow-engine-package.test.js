const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const enginePath = 'flow-dist/flow-engine.js';

test('the packaged app includes the Flow engine required by its entry point', () => {
  const pkg = require('../package.json');
  const engine = path.join(root, enginePath);
  assert.ok(fs.statSync(engine).isFile(), `${enginePath} must exist before packaging`);
  assert.ok(fs.statSync(engine).size > 0, `${enginePath} must not be empty`);

  const entry = fs.readFileSync(path.join(root, pkg.main), 'utf8');
  assert.match(entry, /require\(['"]\.\/flow-dist\/flow-engine['"]\)/);

  // With only exclusion patterns, electron-builder includes the project files
  // by default. Fail if that rule or the engine's inclusion changes.
  const files = pkg.build.files;
  assert.ok(Array.isArray(files) && files.length > 0);
  assert.ok(files.every((pattern) => typeof pattern === 'string' && pattern.startsWith('!')));
  for (const pattern of files) {
    assert.equal(path.matchesGlob(enginePath, pattern.slice(1)), false,
      `${enginePath} is excluded by build.files pattern ${pattern}`);
  }
});
