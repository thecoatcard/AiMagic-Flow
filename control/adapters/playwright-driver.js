'use strict';

// Driver for the dedicated Flow browser. Uses the shared page agent (browser-extension/page-agent.js)
// so refs resolve the same way in both browser modes. Real input goes through Playwright element actions.

const fs = require('node:fs');
const path = require('node:path');
const { originOf } = require('../proposer');

const AGENT_SOURCE = () => fs.readFileSync(path.join(__dirname, '..', '..', 'browser-extension', 'page-agent.js'), 'utf8');
const lostError = () => Object.assign(new Error('lost'), { code: 'lost' });

function toPlaywrightKey(spec) {
  return String(spec).split('+').map((p) => (p === 'Ctrl' ? 'Control' : p === 'Space' ? ' ' : p)).join('+');
}

function createPlaywrightDriver({ context, agentSource = AGENT_SOURCE } = {}) {
  let page = null;
  let closed = false;
  let origin = null;
  let enforce = false; // On only while Flow acts. During user takeover (SSO, login) navigation is free.
  const lostCbs = [];
  const src = agentSource();

  const fireLost = (reason) => { if (closed) return; closed = true; for (const cb of [...lostCbs]) { try { cb(reason); } catch {} } };
  const alive = () => { if (closed || !page || page.isClosed()) throw lostError(); };

  async function evalPage(fn, arg) {
    for (let attempt = 0; ; attempt += 1) {
      alive();
      try {
        await page.evaluate(src);
        return await page.evaluate(fn, arg);
      } catch (err) {
        if (page.isClosed()) throw lostError();
        if (attempt >= 2) throw err;
        await page.waitForLoadState('domcontentloaded').catch(() => {});
      }
    }
  }

  async function find(loc) {
    alive();
    await page.evaluate(src);
    const handle = await page.evaluateHandle(([r, n, i]) => globalThis.__flowAgent.find(r, n, i), [loc.role, loc.name, loc.nth]);
    const el = handle.asElement();
    if (!el) throw Object.assign(new Error('target_not_found'), { code: 'target_not_found' });
    return el;
  }

  return {
    async open(target = {}) {
      page = await context.newPage();
      page.on('close', () => fireLost('tab_closed'));
      context.on('close', () => fireLost('browser_closed'));
      // Hard scope while Flow acts: main-frame navigations to another origin are blocked.
      await page.route('**/*', (route) => {
        const req = route.request();
        if (enforce && origin && req.isNavigationRequest() && req.frame() === page.mainFrame() && originOf(req.url()) !== origin
            && /^https?:/.test(req.url())) {
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      const start = typeof target.label === 'string' && originOf(target.label) ? target.label : '';
      if (start) {
        await page.goto(start, { waitUntil: 'domcontentloaded' }).catch(() => {});
        origin = originOf(page.url());
      }
      return { targetId: `flow-page-${Date.now().toString(36)}`, label: start ? new URL(start).host : 'Flow browser' };
    },

    async snapshot() {
      const snap = await evalPage(() => globalThis.__flowAgent.snapshot());
      if (!origin) origin = originOf(snap.url);
      return snap;
    },

    async perform(action, loc) {
      alive();
      enforce = true;
      try {
        await doPerform(action, loc);
      } finally {
        enforce = false;
        // A blocked cross-origin navigation leaves an error page. Go back so the authorized page stays usable.
        if (!closed && !page.isClosed() && page.url().startsWith('chrome-error:')) await page.goBack().catch(() => {});
      }
    },

    async close() {
      closed = true;
      try { if (page && !page.isClosed()) await page.close(); } catch {}
    },

    onLost(cb) {
      lostCbs.push(cb);
      return () => { const i = lostCbs.indexOf(cb); if (i >= 0) lostCbs.splice(i, 1); };
    },
  };

  async function doPerform(action, loc) {
    {
      switch (action.kind) {
        case 'click': { const el = await find(loc); await el.click({ timeout: 5000 }); break; }
        case 'fill': {
          const el = await find(loc);
          const tag = await el.evaluate((n) => n.tagName);
          if (tag === 'SELECT') await el.selectOption({ label: action.text }, { timeout: 5000 });
          else await el.fill(action.text, { timeout: 5000 });
          break;
        }
        case 'type': { const el = await find(loc); await el.click({ timeout: 5000 }); await page.keyboard.type(action.text); break; }
        case 'key': {
          if (loc) { const el = await find(loc); await el.focus(); }
          await page.keyboard.press(toPlaywrightKey(action.keys));
          break;
        }
        case 'scroll': await page.mouse.wheel(action.dx || 0, action.dy || 0); break;
        case 'navigate': await page.goto(action.url, { waitUntil: 'domcontentloaded' }); break;
        default: throw new Error('unsupported');
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
    }
  }
}

module.exports = { createPlaywrightDriver, toPlaywrightKey };
