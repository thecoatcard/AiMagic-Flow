'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const test17 = JSON.parse(fs.readFileSync(path.join(repoRoot, 'electron-builder.test17.json'), 'utf8'));
const signScriptPath = path.join(repoRoot, 'scripts', 'test17-sign-intent.ps1');
const signScriptSource = fs.readFileSync(signScriptPath, 'utf8');

function runSignScript(args) {
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', signScriptPath, ...args],
    { encoding: 'utf8', windowsHide: true }
  );
}

test('electron-builder.test17.json pins exact Test17 identity and does not collide with prod', () => {
  assert.equal(test17.appId, 'com.aimagicflow.desktop.test17');
  assert.equal(test17.productName, 'AiMagic Flow Test17');
  assert.equal(test17.artifactName, 'AiMagic-Flow-Setup-${version}-${arch}-Test17.${ext}');
  assert.equal(test17.win.artifactName, 'AiMagic-Flow-Setup-${version}-${arch}-Test17.${ext}');
  assert.equal(test17.nsis.guid, 'd8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17');
  assert.equal(test17.nsis.shortcutName, 'AiMagic Flow Test17');
  assert.equal(test17.publish, null);
  assert.equal(test17.win.signExecutable, false);
  assert.equal(test17.directories.output, 'dist/test17');
  assert.equal(test17.nsis.perMachine, true);
  assert.equal(test17.nsis.allowToChangeInstallationDirectory, false);
  assert.equal(test17.nsis.runAfterFinish, false);
  assert.equal(test17.nsis.deleteAppDataOnUninstall, false);
  assert.equal(test17.nsis.createDesktopShortcut, false);
  assert.equal(test17.nsis.createStartMenuShortcut, false);

  // Non-collision with standard production package.json build config
  assert.notEqual(test17.appId, pkg.build.appId);
  assert.notEqual(test17.productName, pkg.build.productName);
  assert.notEqual(test17.artifactName, pkg.build.artifactName);
  assert.ok(pkg.build.publish && pkg.build.publish.provider === 'github');
});

test('package.json defines non-elevated build:win:test17 with --publish never and preserves prod build:win', () => {
  assert.equal(typeof pkg.scripts['build:win:test17'], 'string');
  assert.match(pkg.scripts['build:win:test17'], /electron-builder --config electron-builder\.test17\.json --win nsis --publish never/);
  assert.equal(
    pkg.scripts['build:win'],
    'npm run build:renderer && node scripts/prepare-browser-runtime.js && electron-builder --win nsis'
  );
});

test('scripts/test17-sign-intent.ps1 distinguishes detached Ed25519 from Authenticode and stays fail-closed', () => {
  assert.match(signScriptSource, /separate from Windows Authenticode/i);
  assert.match(signScriptSource, /ConfirmEpochAdvance/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test17-preflight-'));
  const payload = path.join(tmpDir, 'payload.json');
  const output = path.join(tmpDir, 'sig.json');
  fs.writeFileSync(payload, '{}', 'utf8');

  try {
    const validArgs = [
      '-Kind', 'build-intent',
      '-OwnerSid', 'S-1-5-21-1000-2000-3000-1001',
      '-ExpectedAnchorFingerprint', '1e8e5281f2929911ebbea7091ecc3c74ddbde1c25381c3c48f93bc77a12e71ff',
      '-PayloadPath', payload,
      '-OutputPath', output
    ];

    // Refuses without -ConfirmEpochAdvance
    const noConfirm = runSignScript(validArgs);
    assert.notEqual(noConfirm.status, 0);
    assert.match(noConfirm.stderr, /ConfirmEpochAdvance/);

    // Refuses invalid OwnerSid
    const badSid = runSignScript([
      '-Kind', 'build-intent',
      '-OwnerSid', 'not-a-sid',
      '-ExpectedAnchorFingerprint', '1e8e5281f2929911ebbea7091ecc3c74ddbde1c25381c3c48f93bc77a12e71ff',
      '-PayloadPath', payload,
      '-OutputPath', output,
      '-ConfirmEpochAdvance'
    ]);
    assert.notEqual(badSid.status, 0);
    assert.match(badSid.stderr, /OwnerSid/);

    // Refuses invalid ExpectedAnchorFingerprint
    const badFp = runSignScript([
      '-Kind', 'build-intent',
      '-OwnerSid', 'S-1-5-21-1000-2000-3000-1001',
      '-ExpectedAnchorFingerprint', 'BAD',
      '-PayloadPath', payload,
      '-OutputPath', output,
      '-ConfirmEpochAdvance'
    ]);
    assert.notEqual(badFp.status, 0);
    assert.match(badFp.stderr, /ExpectedAnchorFingerprint/);

    // Still refuses even with all valid inputs (skeleton only)
    const skeleton = runSignScript([...validArgs, '-ConfirmEpochAdvance']);
    assert.notEqual(skeleton.status, 0);
    assert.match(skeleton.stderr, /Skeleton only/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
