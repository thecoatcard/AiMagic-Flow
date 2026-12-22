/*
 * Inline review card for connected-app actions (renderer only, display and clicks).
 * It never decides anything. A click is sent to the main process, which owns the approval.
 * Every value comes from the model or an app, so it is drawn with textContent only, never innerHTML.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FlowApprovalCard = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const END_TEXT = {
    approved: 'Approved. Waiting for the action result...',
    declined: 'Cancelled. Nothing was sent.',
    cancelled: 'Closed. Nothing was sent.',
    expired: 'Expired. Nothing was sent. Ask again to review it.',
  };

  const COMPLETE_TEXT = {
    done: 'Action finished.', started: 'Control task started. See the task status.',
    failed: 'Action failed.', error: 'Action did not finish successfully.',
    unknown: 'Outcome could not be confirmed. Check the destination.',
    not_run: 'Action did not run.', closed: 'Review closed. See task status.',
  };
  const clip = (value, max) => String(value ?? '').slice(0, max);

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // evt: the `request` event from main. onDecide(id, decision, trust) sends the click to main.
  function create(doc, evt, onDecide, { schedule = setTimeout, cancelSchedule = clearTimeout } = {}) {
    const card = el(doc, 'div', 'aiMagic-approval-card');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', 'Review app action');
    card.dataset.approvalId = String(evt.id);

    const head = el(doc, 'div', 'aiMagic-approval-head');
    head.append(el(doc, 'strong', '', clip(evt.title || 'Review action', 140)));
    const risk = evt.details?.risk;
    head.append(el(doc, 'span', 'aiMagic-approval-tag', risk === 'read' ? 'Read only' : risk === 'write' ? 'Changes data' : 'Needs review'));
    card.append(head);

    const meta = el(doc, 'dl', 'aiMagic-approval-meta');
    const row = (label, value) => {
      meta.append(el(doc, 'dt', '', label), el(doc, 'dd', '', clip(value, 200)));
    };
    row('App', evt.app);
    row('Account', evt.account);
    row('Operation', evt.operation);
    card.append(meta);
    if (evt.details?.reviewReason) card.append(el(doc, 'div', 'aiMagic-approval-status', clip(evt.details.reviewReason, 180)));

    const fields = Array.isArray(evt.details?.fields) ? evt.details.fields.slice(0, 12) : [];
    if (fields.length) {
      const data = el(doc, 'dl', 'aiMagic-approval-data');
      for (const f of fields) data.append(el(doc, 'dt', '', clip(f.label, 60)), el(doc, 'dd', '', clip(f.value, 400)));
      card.append(el(doc, 'div', 'aiMagic-approval-label', 'Affected data'), data);
    }

    let trustBox = null;
    if (evt.canTrust) {
      const label = el(doc, 'label', 'aiMagic-approval-trust');
      trustBox = doc.createElement('input');
      trustBox.type = 'checkbox';
      label.append(trustBox, doc.createTextNode(' Do not ask again for this read-only action in this session'));
      card.append(label);
    }

    const actions = el(doc, 'div', 'aiMagic-approval-actions');
    const approve = el(doc, 'button', 'aiMagic-approval-btn primary', 'Approve');
    const cancel = el(doc, 'button', 'aiMagic-approval-btn', 'Cancel');
    approve.type = 'button';
    cancel.type = 'button';
    const status = el(doc, 'div', 'aiMagic-approval-status');
    status.setAttribute('role', 'status');
    actions.append(approve, cancel);
    card.append(actions, status);

    let settled = false;
    let decision = null;
    let dismissTimer = null;
    let removed = false;
    const dismiss = (immediate = false) => {
      if (removed) return;
      if (dismissTimer !== null) {
        if (!immediate) return;
        cancelSchedule(dismissTimer);
        dismissTimer = null;
      }
      const remove = () => { removed = true; dismissTimer = null; card.remove(); };
      if (immediate) remove();
      else {
        card.classList.add('is-dismissing');
        dismissTimer = schedule(remove, 250);
      }
    };
    const lock = (text) => {
      settled = true;
      approve.disabled = true;
      cancel.disabled = true;
      if (trustBox) trustBox.disabled = true;
      status.textContent = text;
      card.classList.add('is-settled');
    };
    const decide = (decision) => {
      if (settled) return;
      lock('Sending your decision...');
      Promise.resolve().then(() => onDecide(evt.id, decision, !!trustBox?.checked)).catch(() => end('expired'));
    };
    approve.addEventListener('click', () => decide('approved'));
    cancel.addEventListener('click', () => decide('declined'));

    // A review being approved is not proof an action ran. Keep it until the completion event.
    const end = (value) => {
      decision = Object.hasOwn(END_TEXT, value) ? value : 'cancelled';
      lock(END_TEXT[decision]);
      if (decision !== 'approved') dismiss();
    };
    const complete = (status) => {
      if (removed || decision !== 'approved') return;
      lock(Object.hasOwn(COMPLETE_TEXT, status) ? COMPLETE_TEXT[status] : COMPLETE_TEXT.closed);
      dismiss();
    };
    return {
      el: card, end, complete, dismiss, id: String(evt.id), chatId: String(evt.chatId ?? ''),
      callId: String(evt.callId ?? ''), kind: evt.kind, operation: evt.operation,
      isSettled: () => settled, isApproved: () => decision === 'approved',
    };
  }

  return { create, END_TEXT };
});
