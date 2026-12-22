'use strict';

// Driver for the user's existing Chrome tab, through the extension and the native messaging host.
// It only works on the tab the user selected in the extension. A dropped connection or a closed
// tab is reported as lost, and detach tells the extension to release the tab.

const lostError = () => Object.assign(new Error('lost'), { code: 'lost' });

function createExtensionDriver({ bridge } = {}) {
  if (!bridge) throw new TypeError('bridge is required');
  let closed = false;
  let tabId = null;
  const lostCbs = [];
  const off = bridge.on('lost', (reason) => fireLost(reason));

  function fireLost(reason) {
    if (closed) return;
    closed = true;
    off();
    for (const cb of [...lostCbs]) { try { cb(reason); } catch {} }
  }

  async function call(cmd, args) {
    if (closed || !bridge.isConnected()) { fireLost('extension_disconnected'); throw lostError(); }
    const res = await bridge.request(cmd, args);
    if (res.error === 'lost') { fireLost('tab_changed'); throw lostError(); }
    if (!res.ok) throw Object.assign(new Error(res.error || 'failed'), { code: res.error === 'target_not_found' ? 'target_not_found' : 'failed' });
    return res.result;
  }

  return {
    async open() {
      const sel = bridge.getSelection();
      if (!sel) throw Object.assign(new Error('No tab selected.'), { code: 'no_selection' });
      tabId = sel.tabId;
      let label = sel.title;
      try { label = `${new URL(sel.url).host}${sel.title ? ` - ${sel.title}` : ''}`; } catch {}
      return { targetId: `chrome-tab-${tabId}`, label: label || `Chrome tab ${tabId}` };
    },
    async snapshot() {
      const snap = await call('snapshot');
      if (snap.tabId !== tabId) { fireLost('tab_changed'); throw lostError(); }
      return { url: snap.url, title: snap.title, controls: snap.controls };
    },
    async perform(action, loc) {
      await call('perform', { action, locator: loc || null });
    },
    async close() {
      if (closed) return;
      closed = true;
      off();
      try { await bridge.request('detach', {}, { timeoutMs: 2000 }); } catch {}
    },
    onLost(cb) {
      lostCbs.push(cb);
      return () => { const i = lostCbs.indexOf(cb); if (i >= 0) lostCbs.splice(i, 1); };
    },
  };
}

module.exports = { createExtensionDriver };
