// Compiles one TypeScript or recovered module of flow-engine-src into a temp CommonJS file and requires it.
// Native modules and the SDK stay external, so tests never touch Electron or the network.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
let dir;
fs.mkdirSync(path.join(root, '.build'), { recursive: true });
process.on('exit', () => dir && fs.rmSync(dir, { recursive: true, force: true }));

function load(rel, { external = ['electron', 'uiohook-napi', 'koffi', 'active-win', '@google/genai'] } = {}) {
  // Inside the project so the external packages resolve from AiMagic-Flow/node_modules.
  dir ??= fs.mkdtempSync(path.join(root, '.build', 'test-'));
  const outfile = path.join(dir, rel.replace(/[\\/]/g, '_') + '.cjs');
  esbuild.buildSync({
    entryPoints: [path.join(root, rel)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external,
    alias: { '@flow/core': path.join(root, 'src/core/index.ts') },
    logLevel: 'silent',
  });
  return require(outfile);
}

module.exports = { load, root };
