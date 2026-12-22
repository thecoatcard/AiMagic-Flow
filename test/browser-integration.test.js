'use strict';

// Opt-in. Needs a real Chromium and playwright-core.
//   AIMAGIC_FLOW_BROWSER_IT=1 node --test test/browser-integration.test.js
// Optional: AIMAGIC_FLOW_CHROMIUM=<path to chrome.exe>. Runs headless so it works in CI-like shells.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const enabled = process.env.AIMAGIC_FLOW_BROWSER_IT === '1';
const { createPlaywrightRuntime } = require('../control/adapters/playwright-runtime');
const { createPlaywrightDriver } = require('../control/adapters/playwright-driver');
const { createBrowserAdapter } = require('../control/adapters/browser-adapter');
const { startSites } = require('./helpers/test-site');

const find = (obs, role, re) => obs.controls.find((c) => c.role === role && re.test(c.name));

test('real Chromium: find a record, fill, submit once, stay on the origin', { skip: !enabled && 'set AIMAGIC_FLOW_BROWSER_IT=1' }, async (t) => {
  const sites = await startSites();
  const rt = createPlaywrightRuntime({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'flow-it-')), headless: true });
  const st = rt.status();
  if (!st.available) { t.skip(`runtime not available: ${st.reason}`); await sites.close(); return; }
  try {
    const ctx = await rt.getContext('it-account');
    const adapter = createBrowserAdapter({ driver: createPlaywrightDriver({ context: ctx }), settleMs: 150 });
    await adapter.attach({ label: `${sites.a}/` });
    let obs = await adapter.observe();
    let res = await adapter.execute({ kind: 'click', targetRef: find(obs, 'link', /Open record 42/).ref }, { expectStateHash: obs.stateHash });
    assert.equal(res.ok, true);
    obs = await adapter.observe();
    res = await adapter.execute({ kind: 'fill', targetRef: find(obs, 'textbox', /Reference number/).ref, text: 'REF-9981' }, { expectStateHash: obs.stateHash });
    assert.equal(res.ok, true);
    obs = await adapter.observe();
    const btn = find(obs, 'button', /Submit record/);
    res = await adapter.execute({ kind: 'click', targetRef: btn.ref }, { expectStateHash: obs.stateHash });
    assert.equal(res.ok, true);
    assert.equal(sites.stats.submits.length, 1);
    assert.match(sites.stats.submits[0], /ref=REF-9981/);
    obs = await adapter.observe();
    assert.ok(find(obs, 'heading', /Saved/));

    // Leaving the site by a click is blocked while Flow acts.
    await adapter.execute({ kind: 'navigate', url: `${sites.a}/` }, { expectStateHash: obs.stateHash });
    obs = await adapter.observe();
    const hits = sites.stats.otherHits;
    res = await adapter.execute({ kind: 'click', targetRef: find(obs, 'link', /Elsewhere link/).ref }, { expectStateHash: obs.stateHash });
    assert.equal(sites.stats.otherHits, hits, 'a direct cross-origin click is blocked before any request');
    obs = await adapter.observe();
    // A server redirect cannot be intercepted by the browser. It is detected afterwards and the task pauses.
    res = await adapter.execute({ kind: 'click', targetRef: find(obs, 'link', /Bounce link/).ref }, { expectStateHash: obs.stateHash });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'target_changed');
    assert.deepEqual((await adapter.observe()).controls, []);
    await adapter.detach();
  } finally {
    await rt.closeContext();
    await sites.close();
  }
});
