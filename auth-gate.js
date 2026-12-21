// Full-screen sign-in gate. Email, then a 6-digit code. Never logs or stores the email, code or tokens.
(() => {
  const $ = (id) => document.getElementById(id);
  const gate = $('auth-gate');
  if (!gate) return;
  const frame = document.querySelector('.aimagic-frame');
  const RESEND_SECONDS = 60;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  let step = 'restoring';
  let email = '';
  let busy = false;
  let visible = true;
  let cooldownTimer = null;
  let cooldownEnd = 0;

  const setError = (text) => { $('auth-error').textContent = text || ''; };

  function setBusy(on, buttonId, label) {
    busy = on;
    for (const id of ['auth-email-btn', 'auth-verify-btn']) {
      const btn = $(id);
      btn.disabled = on;
      btn.setAttribute('aria-busy', String(on && id === buttonId));
      $(id + '-spin').hidden = !(on && id === buttonId);
      if (id === buttonId) $(id + '-label').textContent = on ? label : btn.dataset.idle;
    }
    $('auth-email').disabled = on;
    $('auth-code').disabled = on;
    $('auth-referral').disabled = on;
    $('auth-change').disabled = on;
    updateResend();
  }

  function updateResend() {
    const left = Math.max(0, Math.ceil((cooldownEnd - Date.now()) / 1000));
    const btn = $('auth-resend');
    btn.disabled = busy || left > 0;
    btn.textContent = left > 0 ? `Resend code in ${left}s` : 'Resend code';
    if (left === 0 && cooldownTimer) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
  }

  function startCooldown() {
    cooldownEnd = Date.now() + RESEND_SECONDS * 1000;
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = setInterval(updateResend, 500);
    updateResend();
  }

  const STEP_ORDER = { restoring: 0, email: 1, code: 2 };
  const STEP_PANES = { restoring: 'auth-restoring', email: 'auth-form-email', code: 'auth-form-code' };

  function showStep(next) {
    const previous = step;
    step = next;
    const restoring = next === 'restoring';
    $('auth-restoring').hidden = !restoring;
    $('auth-form-email').hidden = next !== 'email';
    $('auth-form-code').hidden = next !== 'code';
    if (previous !== next) {
      const pane = $(STEP_PANES[next]);
      pane.dataset.dir = STEP_ORDER[next] < STEP_ORDER[previous] ? 'back' : 'fwd';
      pane.classList.remove('auth-step-in');
      void pane.offsetWidth; // restart the animation
      pane.classList.add('auth-step-in');
    }
    setError('');
    if (next === 'email') $('auth-email').focus();
    if (next === 'code') {
      $('auth-email-shown').textContent = email;
      $('auth-code').value = '';
      $('auth-code').focus();
    }
  }

  function reset() {
    email = '';
    $('auth-email').value = '';
    $('auth-code').value = '';
    $('auth-referral').value = '';
    $('auth-details').open = false;
    cooldownEnd = 0;
    updateResend();
  }

  function setVisible(show) {
    if (show === visible) return;
    visible = show;
    gate.hidden = !show;
    if (frame) frame.inert = show;
  }

  function applySession(session) {
    const phase = session?.phase || (session?.authenticated ? 'authenticated' : 'signed-out');
    if (phase === 'authenticated') {
      setVisible(false);
      reset();
      return;
    }
    const wasHidden = !visible;
    setVisible(true);
    if (phase === 'restoring') return showStep('restoring');
    if (wasHidden || step === 'restoring') {
      reset();
      showStep('email');
    }
  }

  async function sendCode(isResend) {
    if (busy) return;
    const value = isResend ? email : $('auth-email').value.trim();
    if (!EMAIL_RE.test(value)) return setError('Enter a valid email address.');
    setError('');
    setBusy(true, isResend ? 'auth-verify-btn' : 'auth-email-btn', 'Sending code');
    let res = null;
    try {
      res = await window.api.requestOtp({ email: value });
    } catch {
      res = null;
    }
    setBusy(false);
    if (!res?.ok) return setError(res?.error || 'Something went wrong. Please try again.');
    email = res.email || value;
    startCooldown();
    if (step !== 'code') showStep('code');
    else $('auth-code').focus();
  }

  async function verify() {
    if (busy) return;
    const otp = $('auth-code').value.replace(/\D/g, '');
    if (otp.length !== 6) return setError('Enter the 6-digit code.');
    setError('');
    setBusy(true, 'auth-verify-btn', 'Signing in');
    let res = null;
    try {
      res = await window.api.verifyOtp({ email, otp, referralCode: $('auth-referral').value.trim() });
    } catch {
      res = null;
    }
    setBusy(false);
    if (!res?.ok) {
      setError(res?.error || 'Something went wrong. Please try again.');
      $('auth-code').value = '';
      $('auth-code').focus();
      return;
    }
    applySession(res.session);
  }

  $('auth-form-email').addEventListener('submit', (e) => { e.preventDefault(); void sendCode(false); });
  $('auth-form-code').addEventListener('submit', (e) => { e.preventDefault(); void verify(); });
  $('auth-resend').addEventListener('click', () => void sendCode(true));
  $('auth-change').addEventListener('click', () => {
    $('auth-code').value = '';
    showStep('email');
    $('auth-email').value = email;
    $('auth-email').select();
  });
  $('auth-close').addEventListener('click', () => window.api.hide());

  const code = $('auth-code');
  code.addEventListener('input', () => {
    const digits = code.value.replace(/\D/g, '').slice(0, 6);
    if (code.value !== digits) code.value = digits;
    if (digits.length === 6) void verify();
  });
  code.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    const digits = text.replace(/\D/g, '').slice(0, 6);
    if (!digits) return;
    e.preventDefault();
    code.value = digits;
    code.dispatchEvent(new Event('input'));
  });

  // App shortcuts such as Ctrl+L must not act on the hidden app behind the gate.
  document.addEventListener('keydown', (e) => {
    if (visible && (e.ctrlKey || e.metaKey) && !['a', 'c', 'v', 'x', 'z'].includes(e.key.toLowerCase())) {
      e.stopImmediatePropagation();
    }
  }, true);

  window.api.onSessionChanged(applySession);
  window.api.onRevoked(() => applySession({ phase: 'signed-out' }));

  if (frame) frame.inert = true;
  window.api.getSessionStatus().then(applySession).catch(() => {
    setVisible(true);
    showStep('email');
  });
})();
