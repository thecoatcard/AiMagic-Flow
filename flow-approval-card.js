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
    approved: 'Approved. Running now.',
    declined: 'Cancelled. Nothing was sent.',
    cancelled: 'Closed. Nothing was sent.',
    expired: 'Expired. Nothing was sent. Ask again to review it.',
  };

  const clip = (value, max) => String(value ?? '').slice(0, max);

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // evt: the `request` event from main. onDecide(id, decision, trust) sends the click to main.
  function create(doc, evt, onDecide) {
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
      Promise.resolve(onDecide(evt.id, decision, !!trustBox?.checked)).catch(() => {});
    };
    approve.addEventListener('click', () => decide('approved'));
    cancel.addEventListener('click', () => decide('declined'));

    // The main process has the final word. A resolved event ends the card whatever was clicked.
    const end = (decision) => lock(END_TEXT[decision] || END_TEXT.cancelled);
    return { el: card, end, id: String(evt.id), isSettled: () => settled };
  }

  return { create, END_TEXT };
});
