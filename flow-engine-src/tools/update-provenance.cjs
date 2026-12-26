// Rewrites provenance.json from the files under src/. Run it after you change a source file on purpose.
// Hashes ignore line endings, so a Windows checkout and a Linux checkout agree.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sha = (p) =>
  crypto.createHash('sha256').update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).digest('hex');

const files = [];
for (const dir of ['core', 'desktop']) {
  for (const f of fs.readdirSync(path.join(root, 'src', dir)).sort()) {
    const rel = `src/${dir}/${f}`;
    const head = fs.readFileSync(path.join(root, rel), 'utf8').split('\n', 3).join('\n');
    const entry = { file: rel, sha256: sha(path.join(root, rel)) };
    if (head.startsWith('// Recovered')) {
      entry.origin = 'recovered';
      entry.bundleLines = head.match(/lines (.*)\./)[1];
      if (/Seam edit/.test(head)) entry.seamEdit = 'geminiLiveConnect goes through GeminiTransport';
    } else if (head.startsWith('// Rewritten')) {
      entry.origin = 'rewritten';
    } else {
      entry.origin = 'flow-dictation';
      entry.source = (dir === 'core' ? 'packages/core/src/' : 'apps/desktop/src/') + f;
      entry.revision = ['src/core/ask.ts', 'src/core/command.ts', 'src/core/index.ts'].includes(rel)
        ? '122856ff04e1b3c9d34aab6b5f2a2e2ddb6b4d36'
        : '178520f61323bb785f54918d0403be58a55c0f55';
    }
    files.push(entry);
  }
}
for (const rel of ['src/gemini-transport.ts', 'src/key-exports.ts', 'src/flow-entry.ts', '../gateway-wire-contract.js', '../gateway-wire-contract.d.ts', '../gateway-transport.js']) {
  files.push({ file: rel, sha256: sha(path.join(root, rel)), origin: 'rewritten' });
}

const bundle = path.join(root, '..', 'flow-dist', 'flow-engine.js');
const bytes = fs.readFileSync(bundle);
fs.writeFileSync(
  path.join(root, 'provenance.json'),
  JSON.stringify(
    {
      shippedBundle: {
        path: 'flow-dist/flow-engine.js',
        bytes: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      },
      sdk: '@google/genai 1.52.0',
      flowDictationRevision: '178520f (desktop 0.0.26). The shipped bundle was built from a different revision.',
      files,
    },
    null,
    2,
  ) + '\n',
);
console.log(`provenance.json: ${files.length} files`);
