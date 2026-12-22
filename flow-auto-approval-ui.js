'use strict';
(() => {
  const toggle = document.getElementById('auto-approval-toggle');
  const status = document.getElementById('auto-approval-status');
  const banner = document.getElementById('auto-approval-banner');
  const stop = document.getElementById('auto-approval-stop');
  if (!toggle || !window.api?.autoApprovalStatus) return;
  window.api.onConsentBackdrop?.(open => document.documentElement.classList.toggle('consent-dialog-open', open === true));
  let current = { enabled: false, available: false, expiresAt: null };
  let busy = false, serial = 0, disposed = false;
  function paint(value) {
    const enabled = value?.enabled === true && Number(value.expiresAt) > Date.now();
    current = { enabled, available: value?.available === true, expiresAt: value?.expiresAt ?? null };
    toggle.setAttribute('aria-checked', String(enabled));
    toggle.disabled = busy || !current.available;
    banner.hidden = !enabled;
    status.textContent = enabled ? 'Routine writes on for ' + Math.max(1, Math.ceil((current.expiresAt - Date.now()) / 60_000)) + ' more minutes.'
      : current.available ? 'Off. Writes require review; verified reads are pre-approved.' : 'Sign in and enable connected apps first.';
  }
  async function sync() {
    if (disposed) return;
    const seq = ++serial;
    try { const result = await window.api.autoApprovalStatus(); if (!disposed && seq === serial && result?.ok) paint(result); } catch {}
  }
  async function set(enabled) {
    if (busy || disposed) return;
    busy = true; serial++; paint(current);
    try { const result = await window.api.autoApprovalSet(enabled); if (result?.ok) paint(result); }
    catch {} finally { busy = false; await sync(); }
  }
  toggle.addEventListener('click', () => void set(!current.enabled));
  stop.addEventListener('click', () => void set(false));
  window.api.onAutoApprovalStatus(value => { serial++; paint(value); });
  window.api.onSessionChanged(() => { if (!busy) void sync(); });
  document.getElementById('apps-chat-toggle')?.addEventListener('click', () => setTimeout(sync, 200));
  window.addEventListener('focus', sync);
  const timer = setInterval(() => { if (!disposed && current.enabled) void sync(); }, 1000);
  window.addEventListener('pagehide', () => { disposed = true; serial++; clearInterval(timer); }, { once: true });
  document.querySelectorAll('[data-settings-page="apps"]').forEach(el => el.addEventListener('click', sync));
  void sync();
})();
