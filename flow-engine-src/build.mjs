// Builds src/flow-entry.ts into a scratch file (default .build/flow-engine.js) and a module list next to it.
// It never writes into flow-dist: the shipped bundle stays the rollback artifact until this build is accepted.
// Dependencies resolve from AiMagic-Flow/node_modules (run `npm ci` there first). The SDK must be 1.52.0,
// the version embedded in the shipped bundle, so the output stays comparable.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const PINNED_SDK = '1.52.0';

// The package does not export ./package.json, so walk up from its entry file.
function packageVersion(name) {
  let dir = path.dirname(require.resolve(name));
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === name) return pkg.version;
    } catch {
      // keep walking up
    }
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`package.json of ${name} not found`);
    dir = up;
  }
}
const sdk = packageVersion('@google/genai');
if (sdk !== PINNED_SDK) {
  console.error(`@google/genai ${sdk} is installed, this build needs ${PINNED_SDK}.`);
  process.exit(1);
}

const outfile = path.resolve(here, process.argv[2] ?? '.build/flow-engine.js');
if (path.relative(path.join(here, '..', 'flow-dist'), outfile).split(path.sep)[0] !== '..') {
  console.error('Refusing to write into flow-dist. Pick a scratch path.');
  process.exit(1);
}

const result = await build({
  absWorkingDir: here,
  entryPoints: [path.join(here, 'src/flow-entry.ts')],
  outfile,
  bundle: true,
  // Local candidate worktrees may share pinned dependencies by junction. Keep their
  // logical paths so generated source labels stay reproducible.
  preserveSymlinks: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: false,
  metafile: true,
  external: ['electron', 'uiohook-napi', 'koffi', 'active-win', 'supports-color'],
  alias: { '@flow/core': path.join(here, 'src/core/index.ts') },
  logLevel: 'warning',
  // Written with node's fs: esbuild's own file writes fail with "Access is denied" on some Windows setups.
  write: false,
});
mkdirSync(path.dirname(outfile), { recursive: true });
for (const f of result.outputFiles) writeFileSync(f.path, f.contents);
writeFileSync(`${outfile}.meta.json`, JSON.stringify(Object.keys(result.metafile.inputs), null, 2));
console.log(`built ${path.relative(process.cwd(), outfile)} with @google/genai ${sdk}`);
