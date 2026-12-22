// Page agent. Injected into the authorized page by Playwright and by the Chrome extension.
// It reads accessible controls and resolves them again by role, name and index, so refs survive navigation.
// Everything it returns is untrusted page data. No cookies, storage or password values leave the page.
(function () {
  if (globalThis.__flowAgent) return;

  const SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary', '[role]',
    '[contenteditable=""]', '[contenteditable="true"]', 'h1', 'h2', 'h3', 'h4', 'tr', 'li', 'p',
  ].join(',');
  const MAX_CONTROLS = 120;
  const INTERACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'password', 'slider', 'menuitem', 'tab', 'switch', 'option']);

  const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').split(/\s+/)[0].toLowerCase();
    if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'tr') return 'row';
    if (tag === 'li') return 'listitem';
    if (tag === 'p') return 'paragraph';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'hidden') return '';
      if (t === 'password') return 'password';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'search') return 'searchbox';
      if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return '';
  }

  function textOfIds(el, attr) {
    return (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)).filter(Boolean).map((n) => n.textContent).join(' ');
  }

  function nameOf(el, role) {
    let n = el.getAttribute('aria-label') || textOfIds(el, 'aria-labelledby');
    if (!n && el.labels && el.labels.length) n = Array.from(el.labels).map((l) => l.textContent).join(' ');
    if (!n && el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes((el.type || '').toLowerCase())) n = el.value;
    if (!n && el.tagName === 'IMG') n = el.alt;
    if (!n && (role === 'link' || role === 'button' || INTERACTIVE.has(role) || role === 'heading' || role === 'row' || role === 'listitem' || role === 'paragraph')) {
      n = el.innerText || el.textContent;
    }
    if (!n) n = el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '';
    return clip(n, 120);
  }

  function visible(el) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && el.getAttribute('aria-hidden') !== 'true';
  }

  function valueOf(el, role) {
    if (role === 'password') return undefined;
    if (role === 'checkbox' || role === 'radio') return el.checked ? 'checked' : 'unchecked';
    if (el.tagName === 'SELECT') return clip(el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : '', 80);
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return clip(el.value, 80);
    return undefined;
  }

  function collect() {
    const seen = new Map();
    const out = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      const role = roleOf(el);
      if (!role || !visible(el)) continue;
      const name = nameOf(el, role);
      if (!name && !INTERACTIVE.has(role)) continue;
      const key = role + '|' + name;
      const nth = seen.get(key) || 0;
      seen.set(key, nth + 1);
      out.push({ el, role, name, nth });
      if (out.length >= MAX_CONTROLS) break;
    }
    return out;
  }

  globalThis.__flowAgent = {
    snapshot() {
      return {
        url: location.href,
        title: clip(document.title, 160),
        controls: collect().map((c) => {
          const item = { role: c.role, name: c.name, nth: c.nth };
          const v = valueOf(c.el, c.role);
          if (v !== undefined && v !== '') item.value = v;
          return item;
        }),
      };
    },
    find(role, name, nth) {
      const hit = collect().find((c) => c.role === role && c.name === name && c.nth === nth);
      return hit ? hit.el : null;
    },
    // For the extension: scroll into view and return the click point, or null.
    locate(role, name, nth) {
      const el = this.find(role, name, nth);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    },
    // For the extension: focus the field and select its text. Returns 'select', 'text' or null.
    prepareFill(role, name, nth) {
      const el = this.find(role, name, nth);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      if (el.tagName === 'SELECT') return 'select';
      if (typeof el.select === 'function') el.select();
      return 'text';
    },
    setSelect(role, name, nth, label) {
      const el = this.find(role, name, nth);
      if (!el || el.tagName !== 'SELECT') return false;
      const opt = Array.from(el.options).find((o) => o.text.trim() === label || o.value === label);
      if (!opt) return false;
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
  };
})();
