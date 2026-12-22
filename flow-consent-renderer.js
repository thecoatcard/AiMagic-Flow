'use strict';
(() => {
  const root = document.documentElement;
  const theme = new URLSearchParams(location.search).get('theme');
  const palettes = ['coatcard-dark','coatcard-light','dark-modern-like','solarized-dark-like','monokai-like','high-contrast'];
  if (palettes.includes(theme)) root.dataset.palette = theme;
  if (theme !== 'system') root.classList.add(theme === 'light' || theme === 'coatcard-light' ? 'theme-light' : 'theme-dark');
  // Install the theme before styles and first paint; bind controls after parsing.
  window.addEventListener('DOMContentLoaded', () => {
  const cancel = document.getElementById('cancel');
  const enable = document.getElementById('enable');
  let answered = false;
  function finish(accepted) {
    if (answered) return;
    answered = true;
    cancel.disabled = enable.disabled = true;
    window.flowConsent.answer(accepted);
  }
  cancel.addEventListener('click', () => finish(false));
  enable.addEventListener('click', () => finish(true));
  document.getElementById('consent-scrim').addEventListener('mousedown', event => {
    if (event.target.id === 'consent-scrim') finish(false);
  });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    if (event.key === 'Tab') {
      event.preventDefault();
      (document.activeElement === cancel ? enable : cancel).focus();
    }
  });
  cancel.focus();
  }, { once: true });
})();
