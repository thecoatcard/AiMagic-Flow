const $ = (id) => document.getElementById(id);

const CHAT_SYSTEM_INSTRUCTION =
  'Be concise and direct. Give the answer only — no preamble, no filler, no "Great question!", no restating the question, no closing remarks. ' +
  'Do not over-explain unless the user explicitly asks for an explanation. ' +
  'STRICT RULE — CODE BLOCKS: Never write comments inside code blocks under any circumstance. ' +
  'No //, no /*, no #, no --, no <!-- --> style comments. Zero exceptions. ' +
  'If explanation is needed, write it as plain text OUTSIDE the code block, never inside. ' +
  'Code blocks must contain only executable code with zero comments.';

const CHAT_DEFAULT_PROMPT =
  'Analyze the visible content and provide the answer. ' +
  'Coding problem → output only the working code, absolutely no comments inside the code block. ' +
  'Single MCQ → option letter (A/B/C/D) + answer text. ' +
  'Multiple MCQs → list as Q1: A - answer, Q2: B - answer, etc. ' +
  'Paragraph/essay → clear concise answer (100-300 words).';

const WELCOME_HTML = $('aiMagic-chat-messages').innerHTML;
const HISTORY_KEY = 'aiMagic_chat_history';
const CONVERSATIONS_KEY = 'aimagic_chat_conversations_v1';
const THEME_KEY = 'aimagic_flow_theme';
const UI_OPACITY_KEY = 'uiOpacity';
const TOAST_OPACITY_KEY = 'toastOpacity';
const MAX_INPUT_HEIGHT = 132;

let chatHistory = [];
let conversations = [];
let activeConversationId = null;
let chatAttachedImage = null;
let chatStreaming = false;
let chatStreamBuffer = '';
let chatStreamEl = null;
let chatStreamRaf = 0;
let chatScrollRaf = 0;
let chatVoiceState = 'idle';
let composerRevision = 0;
let voiceComposerRevision = 0;
let chatStreamSources = [];
let chatStreamQuote = null;
let chatActivityList = null;
let chatActivityState = null;

const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function navigateToPage(page) {
  if (typeof window.navigateFlowPage === 'function') return window.navigateFlowPage(page);
  const btn = document.querySelector(`#nav button[data-page="${page}"]`);
  if (btn) btn.click();
}

// ── Theme & Opacity ──────────────────────────────────────────────────────────

const THEME_MODES = ['dark', 'light', 'system'];

function applyTheme(mode) {
  const root = document.documentElement;
  root.classList.remove('theme-dark', 'theme-light');
  if (mode === 'dark') root.classList.add('theme-dark');
  else if (mode === 'light') root.classList.add('theme-light');
  const label = mode.charAt(0).toUpperCase() + mode.slice(1);
  $('aimagic-theme-btn').title = `Theme: ${label}`;
  $('aimagic-theme-btn').textContent = `Theme: ${label}`;
  $('aimagic-theme-btn').setAttribute('aria-label', `Theme: ${label}. Change theme`);
  localStorage.setItem(THEME_KEY, mode);
  window.api.setTheme(mode);
}

$('aimagic-theme-btn').onclick = () => {
  const cur = localStorage.getItem(THEME_KEY) || 'dark';
  applyTheme(THEME_MODES[(THEME_MODES.indexOf(cur) + 1) % THEME_MODES.length]);
};
$('aimagic-theme-btn').className = 'btn';
$('theme-setting-location').append($('aimagic-theme-btn'));
applyTheme(localStorage.getItem(THEME_KEY) || 'dark');

function applyUiOpacity(pct) {
  const val = Math.max(10, Math.min(100, Number(pct) || 100));
  $('sideUiOpacity').value = String(val);
  $('sideUiOpacityVal').textContent = `${val}%`;
  localStorage.setItem(UI_OPACITY_KEY, String(val));
  window.api.setWindowOpacity(val);
}

function applyToastOpacity(pct) {
  const val = Math.max(10, Math.min(100, Number(pct) || 100));
  $('sideToastOpacity').value = String(val);
  $('sideToastOpacityVal').textContent = `${val}%`;
  localStorage.setItem(TOAST_OPACITY_KEY, String(val));
  window.api.setToastOpacity(val);
}

applyUiOpacity(localStorage.getItem(UI_OPACITY_KEY) || 100);
applyToastOpacity(localStorage.getItem(TOAST_OPACITY_KEY) || 100);

$('sideUiOpacity').addEventListener('input', (e) => applyUiOpacity(e.target.value));
$('sideToastOpacity').addEventListener('input', (e) => applyToastOpacity(e.target.value));
$('sideResetWindowBtn').onclick = () => window.api.resetWindow();

// ── Hamburger Sidebar Toggle ─────────────────────────────────────────────────

const RAIL_KEY = 'aimagic_rail_collapsed';
const shellEl = document.querySelector('.aimagic-shell');
const railEl = document.querySelector('.aimagic-shell .rail');
const railToggleBtn = $('aimagic-rail-toggle');

function setRailCollapsed(collapsed) {
  if (!shellEl || !railToggleBtn) return;
  const focusWasInRail = railEl?.contains(document.activeElement) || false;
  shellEl.classList.toggle('rail-collapsed', collapsed);
  if (railEl) railEl.inert = collapsed;
  railToggleBtn.setAttribute('aria-expanded', String(!collapsed));
  localStorage.setItem(RAIL_KEY, collapsed ? '1' : '0');
  if (collapsed && focusWasInRail) railToggleBtn.focus();
}

setRailCollapsed(localStorage.getItem(RAIL_KEY) === '1');
railToggleBtn?.addEventListener('click', () => {
  setRailCollapsed(!shellEl.classList.contains('rail-collapsed'));
});

