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

  // Version 2 stores only explicit tool lifecycle events and measured model output rate.
  const TOOL_VERSION = 2;
  const TOOL_OUTCOMES = new Set(['done', 'failed', 'cancelled', 'unknown']);
  const measuredMs = value => Number.isFinite(value) && value >= 0 ? value : null;
  function parseMetrics(value) {
    if (!value || !Number.isSafeInteger(value.outputTokens) || value.outputTokens <= 0 ||
        !Number.isFinite(value.elapsedMs) || value.elapsedMs <= 0 ||
        !Number.isFinite(value.tokensPerSecond) || value.tokensPerSecond <= 0) return null;
    const rate = value.outputTokens * 1000 / value.elapsedMs;
    if (!Number.isFinite(rate) || Math.abs(rate - value.tokensPerSecond) > Math.max(0.01, rate * 0.01)) return null;
    return { outputTokens: value.outputTokens, elapsedMs: value.elapsedMs, tokensPerSecond: value.tokensPerSecond };
  }
  function metricText(metrics) {
    const rate = metrics.tokensPerSecond;
    return `${rate < 0.1 ? '<0.1' : rate.toLocaleString(undefined, { maximumFractionDigits: 1 })} tokens/s`;
  }
  const monotonicNow=()=>typeof performance==='object'&&typeof performance.now==='function'?performance.now():Date.now();
  class ToolActivityModel {
    constructor(now = monotonicNow) {
      this.now=now;
      this.startedAt=now();
      this.endedAt=null;
      this.steps = [];
      this.indices = new Map();
      this.outcome = null;
      this.metrics = null;
    }
    get finished() { return this.outcome !== null; }
    tool(event) {
      if (this.finished || !event || typeof event.id !== 'string' || !event.id || event.id.length > 256) return -1;
      const index = this.indices.get(event.id);
      if (event.kind==='skill') {
        const label=typeof event.label==='string'?cleanLabel(event.label):'';
        if(index!==undefined||event.phase!=='finish'||event.status!=='done'||!label.startsWith('Skill selected: ')||this.steps.length>=MAX_STEPS)return -1;
        this.indices.set(event.id,this.steps.length);
        this.steps.push({label,kind:'skill',status:'done',ms:null});
        return this.steps.length-1;
      }
      if (event.phase === 'start') {
        const label = typeof event.label === 'string' ? cleanLabel(event.label) : '';
        if (index !== undefined || !label || this.steps.length >= MAX_STEPS) return -1;
        this.indices.set(event.id, this.steps.length);
        this.steps.push({ label, status: 'active', ms: null });
        return this.steps.length - 1;
      }
      if (event.phase !== 'finish') return -1;
      if (index === undefined) {
        // Some native tool evidence is available only when the provider replies. Record
        // that observed receipt without inventing a start time or elapsed duration.
        const label = typeof event.label === 'string' ? cleanLabel(event.label) : '';
        if (!label || !TOOL_OUTCOMES.has(event.status) || this.steps.length >= MAX_STEPS) return -1;
        this.indices.set(event.id, this.steps.length);
        this.steps.push({ label, status: event.status, ms: measuredMs(event.durationMs) });
        return this.steps.length - 1;
      }
      if (this.steps[index].status !== 'active') return -1;
      const step = this.steps[index];
      if(typeof event.label==='string'&&event.label.startsWith(step.label+' — '))step.label=cleanLabel(event.label);
      step.status = TOOL_OUTCOMES.has(event.status) ? event.status : 'unknown';
      step.ms = measuredMs(event.durationMs);
      return index;
    }
    setMetrics(value) {
      if (!this.finished) this.metrics = parseMetrics(value);
    }
    elapsedMs() { return Math.max(0, (this.endedAt ?? this.now())-this.startedAt); }
    snapshot() { return { outcome: this.outcome, steps: this.steps.map(s => ({ ...s })), metrics: this.metrics, elapsedMs: this.elapsedMs() }; }
    finish(outcome = 'done') {
      if (!this.finished) {
        this.outcome = OUTCOMES.has(outcome) ? outcome : 'done';
        this.endedAt=this.now();
        for (const step of this.steps) if (step.status === 'active') {
          step.status = this.outcome === 'cancelled' ? 'cancelled' : 'unknown';
        }
        if (this.outcome !== 'done') this.metrics = null;
      }
      return this.snapshot();
    }
    toJSON() {
      return this.finished ? { v: TOOL_VERSION, ...this.snapshot() } : null;
    }
  }
  // Do not interpret legacy generic stage logs as tool receipts.
  function parseToolSnapshot(raw) {
    if (!raw || raw.v !== TOOL_VERSION || !OUTCOMES.has(raw.outcome) || !Array.isArray(raw.steps)) return null;
    const steps = raw.steps.slice(0, MAX_STEPS).map(s => ({
      label: typeof s?.label === 'string' ? cleanLabel(s.label) : '',
      ...(s?.kind==='skill'&&s?.status==='done'&&typeof s?.label==='string'&&s.label.startsWith('Skill selected: ')?{kind:'skill'}:{}),
      status: TOOL_OUTCOMES.has(s?.status) ? s.status : 'unknown', ms: s?.kind==='skill'?null:measuredMs(s?.ms),
    }));
    if (steps.some(s => !s.label)) return null;
    const metrics = raw.outcome === 'done' ? parseMetrics(raw.metrics) : null;
    const elapsedMs=measuredMs(raw.elapsedMs);
    return steps.length || metrics || elapsedMs!==null ? { outcome: raw.outcome, steps, metrics, ...(elapsedMs!==null?{elapsedMs}:{}) } : null;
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
      this.toolMode = options.mode === 'tools';
      this.model = options.snapshot ? null : this.toolMode ? new ToolActivityModel(options.now) : new ActivityModel(options.now);
      this.rows = [];
      this.open = false;
      this.id = `wl-${++uid}`;
      this._build();
      if (options.snapshot) this._paintFinished(options.snapshot);
      else if (this.toolMode) {
        this._paintToolSummary(this.model.snapshot(), false);
        this.resumeElapsed();
      }
    }

    /** A finished view from saved data, or null if the data is not usable. */
    static restore(raw, mode) {
      const snapshot = mode === 'tools' ? parseToolSnapshot(raw) : parseSnapshot(raw);
      return snapshot ? new ActivityView({ snapshot, mode }) : null;
    }

    /** Reports a step that has started. */
    step(label) {
      if (this.toolMode || !this.model || !this.model.step(label)) return false;
      const text = this.model.current.label;
      this._setText(text);
      this.sr.textContent = text;
      // Only the prior active row and the new row changed. Avoid a snapshot and rewriting all
      // completed rows for every event; the final paint will add their measured durations.
      const steps = this.model.steps;
      this._paintRows({ steps }, false, Math.max(0, steps.length - 2));
      return true;
    }

    tool(event) {
      if (!this.toolMode || !this.model) return false;
      const i = this.model.tool(event);
      if (i < 0) return false;
      if(event?.phase==='start')this.workingLabel=null;
      const steps = this.model.steps;
      this._paintRows({ steps }, false, i, i + 1);
      this._paintToolSummary({ steps }, false);
      // Actual receipts are useful only when visible. Open on the first real
      // receipt, but respect an explicit collapse throughout this answer.
      if(!this.userChangedOpen&&!this.open)this.setOpen(true);
      return true;
    }

    setMetrics(value) {
      if (this.toolMode && this.model) this.model.setMetrics(value);
    }
    setWorkingLabel(value) {
      if(!this.toolMode||!this.model||this.model.finished||!['Synthesizing retrieved sources','Waiting for available AI capacity',null].includes(value))return;
      this.workingLabel=value;this._paintToolSummary(this.model.snapshot(),false);
    }

    outputStarted() {
      if (!this.toolMode || this.startedOutput) return;
      this.startedOutput = true;
      // Keep a time-only header through first output; no fake steps are added.
      if (!this.model?.steps.length) this._paintToolSummary(this.model.snapshot(), false);
    }
    /** Ends the log with 'done', 'failed' or 'cancelled' and returns the saved form (null if there was no step). */
    finish(outcome) {
      if (!this.model || this.model.finished) return this.model?.toJSON() ?? null;
      this._stopElapsedTimer();
      const snapshot = this.model.finish(outcome);
      if (!this.toolMode && !snapshot.steps.length && !snapshot.metrics) {
        this.el.hidden = true;
        this.sr.textContent = '';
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
      if(this.toolMode){this.empty=make('p','wl-empty','No tool calls or skills reported yet.');this.empty.hidden=true;inner.append(this.empty);}
      inner.append(this.list);
      this.panel.append(inner);

      this.el.append(this.head, this.sr, this.panel);
      if (this.toolMode) {
        this.el.classList.add('wl-tools');
        this.loading = make('span', 'wl-loading');
        this.loadingText=make('span', '', 'Working');
        this.loading.append(make('span', 'wl-orb'), this.loadingText);
        this.loading.setAttribute('aria-hidden', 'true');
        this.metric = make('span', 'wl-metric');
        this.metric.hidden = true;
        this.elapsed=make('span','wl-elapsed');
        this.elapsed.setAttribute('role','timer');
        this.elapsed.setAttribute('aria-live','off');
        this.elapsed.title='Elapsed time for this request';
        this.statusRow=make('div','wl-status-row');
        this.el.insertBefore(this.statusRow,this.head);
        this.statusRow.append(this.loading,this.head,this.elapsed);
        this.el.insertBefore(this.metric, this.panel);
      }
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

    _paintRows(snapshot, finished, start = 0, end = snapshot.steps.length) {
      for (let i = start; i < end; i++) {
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
          if(step.kind==='skill')row.li.dataset.kind='skill';
        }
        if (row.label.textContent !== step.label) {
          row.label.textContent = step.label;
          row.label.title = step.label;
        }
        if (row.li.dataset.status !== step.status) {
          row.li.dataset.status = step.status;
          row.state.textContent = step.status === 'failed' ? 'Failed: ' : step.status === 'cancelled' ? 'Stopped: ' : step.status === 'unknown' ? 'Outcome unconfirmed: ' : this.toolMode && step.status === 'active' ? 'Running: ' : '';
        }
        // Legacy steps show durations on completion; tool mode uses each measured receipt.
        if (finished || this.toolMode) row.time.textContent = step.ms != null ? formatDuration(step.ms) : '';
        if (this.toolMode && step.status === 'unknown') row.time.textContent += (step.ms != null ? ' · ' : '') + 'Unconfirmed';
      }
      this.head.disabled = this.toolMode ? !snapshot.steps.length : !finished && snapshot.steps.length < 2;
    }

    resumeElapsed(){
      if(!this.toolMode||!this.model||this.model.finished)return;
      this._paintElapsed(this.model.elapsedMs());
      if(this.elapsedTimer!==undefined)return;
      this.elapsedTimer=setInterval(()=>{
        if(!this.el.isConnected||!this.model||this.model.finished){this._stopElapsedTimer();return;}
        this._paintElapsed(this.model.elapsedMs());
      },1000);
      this.elapsedTimer?.unref?.();
    }
    _stopElapsedTimer(){
      if(this.elapsedTimer!==undefined){clearInterval(this.elapsedTimer);this.elapsedTimer=undefined;}
    }

    _paintElapsed(ms){
      if(!this.elapsed)return;
      const text=formatDuration(ms);
      this.elapsed.hidden=!text;
      if(this.elapsed.textContent!==text)this.elapsed.textContent=text;
    }

    _paintToolSummary(snapshot, finished) {
      const steps = snapshot.steps;
      const count = steps.length;
      const skills=steps.filter(s=>s.kind==='skill');
      const toolCount=count-skills.length;
      const active = steps.findLast(s => s.status === 'active');
      const elapsedMs=finished?snapshot.elapsedMs:this.model?.elapsedMs();
      const measured=Number.isFinite(elapsedMs)&&elapsedMs>=0;
      this.el.hidden = !count && finished && !snapshot.metrics && !measured;
      this.loading.hidden = !finished || count > 0 || !measured;
      this.loadingText.textContent=finished?(snapshot.outcome==='cancelled'?'Stopped':snapshot.outcome==='failed'?'Failed':'Worked'):'Working';
      this._paintElapsed(elapsedMs);
      this.head.hidden = !count&&finished;
      this.head.disabled = !count&&finished;
      this.panel.hidden = !count&&finished;
      this.empty.hidden = count>0||finished;
      this.metric.hidden = !finished || !snapshot.metrics;
      if (!this.metric.hidden) {
        this.metric.textContent = metricText(snapshot.metrics);
        this.metric.title = 'Observed output tokens divided by the final answer model stream duration (including startup/network; excludes tools)';
      }
      const skillSummary=skills.length===1?skills[0].label:skills.length?`${skills.length} skills`:'';
      const summary = toolCount ? `${toolCount} ${toolCount === 1 ? 'tool call' : 'tool calls'}` : '';
      const outcomes = ['failed', 'cancelled', 'unknown'].flatMap(status => {
        const n = steps.filter(s => s.status === status).length;
        return n ? [`${n} ${status === 'unknown' ? 'unconfirmed' : status === 'cancelled' ? 'stopped' : 'failed'}`] : [];
      });
      const label = [!finished ? (this.workingLabel||active?.label||null) : null, skillSummary, summary, ...outcomes].filter(Boolean).join(' · ');
      if (count||!finished) {
        this._setText(label||'Working');
        this.head.setAttribute('aria-label', `${label||'Working; no tool calls or skills reported yet'}; toggle activity history`);
      }
      this.sr.textContent = [label || (!finished?'Working':this.loading.hidden?'':this.loadingText.textContent), finished&&measured?'Elapsed '+formatDuration(elapsedMs):'', !this.metric.hidden ? this.metric.textContent : ''].filter(Boolean).join(' · ');
    }

    _paintFinished(snapshot) {
      if (this.toolMode) {
        this.el.dataset.state = snapshot.outcome;
        this._paintRows(snapshot, true);
        if (!this.userChangedOpen) this.setOpen(snapshot.steps.length>0);
        this._paintToolSummary(snapshot, true);
        return;
      }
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

  return { ActivityModel, ToolActivityModel, ActivityView, formatDuration, summarize, parseSnapshot, parseToolSnapshot, parseMetrics, metricText };
});
