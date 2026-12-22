/*
 * Chat activity indicator.
 *
 * While a reply is being prepared it is one quiet line: a breathing orb and the current step, with earlier steps
 * kept in a history behind a chevron. When the reply is done it becomes a compact summary ("Worked for 12s · 4 steps")
 * that opens into a timeline with a duration per step.
 *
 * Two parts:
 *   ActivityModel  pure logic, no DOM. Records the steps that really happen and how long each took.
 *   ActivityView   the DOM component. It only mirrors what the model records.
 *
 * Nothing here invents a step or waits on a timer. A step exists because the caller reported it, and only the
 * user-facing label is kept, never model reasoning. A finished log serializes to a small JSON object so it can be
 * saved with the message and drawn again later.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AimagicActivity = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OUTCOMES = new Set(['done', 'failed', 'cancelled']);
  const MAX_STEPS = 50;
  const MAX_LABEL = 140;
  const SNAPSHOT_VERSION = 1;

  function cleanLabel(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  }

  /** "<1s", "12s", "1m 5s", "2m", "1h 2m". Rounds to the nearest second first, so 59.6s reads "1m". */
  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return '<1s';
    let seconds = Math.round(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60);
    seconds -= minutes * 60;
    if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
    if (minutes) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
    return `${seconds}s`;
  }

  /** The one-line summary shown once the work is over. */
  function summarize(outcome, ms, stepCount) {
    const lead = outcome === 'failed' ? 'Failed after' : outcome === 'cancelled' ? 'Stopped after' : 'Worked for';
    return `${lead} ${formatDuration(ms)} · ${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`;
  }

  class ActivityModel {
    constructor(now = Date.now) {
      this.now = now;
      this.startedAt = now();
      this.endedAt = null;
      this.outcome = null;
      this.steps = [];
    }

    get finished() {
      return this.outcome !== null;
    }

    get current() {
      return this.finished ? null : this.steps[this.steps.length - 1] || null;
    }

    /** Records a step that has just started and closes the previous one. Returns true if the log changed. */
    step(label) {
      const text = cleanLabel(label);
      if (this.finished || !text || this.steps.length >= MAX_STEPS) return false;
      const last = this.current;
      if (last && last.label === text) return false;
      const t = this.now();
      if (last) {
        last.endedAt = t;
        last.status = 'done';
      }
      this.steps.push({ label: text, startedAt: t, endedAt: null, status: 'active' });
      return true;
    }

    /** Ends the log. The step that was running takes the outcome, so a failure points at the right line. */
    finish(outcome = 'done') {
      if (this.finished) return this.snapshot();
      const final = OUTCOMES.has(outcome) ? outcome : 'done';
      const t = this.now();
      const last = this.steps[this.steps.length - 1];
      if (last) {
        last.endedAt = t;
        last.status = final;
      }
      this.endedAt = t;
      this.outcome = final;
      return this.snapshot();
    }

    totalMs() {
      return Math.max(0, (this.endedAt ?? this.now()) - this.startedAt);
    }

    /** What the view draws. The running step has no duration yet. */
    snapshot() {
      return {
        outcome: this.outcome,
        ms: this.finished ? this.totalMs() : null,
        steps: this.steps.map((s) => ({
          label: s.label,
          ms: s.endedAt == null ? null : Math.max(0, s.endedAt - s.startedAt),
          status: s.status,
        })),
      };
    }

    /** The saved form. Only a finished log is worth keeping. */
    toJSON() {
      return this.finished ? { v: SNAPSHOT_VERSION, ...this.snapshot() } : null;
    }
  }

  /** Reads a saved log back. Anything malformed returns null instead of throwing, so old or edited data cannot break a chat. */
  function parseSnapshot(raw) {
    if (!raw || typeof raw !== 'object' || raw.v !== SNAPSHOT_VERSION) return null;
    if (!OUTCOMES.has(raw.outcome) || !Array.isArray(raw.steps) || !raw.steps.length) return null;
    const steps = raw.steps.slice(0, MAX_STEPS).map((s) => ({
      label: cleanLabel(s?.label),
      ms: Number.isFinite(s?.ms) && s.ms >= 0 ? s.ms : null,
      status: s?.status === 'failed' || s?.status === 'cancelled' ? s.status : 'done',
    }));
    if (steps.some((s) => !s.label)) return null;
    const ms = Number.isFinite(raw.ms) && raw.ms >= 0 ? raw.ms : steps.reduce((sum, s) => sum + (s.ms || 0), 0);
    return { outcome: raw.outcome, ms, steps };
  }

  /* ------------------------------------------------------------------------------------------------ view */

  let uid = 0;
  const LEAVE_MS = 320;

  function reducedMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  class ActivityView {
    /**
     * @param {object} [options]
     * @param {object} [options.snapshot] a parsed, finished log: the view starts in the completed state
     * @param {() => number} [options.now] clock for the model, mainly for tests
     */
    constructor(options = {}) {
      this.model = options.snapshot ? null : new ActivityModel(options.now);
      this.rows = [];
      this.open = false;
      this.id = `wl-${++uid}`;
      this._build();
      if (options.snapshot) this._paintFinished(options.snapshot);
    }

    /** A finished view from saved data, or null if the data is not usable. */
    static restore(raw) {
      const snapshot = parseSnapshot(raw);
      return snapshot ? new ActivityView({ snapshot }) : null;
    }

    /** Reports a step that has started. */
    step(label) {
      if (!this.model || !this.model.step(label)) return false;
      const text = this.model.current.label;
      this._setText(text);
      this.sr.textContent = text;
      // Only the prior active row and the new row changed. Avoid a snapshot and rewriting all
      // completed rows for every event; the final paint will add their measured durations.
      const steps = this.model.steps;
      this._paintRows({ steps }, false, Math.max(0, steps.length - 2));
      return true;
    }

    /** Ends the log with 'done', 'failed' or 'cancelled' and returns the saved form (null if there was no step). */
    finish(outcome) {
      if (!this.model || this.model.finished) return this.model?.toJSON() ?? null;
      const snapshot = this.model.finish(outcome);
      if (!snapshot.steps.length) {
        this.el.hidden = true;
        return null;
      }
      this._paintFinished(snapshot);
      return this.model.toJSON();
    }

    setOpen(open, fromUser = false) {
      if (fromUser) this.userChangedOpen = true;
      this.open = Boolean(open);
      this.head.setAttribute('aria-expanded', String(this.open));
      this.panel.classList.toggle('is-open', this.open);
      this.panel.inert = !this.open;
    }

    _build() {
      const doc = document;
      const make = (tag, className, text) => {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
      };
      this._make = make;

      this.el = make('div', 'wl');
      this.el.dataset.state = 'working';

      this.head = make('button', 'wl-head');
      this.head.type = 'button';
      this.head.setAttribute('aria-expanded', 'false');
      this.head.setAttribute('aria-controls', this.id);
      this.head.disabled = true; // nothing to open until a step has finished
      this.head.addEventListener('click', () => this.setOpen(!this.open, true));

      const chev = make('span', 'wl-chev');
      const orb = make('span', 'wl-orb');
      chev.setAttribute('aria-hidden', 'true');
      orb.setAttribute('aria-hidden', 'true');
      this.stack = make('span', 'wl-stack');
      this.stack.setAttribute('aria-hidden', 'true');
      this.head.append(chev, orb, this.stack);

      // The animated text is hidden from assistive tech; this line carries the same words, announced politely.
      this.sr = make('span', 'wl-sr');
      this.sr.setAttribute('role', 'status');
      this.sr.setAttribute('aria-live', 'polite');

      this.panel = make('div', 'wl-panel');
      this.panel.id = this.id;
      this.panel.inert = true;
      const inner = make('div', 'wl-panel-inner');
      this.list = make('ol', 'wl-timeline');
      inner.append(this.list);
      this.panel.append(inner);

      this.el.append(this.head, this.sr, this.panel);
    }

    /** Swaps the visible text. The old line slides up and blurs out while the new one rises in, in one grid cell, so nothing moves. */
    _setText(text) {
      const shown = this.shownText;
      // A burst of tool events can outpace the transition. Keep at most one outgoing node/timer.
      if (this.leaving) {
        this.leaving.remove();
        clearTimeout(this.leaveTimer);
        this.leaving = null;
      }
      if (shown && shown.textContent === text) return;
      const next = this._make('span', 'wl-text', text);
      if (shown) {
        if (reducedMotion()) {
          shown.remove();
        } else {
          next.classList.add('is-enter');
          shown.classList.add('is-leave');
          this.leaving = shown;
          const drop = () => {
            if (this.leaving !== shown) return;
            shown.remove();
            clearTimeout(this.leaveTimer);
            this.leaving = null;
          };
          shown.addEventListener('animationend', drop, { once: true });
          this.leaveTimer = setTimeout(drop, LEAVE_MS + 120); // hidden windows may not animate
        }
      }
      this.stack.append(next);
      this.shownText = next;
    }

    _paintRows(snapshot, finished, start = 0) {
      for (let i = start; i < snapshot.steps.length; i++) {
        const step = snapshot.steps[i];
        let row = this.rows[i];
        if (!row) {
          const li = this._make('li', 'wl-step');
          li.style.setProperty('--i', String(i));
          const icon = this._make('span', 'wl-icon');
          icon.setAttribute('aria-hidden', 'true');
          const state = this._make('span', 'wl-sr');
          const label = this._make('span', 'wl-step-label');
          const time = this._make('span', 'wl-step-time');
          li.append(icon, state, label, time);
          this.list.append(li);
          row = this.rows[i] = { li, state, label, time };
          row.label.textContent = step.label;
          row.label.title = step.label;
        }
        if (row.li.dataset.status !== step.status) {
          row.li.dataset.status = step.status;
          row.state.textContent = step.status === 'failed' ? 'Failed: ' : step.status === 'cancelled' ? 'Stopped: ' : '';
        }
        // No clock while it is still working. Durations appear with the summary.
        if (finished) row.time.textContent = step.ms != null ? formatDuration(step.ms) : '';
      }
      this.head.disabled = !finished && snapshot.steps.length < 2;
    }

    _paintFinished(snapshot) {
      this.el.dataset.state = snapshot.outcome;
      const summary = summarize(snapshot.outcome, snapshot.ms, snapshot.steps.length);
      this._paintRows(snapshot, true);
      // Keep completed chat compact unless the user deliberately left the timeline open.
      if (!this.userChangedOpen) this.setOpen(false);
      this._setText(summary);
      this.sr.textContent = summary;
      this.head.disabled = false;
    }
  }

  return { ActivityModel, ActivityView, formatDuration, summarize, parseSnapshot };
});
