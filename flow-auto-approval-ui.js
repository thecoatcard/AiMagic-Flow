'use strict';
(() => {
  const toggle = document.getElementById('auto-approval-toggle');
  const status = document.getElementById('auto-approval-status');
  const banner = document.getElementById('auto-approval-banner');
  const stop = document.getElementById('auto-approval-stop');
  if (!toggle || !status || !banner || !window.api?.autoApprovalStatus) return;
  window.api.onConsentBackdrop?.(open => document.documentElement.classList.toggle('consent-dialog-open', open === true));
  let current = { enabled: false, available: false, configured: false };
  toggle.disabled = true;
  status.textContent = 'Checking approval availability…';
  let busy = false, serial = 0, disposed = false;
  let dismissal, session = 0;
  function hideConfirmation() {
    clearTimeout(dismissal);
    banner.hidden = true;
    banner.classList.remove('fading');
  }
  function confirmEnabled() {
    hideConfirmation();
    banner.hidden = false;
    dismissal = setTimeout(() => {
      banner.classList.add('fading');
      dismissal = setTimeout(hideConfirmation, 180);
    }, 5000);
  }
  function paint(value) {
    const enabled = value?.enabled === true && value?.available === true;
    current = { enabled, available: value?.available === true, configured: value?.configured === true || enabled };
    toggle.setAttribute('aria-checked', String(current.configured));
    toggle.disabled = busy || (!current.available && !current.configured);
    if (!enabled) hideConfirmation();
    const unavailable = {
      sign_in_required: 'Sign in to AiMagic to enable routine write approval.',
      apps_disabled: current.configured ? 'Paused. Enable connected apps above to resume.' : 'Turn on “Let chat use my connected apps” above first.',
      account_identity_required: 'Sign in again to verify your account for persistent approval.',
      secure_storage_unavailable: 'Secure local storage is unavailable. Routine writes require review.',
      independent_review_required: 'Verified reads are pre-approved. Connected-app writes require independent review.',
    };
    status.textContent = value?.storageError ? 'Could not save the preference. Routine writes are off for now.' : enabled ? 'On until turned off on this account.'
      : current.available ? 'Off. Writes require review; verified reads are pre-approved.' : unavailable[value?.unavailableReason] || 'Could not verify approval availability. Reopen Connected apps to retry.';
  }
  async function sync() {
    if (disposed) return;
    const seq = ++serial;
    try { const result = await window.api.autoApprovalStatus(); if (!disposed && seq === serial) paint(result?.ok ? result : {}); }
    catch { if (!disposed && seq === serial) paint({}); }
  }
  async function set(enabled) {
    if (busy || disposed) return;
    busy = true; serial++; paint(current);
    const owner = session;
    try {
      const result = await window.api.autoApprovalSet(enabled);
      if (!disposed && owner === session && (result?.ok || result?.storageError)) {
        paint(result);
        if (enabled && result.ok && current.enabled) confirmEnabled();
      }
    }
    catch {} finally { busy = false; await sync(); }
  }
  toggle.addEventListener('click', () => void set(!current.configured));
  stop?.addEventListener('click', () => void set(false));
  window.api.onAutoApprovalStatus(value => { if (!disposed) { serial++; paint(value); } });
  window.api.onSessionChanged(() => { session++; hideConfirmation(); void sync(); });
  const appsToggle = document.getElementById('apps-chat-toggle');
  let appsToggleObserver = null;
  function watchAppsToggleSettlement() {
    if (!appsToggle || disposed) return;
    appsToggleObserver?.disconnect();
    let settled = false;
    const sawBusy = appsToggle.disabled === true;
    const finish = () => {
      if (settled || disposed) return;
      settled = true;
      appsToggleObserver?.disconnect();
      appsToggleObserver = null;
      void sync();
    };
    const observer = new MutationObserver(() => {
      if (appsToggle.disabled === false) finish();
    });
    appsToggleObserver = observer;
    observer.observe(appsToggle, { attributes: true, attributeFilter: ['disabled', 'aria-checked'] });
    queueMicrotask(() => {
      // If the handler flipped aria-checked synchronously without disabling, sync right away.
      if (!sawBusy && !appsToggle.disabled) finish();
    });
  }
  appsToggle?.addEventListener('click', () => queueMicrotask(watchAppsToggleSettlement));
  window.addEventListener('focus', sync);
  window.addEventListener('pagehide', () => { disposed = true; serial++; appsToggleObserver?.disconnect(); appsToggleObserver = null; hideConfirmation(); }, { once: true });
  document.querySelectorAll('[data-settings-page="apps"]').forEach(el => el.addEventListener('click', sync));
  void sync();
})();