// ── Configurable AiMagic Flow Shortcuts ──────────────────────────────────────

let recordingShortcutId = null;

function setShortcutMsg(text, isError = false) {
  const el = $('sc-msg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isError ? 'var(--danger)' : 'var(--ok)';
}

function renderAppShortcuts(shortcuts, failed = []) {
  if (!shortcuts) return;
  const failedMap = new Map((failed || []).map((f) => [f.id, f.accel]));
  for (const [id, val] of Object.entries(shortcuts)) {
    const el = $(`sc-val-${id}`);
    if (el) {
      el.textContent = failedMap.has(id) ? `${val} (in use)` : val;
      el.style.color = failedMap.has(id) ? 'var(--danger)' : '';
    }
  }
  if (shortcuts.screenshotSolve && $('aimagic-welcome-kbd')) {
    $('aimagic-welcome-kbd').textContent = shortcuts.screenshotSolve;
  }
  if (shortcuts.toggleWindow && $('aiMagic-chat-close-btn')) {
    $('aiMagic-chat-close-btn').title = `Hide (${shortcuts.toggleWindow})`;
  }
}

const CODE_TO_ACCEL = {
  Space: 'Space',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Enter: 'Return',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

function keyEventToAccelerator(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  if (!mods.length) return null;

  const ignoredCodes = new Set([
    'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
    'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight',
  ]);
  if (ignoredCodes.has(e.code)) return null;

  let key = '';
  if (e.code.startsWith('Key')) key = e.code.slice(3);
  else if (e.code.startsWith('Digit')) key = e.code.slice(5);
  else if (e.code.startsWith('Numpad') && e.code.length === 7) key = `num${e.code.slice(6)}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else if (CODE_TO_ACCEL[e.code]) key = CODE_TO_ACCEL[e.code];
  else if (e.key && e.key.length === 1 && e.key !== ' ') key = e.key.toUpperCase();

  if (!key) return null;
  return [...mods, key].join('+');
}

function stopShortcutRecording() {
  if (!recordingShortcutId) return;
  const btn = document.querySelector(`[data-sc-rec="${recordingShortcutId}"]`);
  if (btn) btn.textContent = 'Record';
  recordingShortcutId = null;
}
document.addEventListener('flow-page-change', () => {
  if (recordingShortcutId) {
    stopShortcutRecording();
    setShortcutMsg('');
  }
});

document.querySelectorAll('[data-sc-rec]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.scRec;
    if (recordingShortcutId === id) {
      stopShortcutRecording();
      setShortcutMsg('');
      return;
    }
    stopShortcutRecording();
    recordingShortcutId = id;
    btn.textContent = 'Press keys…';
    setShortcutMsg('Press modifier + key (Esc to cancel).');
  });
});

document.addEventListener('keydown', async (e) => {
  if (!recordingShortcutId) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    stopShortcutRecording();
    setShortcutMsg('Cancelled.');
    return;
  }
  const accel = keyEventToAccelerator(e);
  if (!accel) return;
  const targetId = recordingShortcutId;
  stopShortcutRecording();
  const res = await window.api.setShortcuts({ [targetId]: accel })
    .catch(() => ({ error: 'Could not save the shortcut.' }));
  if (res?.ok) {
    renderAppShortcuts(res.shortcuts, res.failed);
    setShortcutMsg(`Updated to ${accel}.`);
  } else {
    renderAppShortcuts(res?.shortcuts, res?.failed);
    setShortcutMsg(res?.error || 'Failed to update shortcut.', true);
  }
}, true);

$('sc-reset-all')?.addEventListener('click', async () => {
  stopShortcutRecording();
  const res = await window.api.resetShortcuts().catch(() => null);
  if (!res) return setShortcutMsg('Could not restore default shortcuts.', true);
  if (res?.shortcuts) renderAppShortcuts(res.shortcuts, res.failed);
  setShortcutMsg(res?.ok ? 'Shortcuts restored to defaults.' : `In use: ${(res?.failed || []).map((f) => f.accel).join(', ')}`, !res?.ok);
});

window.api.getShortcuts().then((res) => {
  if (res?.shortcuts) renderAppShortcuts(res.shortcuts, res.failed);
}).catch(() => setShortcutMsg('Could not load shortcuts.', true));

// ── Configurable AI Models ───────────────────────────────────────────────────

function setModelMsg(text, isError = false) {
  const el = $('model-msg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isError ? 'var(--danger)' : 'var(--ok)';
}

function renderModels(models) {
  if (!models) return;
  if ($('model-chat') && models.chat) $('model-chat').value = models.chat;
  if ($('model-stt') && models.stt) $('model-stt').value = models.stt;
  if ($('model-cleanup') && models.cleanup) $('model-cleanup').value = models.cleanup;
}

async function updateModelFields(action, pending, success, failure) {
  const controls = ['model-chat', 'model-stt', 'model-cleanup', 'model-save', 'model-reset'].map($);
  controls.forEach((control) => { control.disabled = true; });
  setModelMsg(pending);
  try {
    const res = await action();
    if (!res?.models || res.ok === false) {
      setModelMsg(res?.error || failure, true);
      return;
    }
    renderModels(res.models);
    setModelMsg(success);
  } catch {
    setModelMsg(failure, true);
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

$('model-save')?.addEventListener('click', () => {
  const chat = $('model-chat')?.value.trim();
  const stt = $('model-stt')?.value.trim();
  const cleanup = $('model-cleanup')?.value.trim();
  if (!chat || !stt || !cleanup) {
    setModelMsg('All three model fields are required.', true);
    return;
  }
  void updateModelFields(() => window.api.setModels({ chat, stt, cleanup }),
    'Saving models…', 'Models saved.', 'Failed to save models.');
});

$('model-reset')?.addEventListener('click', () => {
  void updateModelFields(() => window.api.resetModels(),
    'Restoring defaults…', 'Models restored to defaults.', 'Failed to restore model defaults.');
});

void updateModelFields(() => window.api.getModels(),
  'Loading models…', '', 'Could not load model settings.');

// ── Key Banner ───────────────────────────────────────────────────────────────

$('aimagic-goto-key').onclick = () => {
  navigateToPage('account');
  setTimeout(() => ($('acct-email')?.offsetParent ? $('acct-email') : $('acct-logout'))?.focus(), 80);
};

// ── Account: OTP sign-in, logout and server-tracked usage ────────────────────

const acctNumber = (n) => Number(n || 0).toLocaleString();
let acctSession = null;
let acctOtpSent = false;

function acctSay(text, isError = false) {
  const el = $('acct-msg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('err', !!isError);
}

function acctRenderUsage(usage) {
  $('acct-u-req').textContent = acctNumber(usage.requests);
  $('acct-u-in').textContent = acctNumber(usage.inputTokens);
  $('acct-u-out').textContent = acctNumber(usage.outputTokens);
  $('acct-u-total').textContent = acctNumber(usage.totalTokens);
  const notes = [];
  if (usage.estimatedRequests) notes.push(`${acctNumber(usage.estimatedRequests)} requests use estimated token counts`);
  if (usage.missingRequests) notes.push(`${acctNumber(usage.missingRequests)} requests have no token data`);
  $('acct-u-note').textContent = notes.join('. ');
}

function acctRenderEvents(events) {
  const list = $('acct-u-events');
  list.innerHTML = '';
  if (!events.length) {
    const li = document.createElement('li');
    li.textContent = 'No requests yet.';
    list.appendChild(li);
    return;
  }
  for (const ev of events) {
    const li = document.createElement('li');
    const tokens = ev.usage?.total_tokens ?? ((ev.usage?.input_tokens || 0) + (ev.usage?.output_tokens || 0));
    const when = ev.occurred_at ? new Date(ev.occurred_at).toLocaleString() : '';
    li.textContent = `${when}  ${ev.operation || ''}  ${ev.status || ''}${ev.usage ? `  ${acctNumber(tokens)} tokens` : ''}`;
    list.appendChild(li);
  }
}

async function acctLoadUsage() {
  if (!acctSession?.authenticated) return;
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [summary, events] = await Promise.all([
    window.api.getUsageSummary({ from, to: now.toISOString() }).catch(() => null),
    window.api.getUsageEvents({ limit: 10 }).catch(() => null),
  ]);
  if (summary?.ok) {
    acctRenderUsage(summary.usage);
    acctSay('');
  } else {
    acctSay(summary?.error || 'Could not load usage.', true);
  }
  if (events?.ok) acctRenderEvents(events.events);
}

function acctApplySession(session) {
  acctSession = session;
  const signedIn = !!session?.authenticated;
  $('acct-signedout').hidden = signedIn;
  $('acct-signedin').hidden = !signedIn;
  $('aimagic-key-banner').hidden = signedIn;
  $('acct-sub').textContent = signedIn ? 'You are signed in.' : 'Sign in to use AiMagic AI features.';
  if (signedIn) {
    $('acct-email-shown').textContent = session.email || '';
  } else if (session?.baseUrl && !$('acct-url').value) {
    $('acct-url').value = session.baseUrl;
  }
}

async function acctRefresh() {
  const session = await window.api.getSessionStatus().catch(() => null);
  if (!session) return;
  acctApplySession(session);
  if (session.authenticated) void acctLoadUsage();
}

$('acct-send').onclick = async () => {
  const email = $('acct-email').value.trim();
  if (!email) return acctSay('Enter your email first.', true);
  $('acct-send').disabled = true;
  acctSay('Sending code…');
  const res = await window.api.requestOtp({ baseUrl: $('acct-url').value.trim(), email }).catch(() => null);
  $('acct-send').disabled = false;
  if (!res?.ok) return acctSay(res?.error || 'Could not send the code.', true);
  acctOtpSent = true;
  $('acct-otp-row').hidden = false;
  $('acct-verify').hidden = false;
  $('acct-send').textContent = 'Resend code';
  $('acct-otp').focus();
  acctSay('Code sent. Check your email.');
};

$('acct-verify').onclick = async () => {
  const otp = $('acct-otp').value.trim();
  if (!/^\d{6}$/.test(otp)) return acctSay('Enter the 6-digit code.', true);
  $('acct-verify').disabled = true;
  acctSay('Signing in…');
  const res = await window.api.verifyOtp({
    baseUrl: $('acct-url').value.trim(),
    email: $('acct-email').value.trim(),
    otp,
  }).catch(() => null);
  $('acct-verify').disabled = false;
  if (!res?.ok) return acctSay(res?.error || 'Sign in failed.', true);
  $('acct-otp').value = '';
  $('acct-otp-row').hidden = true;
  $('acct-verify').hidden = true;
  $('acct-send').textContent = 'Send code';
  acctOtpSent = false;
  acctSay('');
  acctApplySession(res.session);
  void acctLoadUsage();
};

$('acct-logout').onclick = async () => {
  $('acct-logout').disabled = true;
  const res = await window.api.logout().catch(() => null);
  $('acct-logout').disabled = false;
  await acctRefresh();
  acctSay(res?.warning || '', !!res?.warning);
};

$('acct-u-refresh').onclick = () => void acctLoadUsage();

window.api.onSessionChanged((session) => {
  acctApplySession(session);
  if (session?.authenticated && !$('page-account').hidden) void acctLoadUsage();
});
document.addEventListener('flow-page-change', () => {
  if (!$('page-account').hidden) void acctRefresh();
});
void acctRefresh();

// ── Textarea Auto-Resize & Scroll ────────────────────────────────────────────

function updateSendAvailability() {
  $('aiMagic-chat-send-btn').disabled = !$('aiMagic-chat-input').value.trim() && !chatAttachedImage;
}

function resizeChatInput() {
  const el = $('aiMagic-chat-input');
  if (!el) return;
  el.style.height = 'auto';
  const nextHeight = Math.min(el.scrollHeight, MAX_INPUT_HEIGHT);
  el.style.height = `${nextHeight}px`;
  el.style.overflowY = el.scrollHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
  updateSendAvailability();
}

function scrollChatToBottom() {
  if (chatScrollRaf) return;
  chatScrollRaf = requestAnimationFrame(() => {
    chatScrollRaf = 0;
    const msgsEl = $('aiMagic-chat-messages');
    if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
  });
}

function focusChatInput() {
  if (!$('page-chat').hidden) $('aiMagic-chat-input')?.focus();
}

// ── Chat ─────────────────────────────────────────────────────────────────────

function setStreamingState(active) {
  chatStreaming = active;
  $('aiMagic-chat-send-btn').hidden = active;
  $('aiMagic-chat-stop-btn').hidden = !active;
}

function chatSend() {
  if (chatStreaming) return;
  const inputEl = $('aiMagic-chat-input');
  const rawPrompt = inputEl.value.trim();
  if (!rawPrompt && !chatAttachedImage) return;

  const displayText = rawPrompt || '(Solve this)';
  chatAppendBubble('user', displayText);
  inputEl.value = '';
  resizeChatInput();
  inputEl.focus();

  const historyToSend = chatHistory.length > 0 ? chatHistory.slice(-20) : undefined;
  chatHistory.push({ role: 'user', text: displayText });
  saveChatHistory();

  setStreamingState(true);
  chatStreamBuffer = '';
  chatStreamSources = [];
  chatStreamQuote = null;
  chatStreamEl = chatAppendBubble('ai', '', true);

  window.api.startChat({
    prompt: rawPrompt || CHAT_DEFAULT_PROMPT,
    systemInstruction: CHAT_SYSTEM_INSTRUCTION,
    history: historyToSend,
    imageData: chatAttachedImage,
  });

  chatAttachedImage = null;
  $('aiMagic-chat-screenshot-preview').style.display = 'none';
  updateSendAvailability();
}

function appendChatSources(container, sources) {
  if (!container || !Array.isArray(sources) || !sources.length) return;
  const valid = sources.slice(0, 8).map((source) => {
    try {
      const url = new URL(source.url);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return { title: String(source.title || url.hostname).slice(0, 180), url: url.href };
    } catch { return null; }
  }).filter(Boolean);
  if (!valid.length) return;
  const list = document.createElement('div');
  list.className = 'aiMagic-chat-sources';
  const label = document.createElement('span');
  label.className = 'aiMagic-chat-sources-label';
  label.textContent = 'Sources';
  list.append(label);
  for (const source of valid) {
    const link = document.createElement('a');
    link.href = source.url;
    link.textContent = source.title;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    list.append(link);
  }
  container.append(list);
}

function appendChatQuote(container, quote) {
  if (!container || !quote || !Number.isFinite(Number(quote.price))) return;
  const card = document.createElement('aside');
  card.className = 'aiMagic-stock-quote';
  const value = document.createElement('strong');
  let amount;
  try {
    const currency = /^[A-Z]{3}$/.test(quote.currency) ? quote.currency : 'USD';
    amount = new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(quote.price));
  } catch { amount = `${Number(quote.price).toFixed(2)} ${quote.currency || 'USD'}`; }
  value.textContent = amount;
  const detail = document.createElement('span');
  detail.textContent = `${String(quote.name || quote.symbol)} (${String(quote.symbol || '')})`;
  const status = document.createElement('small');
  const timestamp = quote.quoteTime ? new Date(quote.quoteTime) : null;
  const when = timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString() : 'time unavailable';
  status.textContent = `${String(quote.session || 'Latest quote')} · ${when}`;
  const link = document.createElement('a');
  link.href = 'https://finance.yahoo.com/quote/' + encodeURIComponent(String(quote.symbol || '')) + '/';
  link.textContent = 'Yahoo Finance';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  card.append(value, detail, status, link);
  container.prepend(card);
}

function chatAppendBubble(role, text, streaming = false, sources = [], quote = null) {
  const msgsEl = $('aiMagic-chat-messages');
  const welcome = msgsEl.querySelector('.aiMagic-chat-welcome');
  if (welcome) welcome.remove();

  const row = document.createElement('div');
  row.className = `aiMagic-chat-message ${role === 'user' ? 'user' : 'ai'}`;
  const bubble = document.createElement('div');
  bubble.className = 'aiMagic-chat-message-content';

  if (streaming) {
    const details = document.createElement('details');
    details.className = 'aiMagic-chat-thinking is-active';
    details.open = true;
    const summary = document.createElement('summary');
    const heading = document.createElement('span');
    heading.textContent = 'Thinking & activity';
    const state = document.createElement('span');
    state.className = 'aiMagic-chat-thinking-state';
    state.textContent = 'Starting';
    summary.append(heading, state);
    const list = document.createElement('ol');
    list.className = 'aiMagic-chat-activity-list';
    list.setAttribute('aria-live', 'polite');
    list.setAttribute('aria-relevant', 'additions text');
    details.append(summary, list);
    const answer = document.createElement('div');
    answer.className = 'aiMagic-stream-answer';
    bubble.append(details, answer);
    chatActivityList = list;
    chatActivityState = { details, state, current: '' };
    chatActivity('Preparing your request');
    chatStreamEl = answer;
  } else if (role === 'user') {
    bubble.innerHTML = `<div style="white-space:pre-wrap;">${escapeHtml(text)}</div>`;
  } else {
    bubble.innerHTML = chatRenderMarkdown(text);
    enhanceRenderedContent(bubble);
    appendChatQuote(bubble, quote);
    appendChatSources(bubble, sources);
  }

  row.appendChild(bubble);
  msgsEl.appendChild(row);
  scrollChatToBottom();
  return streaming ? chatStreamEl : bubble;
}

function reportHistoryError(message) {
  $('chat-history-status').textContent = message;
  if (!$('page-chat-history').checkVisibility()) window.showFlowError(message);
}

function saveChatHistory() {
  if (!chatHistory.length) {
    if (!activeConversationId) return;
    const remaining = conversations.filter((item) => item.id !== activeConversationId);
    try {
      localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(remaining));
      conversations = remaining;
      activeConversationId = null;
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      reportHistoryError('Could not update saved conversations.');
    }
    renderChatHistory();
    return;
  }
  const now = new Date().toISOString();
  const firstUser = chatHistory.find((item) => item.role === 'user' && item.text);
  let conversation = conversations.find((item) => item.id === activeConversationId);
  if (!conversation) {
    conversation = { id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`, title: '', createdAt: now, updatedAt: now, messages: [] };
    activeConversationId = conversation.id;
    conversations.unshift(conversation);
  }
  conversation.title = String(firstUser?.text || 'New conversation').replace(/\s+/g, ' ').slice(0, 90);
  conversation.updatedAt = now;
  conversation.messages = chatHistory.slice();
  conversations.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
    localStorage.setItem(HISTORY_KEY, JSON.stringify(chatHistory.slice(-20)));
    $('chat-history-status').textContent = '';
  } catch {
    reportHistoryError('Could not save chat history. Device storage may be full.');
  }
  renderChatHistory();
}

