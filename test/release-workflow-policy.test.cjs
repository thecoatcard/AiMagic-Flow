'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { load } = require('js-yaml');
const source = readFileSync(join(__dirname, '../.github/workflows/release.yml'), 'utf8');
const workflow = () => load(source);

function verifyPolicy(doc) {
  assert.deepEqual(Object.keys(doc.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(doc.on.push, { branches: ['release/v*'] });
  assert.equal(doc.on.workflow_dispatch, null);
  assert.deepEqual(doc.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(doc.jobs).sort(), ['promotion-disabled', 'verify']);
  const job = doc.jobs.verify;
  assert.equal(job.if, "github.event_name == 'push'");
  assert.deepEqual(job.permissions, { contents: 'read' });
  assert.equal(job['runs-on'], 'windows-latest');
  assert.equal(job.environment, undefined);
  const steps = job.steps;
  assert.deepEqual(steps.map(step => step.uses).filter(Boolean), ['actions/checkout@v4', 'actions/setup-node@v4', 'actions/upload-artifact@v4']);
  const checkout = steps[0];
  assert.deepEqual(checkout.with, { 'persist-credentials': false });
  assert.deepEqual(steps[1].with, { 'node-version': 24, cache: 'npm' });
  const run = steps.map(step => step.run).filter(Boolean);
  const expected = ['npm ci', 'node scripts/verify-windows-paste.cjs', 'npm test -- --test-concurrency=1', 'npm run build:win -- --x64 --publish never', 'node scripts/verify-windows-candidate.cjs', 'node scripts/verify-windows-installed-upgrade.cjs', 'node scripts/verify-windows-installed-upgrade.cjs'];
  assert.deepEqual(run.slice(1), expected);
  assert.match(run[0], /\^\\d\+\\\.\\d\+\\\.\\d\+\$/);
  assert.match(run[0], /GITHUB_REF_NAME -cne/);
  assert.match(run[0], /GITHUB_OUTPUT/);
  assert.equal(steps.find(step => step.id === 'version')?.run, run[0]);
  assert.deepEqual(steps.at(-2).env, { AIMAGIC_UPGRADE_BASELINE: '1.0.28' });
  const upload = steps.at(-1);
  assert.equal(upload.uses, 'actions/upload-artifact@v4');
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.deepEqual(upload.with.path.trim().split('\n'), [
    'dist/AiMagic-Flow-Setup-${{ steps.version.outputs.version }}-x64.exe',
    'dist/AiMagic-Flow-Setup-${{ steps.version.outputs.version }}-x64.exe.blockmap',
    'dist/latest.yml',
  ]);
  const promotion = doc.jobs['promotion-disabled'];
  assert.equal(promotion.if, "github.event_name == 'workflow_dispatch'");
  assert.deepEqual(promotion.permissions, {});
  assert.equal(promotion.steps.length, 1);
  assert.equal(promotion.steps[0].uses, undefined);
  assert.match(promotion.steps[0].run, /^throw "Official promotion is disabled[^"\r\n]*"\s*$/);
  assert.equal(promotion.environment, undefined);
  assert.equal(doc.env, undefined);
  assert.equal(job.env, undefined);
  assert.equal(promotion.env, undefined);
  const all = JSON.stringify(doc);
  assert.doesNotMatch(all, /github\.token|secrets\.|GH_TOKEN|GITHUB_TOKEN|gh\s+release|contents\":\"write|publish\s+(?:always|onTag|onTagOrDraft)|softprops\//i);
  for (const step of [...steps, ...promotion.steps]) {
    assert.equal(step['continue-on-error'], undefined);
    assert.equal(step.if, undefined);
    if (step !== steps.at(-2)) assert.equal(step.env, undefined);
  }
}

test('actual release workflow has no promotion, separately verifies the candidate and fails manual promotion closed', () => {
  verifyPolicy(workflow());
});

test('release verification rejects publication permissions, credential persistence, secret injection and publish operations', () => {
  for (const mutate of [
    doc => { doc.permissions.contents = 'write'; },
    doc => { doc.jobs.verify.permissions.contents = 'write'; },
    doc => { doc.jobs.verify.steps[0].with['persist-credentials'] = true; },
    doc => { doc.jobs.verify.env = { GH_TOKEN: '${{ github.token }}' }; },
    doc => { doc.jobs.verify.steps.push({ run: 'gh release create v1.0.0' }); },
    doc => { doc.jobs.verify.steps.find(step => step.run?.startsWith('npm run build:win')).run = 'npm run build:win -- --x64 --publish always'; },
    doc => { doc.jobs.verify.steps.at(-1).with.path = 'dist/*.exe'; },
    doc => { doc.jobs.verify.steps.splice(-1, 0, { uses: 'softprops/action-gh-release@v2' }); },
  ]) {
    const doc = workflow();
    verifyPolicy(doc);
    mutate(doc);
    assert.throws(() => verifyPolicy(doc));
  }
});

test('manual promotion cannot be changed into a publisher, dispatch cannot select verification, and failed tests cannot upload', () => {
  for (const mutate of [
    doc => { doc.jobs['promotion-disabled'].steps[0].run = 'exit 0'; },
    doc => { doc.jobs['promotion-disabled'].steps.push({ uses: 'actions/checkout@v4' }); },
    doc => { doc.jobs['promotion-disabled'].permissions = { contents: 'write' }; },
    doc => { doc.jobs['promotion-disabled'].if = 'true'; },
    doc => { doc.jobs.verify.if = 'true'; },
    doc => { doc.jobs.verify.steps[5]['continue-on-error'] = true; },
    doc => { doc.jobs.verify.steps.at(-1).if = 'always()'; },
    doc => { const steps = doc.jobs.verify.steps; steps.splice(-3, 0, steps.pop()); },
  ]) {
    const doc = workflow();
    verifyPolicy(doc);
    mutate(doc);
    assert.throws(() => verifyPolicy(doc));
  }
});