function renderChatHistory() {
  const list = $('chat-history-list');
  if (!list) return;
  renderSidebarHistory();
  $('chat-history-clear').disabled = !conversations.length;
  const query = $('chat-history-search').value.trim().toLocaleLowerCase();
  const matches = conversations.filter((item) => `${item.title} ${item.messages.map((message) => message.text).join(' ')}`.toLocaleLowerCase().includes(query));
  if (!matches.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = query ? 'No matching conversations.' : 'Your conversations will appear here.';
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...matches.map((item) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'chat-history-open';
    const title = document.createElement('strong');
    title.textContent = item.title || 'New conversation';
    const timestamp = document.createElement('small');
    const date = new Date(item.updatedAt || item.createdAt);
    timestamp.textContent = Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Date unavailable';
    open.append(title, timestamp);
    open.addEventListener('click', () => openConversation(item.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn quiet';
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', `Delete conversation ${item.title || ''}`);
    remove.addEventListener('click', async () => {
      const index = Array.from(list.children).indexOf(li);
      if (await deleteConversation(item.id)) {
        renderChatHistory();
        focusAfterConversationDelete(list, index, '.chat-history-open');
      }
    });
    row.append(open, remove);
    li.append(row);
    return li;
  }));
}

async function deleteConversation(id) {
  const conversation = conversations.find((item) => item.id === id);
  if (!conversation || !await window.confirmFlowAction('Delete this conversation?', 'This conversation will be deleted from this device. This cannot be undone.', 'Delete')) return false;
  const remaining = conversations.filter((item) => item.id !== id);
  try {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(remaining));
  } catch {
    reportHistoryError('Could not update saved conversations.');
    return false;
  }
  conversations = remaining;
  if (activeConversationId === id) startNewChat(false);
  if (!conversations.length) {
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      reportHistoryError('Older chat data could not be removed from device storage.');
    }
  }
  return true;
}

function focusAfterConversationDelete(list, index, selector) {
  const candidates = Array.from(list.children).filter((row) => row.querySelector(selector));
  const nearest = candidates[Math.min(index, candidates.length - 1)];
  const target = nearest?.querySelector(selector);
  if (target) target.focus({ preventScroll: true });
  else if (list.isConnected) {
    list.tabIndex = -1;
    list.focus({ preventScroll: true });
  }
}

function renderSidebarHistory() {
  const list = $('sidebar-chat-list');
  if (!list) return;
  if (!conversations.length) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-chat-empty';
    empty.textContent = 'No conversations yet';
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...conversations.map((conversation) => {
    const row = document.createElement('div');
    row.className = 'sidebar-chat-item';
    row.dataset.active = String(conversation.id === activeConversationId);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'sidebar-chat-open';
    open.textContent = conversation.title || 'New conversation';
    open.title = conversation.title || 'New conversation';
    if (conversation.id === activeConversationId) open.setAttribute('aria-current', 'page');
    open.addEventListener('click', () => openConversation(conversation.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'sidebar-chat-delete';
    remove.innerHTML = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V4h6v2m4 0-1 14H6L5 6m5 4v6m4-6v6"/></svg>';
    remove.title = 'Delete conversation';
    remove.setAttribute('aria-label', `Delete conversation ${conversation.title || ''}`);
    remove.addEventListener('click', async () => {
      const index = Array.from(list.children).indexOf(row);
      if (await deleteConversation(conversation.id)) {
        renderChatHistory();
        focusAfterConversationDelete(list, index, '.sidebar-chat-open');
      }
    });
    row.append(open, remove);
    return row;
  }));
}

function openConversation(id) {
  const conversation = conversations.find((item) => item.id === id);
  if (!conversation) return;
  if (chatStreaming) startNewChat(false);
  if (id !== activeConversationId) resetComposer();
  activeConversationId = id;
  renderSidebarHistory();
  chatHistory = conversation.messages.slice();
  $('aiMagic-chat-messages').replaceChildren();
  if (!chatHistory.length) $('aiMagic-chat-messages').innerHTML = WELCOME_HTML;
  chatHistory.forEach((message) => chatAppendBubble(message.role, message.text, false, message.sources, message.quote));
  navigateToPage('chat');
  $('aiMagic-chat-input')?.focus();
  scrollChatToBottom();
}

function resetComposer() {
  composerRevision++;
  if (chatVoiceState === 'recording') void stopComposerVoice();
  if (chatVoiceState === 'idle') setVoiceUi('idle');
  $('aiMagic-chat-input').value = '';
  chatAttachedImage = null;
  $('aiMagic-chat-preview-img').removeAttribute('src');
  $('aiMagic-chat-screenshot-preview').style.display = 'none';
  resizeChatInput();
}

function startNewChat(openChat = true) {
  if (chatStreaming) window.api.stopChat();
  cancelPendingStreamRaf();
  chatStreaming = false;
  chatHistory = [];
  activeConversationId = null;
  resetComposer();
  chatStreamBuffer = '';
  chatStreamEl = null;
  chatStreamSources = [];
  chatStreamQuote = null;
  finishChatActivity('Stopped');
  $('aiMagic-chat-messages').innerHTML = WELCOME_HTML;
  setStreamingState(false);
  renderSidebarHistory();
  if (openChat) {
    navigateToPage('chat');
    $('aiMagic-chat-input')?.focus();
  }
}

function chatActivity(message) {
  if (!chatActivityList || !chatActivityState || !message || message === chatActivityState.current) return;
  const previous = chatActivityList.lastElementChild;
  if (previous) previous.classList.remove('active');
  const item = document.createElement('li');
  item.className = 'active';
  item.textContent = String(message);
  chatActivityList.append(item);
  while (chatActivityList.children.length > 8) chatActivityList.firstElementChild.remove();
  chatActivityState.current = message;
  chatActivityState.state.textContent = message;
  const messages = $('aiMagic-chat-messages');
  if (messages) messages.scrollTop = messages.scrollHeight;
}

function finishChatActivity(label = 'Complete') {
  if (!chatActivityState) return;
  const previous = chatActivityList?.lastElementChild;
  if (previous) previous.classList.remove('active');
  chatActivityState.details.classList.remove('is-active');
  chatActivityState.state.textContent = label;
  chatActivityState.details.open = false;
  chatActivityList = null;
  chatActivityState = null;
}

function flushStreamRender() {
  chatStreamRaf = 0;
  if (!chatStreamEl) return;
  chatStreamEl.innerHTML = `${window.AiMagicMessageRenderer.render(chatStreamBuffer, { streaming: true })}<span class="aiMagic-chat-cursor" aria-hidden="true"></span>`;
  enhanceRenderedContent(chatStreamEl);
  const msgsEl = $('aiMagic-chat-messages');
  if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
}

function cancelPendingStreamRaf() {
  if (chatStreamRaf) {
    cancelAnimationFrame(chatStreamRaf);
    chatStreamRaf = 0;
  }
}

function chatChunkReceived(chunk) {
  if (!chatStreamEl) return;
  chatStreamBuffer += chunk;
  if (!chatStreamRaf) {
    chatStreamRaf = requestAnimationFrame(flushStreamRender);
  }
}

function chatStreamDone(fullText) {
  if (!chatStreaming) return;
  cancelPendingStreamRaf();
  setStreamingState(false);
  const finalText = (fullText ?? chatStreamBuffer) || '';
  if (!finalText) {
    finishChatActivity('Stopped');
    if (chatStreamEl) {
      chatStreamEl.innerHTML = '<div style="color:var(--ink-2);font-style:italic;">(Stopped)</div>';
      chatStreamEl = null;
    }
    if (chatHistory[chatHistory.length - 1]?.role === 'user') chatHistory.pop();
    chatStreamBuffer = '';
    saveChatHistory();
    return;
  }
  finishChatActivity('Complete');
  if (chatStreamEl) {
    chatStreamEl.innerHTML = chatRenderMarkdown(finalText);
    enhanceRenderedContent(chatStreamEl);
    appendChatQuote(chatStreamEl, chatStreamQuote);
    appendChatSources(chatStreamEl, chatStreamSources);
    chatStreamEl = null;
  }
  chatHistory.push({ role: 'model', text: finalText, sources: chatStreamSources, quote: chatStreamQuote });
  chatStreamBuffer = '';
  saveChatHistory();
  scrollChatToBottom();
}

function chatStreamError(message) {
  if (!chatStreaming) return;
  cancelPendingStreamRaf();
  setStreamingState(false);
  finishChatActivity('Could not finish');
  if (chatHistory[chatHistory.length - 1]?.role === 'user') {
    chatHistory.pop();
  }
  saveChatHistory();
  if (chatStreamEl) {
    const partial = chatStreamBuffer ? chatRenderMarkdown(chatStreamBuffer) : '';
    chatStreamEl.innerHTML = `${partial}<div class="aiMagic-error">${escapeHtml(message)}</div>`;
    enhanceRenderedContent(chatStreamEl);
    appendChatQuote(chatStreamEl, chatStreamQuote);
    appendChatSources(chatStreamEl, chatStreamSources);
    chatStreamEl = null;
  } else {
    const errRow = document.createElement('div');
    errRow.className = 'aiMagic-chat-message ai';
    errRow.innerHTML = `<div class="aiMagic-chat-message-content"><div class="aiMagic-error">${escapeHtml(message)}</div></div>`;
    $('aiMagic-chat-messages').appendChild(errRow);
  }
  chatStreamBuffer = '';
  chatStreamSources = [];
  chatStreamQuote = null;
  scrollChatToBottom();
}

function attachScreenshot(payload) {
  const dataUrl = typeof payload === 'string' ? payload : payload?.dataUrl;
  if (!dataUrl) return;
  chatAttachedImage = dataUrl;
  $('aiMagic-chat-preview-img').src = dataUrl;
  const labelEl = document.querySelector('.aiMagic-chat-preview-label');
  if (labelEl) {
    const diag = payload?.diagnostics;
    const provider = payload?.provider;
    labelEl.textContent = provider && diag?.width
      ? `Screenshot • ${provider} (${diag.width}×${diag.height})`
      : 'Screenshot attached';
  }
  $('aiMagic-chat-screenshot-preview').style.display = 'flex';
  updateSendAvailability();
}

// ── Markdown Renderer ────────────────────────────────────────────────────────

const chatRenderMarkdown = (text) => window.AiMagicMessageRenderer.render(text);

function enhanceRenderedContent(container) {
  container.querySelectorAll('img').forEach((img) => {
    img.addEventListener('load', () => {
      img.classList.remove('is-loading');
      img.removeAttribute('aria-busy');
    }, { once: true });
    img.addEventListener('error', () => {
      const fallback = document.createElement('span');
      fallback.className = 'aiMagic-image-fallback';
      fallback.textContent = img.alt || 'Image could not be loaded';
      img.replaceWith(fallback);
    }, { once: true });
  });
}

$('aiMagic-chat-messages').addEventListener('click', async (event) => {
  const link = event.target.closest('a[data-external-link="true"]');
  if (link) {
    event.preventDefault();
    window.api.openExternal(link.href).catch(() => {});
    return;
  }
  const btn = event.target.closest('.aiMagic-copy-btn');
  if (!btn || btn.dataset.copying) return;
  btn.dataset.copying = '1';
  const label = btn.querySelector('span');
  const text = window.AiMagicMessageRenderer.decodeCode(btn.dataset.code);
  const copied = await window.AiMagicMessageRenderer.copyCode(
    text,
    (value) => window.api.copyText(value),
    (value) => navigator.clipboard.writeText(value),
  );
  if (!copied) {
    delete btn.dataset.copying;
    label.textContent = 'Copy failed';
    setTimeout(() => { if (btn.isConnected) label.textContent = 'Copy'; }, 1600);
    return;
  }
  label.textContent = 'Copied!';
  setTimeout(() => {
    delete btn.dataset.copying;
    if (btn.isConnected) label.textContent = 'Copy';
  }, 1200);
});
function setVoiceUi(state) {
  chatVoiceState = state;
  const btn = $('aiMagic-chat-mic-btn');
  const status = $('aiMagic-chat-mic-status');
  if (!btn || !status) return;
  status.classList.remove('err');
  btn.classList.toggle('recording', state === 'recording');
  btn.classList.toggle('transcribing', state === 'transcribing');
  btn.disabled = state === 'transcribing';
  if (state === 'recording') {
    status.textContent = 'Listening';
    btn.title = 'Stop recording and transcribe';
  } else if (state === 'transcribing') {
    status.textContent = 'Transcribing audio';
    btn.title = 'Transcribing audio';
  } else {
    status.textContent = '';
    btn.title = 'Start voice to text';
  }
  btn.setAttribute('aria-label', btn.title);
}

function showComposerError(message) {
  const status = $('aiMagic-chat-mic-status');
  status.classList.add('err');
  status.textContent = message;
}

function insertTranscriptIntoInput(text) {
  const input = $('aiMagic-chat-input');
  if (!input || !text) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const needSpaceBefore = before.length > 0 && !/\s$/.test(before);
  const needSpaceAfter = after.length > 0 && !/^\s/.test(after);
  const inserted = (needSpaceBefore ? ' ' : '') + text.trim() + (needSpaceAfter ? ' ' : '');
  input.value = before + inserted + after;
  const cursorPos = before.length + inserted.length;
  input.setSelectionRange(cursorPos, cursorPos);
  resizeChatInput();
  input.focus();
}

$('aiMagic-chat-mic-btn').onclick = async () => {
  if (chatVoiceState === 'transcribing') return;
  if (chatVoiceState === 'idle') {
    voiceComposerRevision = composerRevision;
    setVoiceUi('recording');
    const res = await window.api.startChatVoice().catch(() => null);
    if (!res?.ok) {
      if (chatVoiceState === 'recording') {
        setVoiceUi('idle');
        showComposerError(res?.error || 'Could not start microphone.');
      }
    }
    return;
  }
  if (chatVoiceState === 'recording') {
    await stopComposerVoice();
  }
};

async function stopComposerVoice() {
  setVoiceUi('transcribing');
  const res = await window.api.stopChatVoice().catch(() => null);
  finishComposerVoice(res);
}

function finishComposerVoice(res) {
  if (chatVoiceState !== 'transcribing') return;
  setVoiceUi('idle');
  if (voiceComposerRevision !== composerRevision) return;
  if (res?.ok && res.text) insertTranscriptIntoInput(res.text);
  else if (!res?.ok) showComposerError(res?.error || 'Voice transcription failed.');
}

window.api.onChatVoiceStopping(() => {
  if (chatVoiceState === 'recording') setVoiceUi('transcribing');
});
window.api.onChatVoiceResult(finishComposerVoice);

// ── Wiring ───────────────────────────────────────────────────────────────────

$('aiMagic-chat-send-btn').onclick = chatSend;
$('aiMagic-chat-stop-btn').onclick = () => window.api.stopChat();
$('aiMagic-chat-clear-btn').onclick = () => {
  startNewChat();
};
document.querySelector('[data-new-chat]').addEventListener('click', () => startNewChat());
$('aiMagic-chat-clear-btn').title = 'New chat (Ctrl+L)';
$('aiMagic-chat-clear-btn').setAttribute('aria-label', 'New chat');
$('chat-history-search').addEventListener('input', renderChatHistory);
$('chat-history-new').addEventListener('click', startNewChat);
$('chat-history-clear').addEventListener('click', async () => {
  if (!conversations.length || !await window.confirmFlowAction('Clear chat history?', 'This deletes every saved conversation from this device. This cannot be undone.', 'Delete all')) return;
  try {
    localStorage.setItem(CONVERSATIONS_KEY, '[]');
  } catch {
    $('chat-history-status').textContent = 'Could not clear saved conversations.';
    return;
  }
  conversations = [];
  startNewChat(false);
  try {
    localStorage.removeItem(HISTORY_KEY);
    $('chat-history-status').textContent = 'Chat history cleared.';
  } catch {
    $('chat-history-status').textContent = 'Chat history cleared. Older chat data could not be removed from device storage.';
  }
  renderChatHistory();
});
$('aiMagic-chat-close-btn').onclick = () => window.api.hide();
$('aimagic-window-minimize').onclick = () => window.api.minimize();
const maximizeButton = $('aimagic-window-maximize');
function updateMaximizeButton(maximized) {
  maximizeButton.title = maximized ? 'Restore' : 'Maximize';
  maximizeButton.setAttribute('aria-label', maximized ? 'Restore window' : 'Maximize window');
  maximizeButton.setAttribute('aria-pressed', String(maximized));
  maximizeButton.innerHTML = maximized
    ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M8 5h11v11"/><path d="M16 8H5v11h11V8Z"/></svg>'
    : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="1"/></svg>';
}
maximizeButton.onclick = () => window.api.toggleMaximize();
window.api.onMaximized(updateMaximizeButton);
window.api.isMaximized().then(updateMaximizeButton).catch(() => {});
$('aiMagic-chat-camera-btn').onclick = async () => {
  const revision = composerRevision;
  const res = await window.api.capture().catch(() => null);
  if (revision !== composerRevision) return;
  if (res && res.success && res.dataUrl) {
    attachScreenshot(res);
  } else {
    showComposerError(res?.error || 'Failed to capture screen.');
  }
};
$('aiMagic-chat-preview-remove').onclick = () => {
  chatAttachedImage = null;
  $('aiMagic-chat-screenshot-preview').style.display = 'none';
  updateSendAvailability();
};

const inputEl = $('aiMagic-chat-input');
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    chatSend();
  }
});
inputEl.addEventListener('input', resizeChatInput);

window.api.onShown(() => {
  focusChatInput();
});
window.api.onChunk(chatChunkReceived);
window.api.onActivity((event) => chatActivity(event?.message));
window.api.onSources((sources) => { chatStreamSources = Array.isArray(sources) ? sources : []; });
window.api.onMarketQuote((quote) => { chatStreamQuote = quote; });
window.api.onDone(chatStreamDone);
window.api.onError(chatStreamError);
window.api.onRevoked(() => {
  $('aimagic-key-banner').hidden = false;
  acctSay('Your session ended. Please sign in again.', true);
});
window.api.onScreenshot((payload) => {
  if (chatStreaming) return;
  navigateToPage('chat');
  attachScreenshot(payload);
  chatSend();
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || recordingShortcutId || !$('dialog').hidden) return;
  const activeElement = document.activeElement;
  const editing = activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
  const isRecordingFlowKey = !!document.querySelector('button.rec');
  if (e.ctrlKey && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    startNewChat();
  } else if (e.ctrlKey && e.key === ',') {
    e.preventDefault();
    navigateToPage('settings');
  } else if (e.key === 'Escape' && $('dialog')?.hidden && !isRecordingFlowKey && !editing) {
    window.api.hide();
  }
});

try {
  const savedConversations = JSON.parse(localStorage.getItem(CONVERSATIONS_KEY) || 'null');
  if (Array.isArray(savedConversations)) {
    conversations = savedConversations.filter((item) => item && typeof item.id === 'string' && Array.isArray(item.messages)).map((item) => ({
      id: item.id,
      title: String(item.title || 'Previous conversation'),
      createdAt: String(item.createdAt || ''),
      updatedAt: String(item.updatedAt || item.createdAt || ''),
      messages: item.messages.filter((message) => message && ['user', 'model'].includes(message.role) && typeof message.text === 'string'),
    }));
  } else {
    const legacy = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (Array.isArray(legacy) && legacy.length) {
      const first = legacy.find((item) => item?.role === 'user' && item.text);
      const now = new Date().toISOString();
      conversations = [{ id: `legacy-${Date.now()}`, title: String(first?.text || 'Previous conversation').slice(0, 90), createdAt: now, updatedAt: now, messages: legacy }];
      try {
        localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
      } catch {
        reportHistoryError('Previous conversations could not be migrated. Device storage may be full.');
      }
    }
  }
  conversations.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
  renderChatHistory();
  if (conversations.length) openConversation(conversations[0].id);
} catch {
  $('chat-history-status').textContent = 'Could not load saved conversations.';
}
