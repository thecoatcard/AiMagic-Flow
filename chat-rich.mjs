// Rich blocks in chat answers: charts (drawn here as SVG), sandboxed widgets and Mermaid diagrams.
// Pure string and DOM code with no network access. The Markdown renderer decides when to call it.

const PALETTE = ['#3b82f6', '#22c55e', '#f97316', '#eab308', '#a855f7', '#14b8a6', '#ec4899', '#94a3b8'];
const CHART_TYPES = new Set(['bar', 'line', 'scatter', 'pie', 'donut']);
const MAX_SERIES = 8;
const MAX_POINTS = 200;
const W = 640;
const H = 320;
const PAD = { left: 56, right: 18, top: 14, bottom: 34 };

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

const isNum = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value)<=Number.MAX_SAFE_INTEGER/2 && (value===0||Math.abs(value)>=1e-100);
const text = (value, max = 120) => (typeof value === 'string' ? value.slice(0, max) : '');

/** Reads a chart block. Returns a clean spec, or null when it is not usable (the block then shows as code). */
export function parseChartSpec(source) {
  let raw;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || !CHART_TYPES.has(raw.type)) return null;
  const list = Array.isArray(raw.series) ? raw.series : [];
  if (!list.length || list.length > MAX_SERIES) return null;
  const scatter = raw.type === 'scatter';
  const series = [];
  for (const item of list) {
    if (!item || !Array.isArray(item.data) || !item.data.length || item.data.length > MAX_POINTS) return null;
    const data = scatter
      ? item.data.map((pair) => (Array.isArray(pair) && pair.length===2 && isNum(pair[0]) && isNum(pair[1]) ? [pair[0], pair[1]] : null))
      : item.data.map((value) => (isNum(value) ? value : null));
    if (data.some((value) => value === null)) return null;
    series.push({ name: text(item.name, 60), data });
  }
  let labels = [];
  if (!scatter) {
    const count=series[0].data.length;
    if(!Array.isArray(raw.labels)||raw.labels.length!==count||series.some(s=>s.data.length!==count))return null;
    if(raw.labels.some(label=>!(typeof label==='string'||typeof label==='number'&&Number.isFinite(label))||!String(label).trim()||String(label).length>40))return null;
    labels=raw.labels.map(String);
  }
  if ((raw.type === 'pie' || raw.type === 'donut') && (series.length!==1||series[0].data.some(value=>value<0)||!series[0].data.some(value=>value>0))) return null;
  return { type: raw.type, title: text(raw.title), subtitle: text(raw.subtitle, 200), unit: text(raw.unit, 12), xLabel: text(raw.xLabel, 40), labels, series };
}

function niceStep(range, target) {
  const rough = range / target;
  const power = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

function niceScale(min, max) {
  if (min === max) { max = min + 1; }
  const step = niceStep(max - min, 4);
  const low = Math.floor(min / step) * step;
  const high = Math.ceil(max / step) * step;
  // Bound tick generation; floating point rounding must never stall a loop.
  const ticks=[];
  const count=Math.min(12,Math.max(1,Math.round((high-low)/step)));
  for(let i=0;i<=count;i++)ticks.push(Number((low+i*step).toPrecision(12)));
  return { min: low, max: high, ticks };
}

function compact(value) {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${+(value / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${+(value / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${+(value / 1e3).toFixed(1)}K`;
  if(abs>0&&abs<0.01)return value.toExponential(1);
  return String(+value.toFixed(2));
}

const exact = value => String(value);
const color = (index) => { const i = index % PALETTE.length; return "var(--chart-series-"+(i+1)+", "+PALETTE[i]+")"; };
const attr = (value) => escapeHtml(value);

function legend(items) {
  return `<div class="aiMagic-chart-legend">${items.map((item, index) => `<span><i style="background:${color(index)}"></i>${escapeHtml(item)}</span>`).join('')}</div>`;
}

function axisBox(scaleY, fmt) {
  const sy = (value) => PAD.top + (1 - (value - scaleY.min) / (scaleY.max - scaleY.min)) * (H - PAD.top - PAD.bottom);
  const grid = scaleY.ticks.map((tick) => `<line class="aiMagic-chart-grid" x1="${PAD.left}" x2="${W - PAD.right}" y1="${sy(tick).toFixed(1)}" y2="${sy(tick).toFixed(1)}"/><text class="aiMagic-chart-axis" x="${PAD.left - 8}" y="${(sy(tick) + 4).toFixed(1)}" text-anchor="end">${escapeHtml(fmt(tick))}</text>`).join('');
  return { sy, grid };
}

function categoryChart(spec) {
  const values = spec.series.flatMap((s) => s.data);
  const scaleY = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const unit = spec.unit ? ` ${spec.unit}` : '';
  const { sy, grid } = axisBox(scaleY, compact);
  const count = Math.max(...spec.series.map((s) => s.data.length));
  const band = (W - PAD.left - PAD.right) / count;
  const baseline = sy(Math.max(0, scaleY.min));
  const stride=Math.max(1,Math.ceil(count/8));
  const labels = spec.labels.slice(0, count).map((label, i) => (i===count-1||i%stride===0&&i<=count-1-stride||count===1)?`<text class="aiMagic-chart-axis" x="${(PAD.left + band * (i + 0.5)).toFixed(1)}" y="${H - 10}" text-anchor="middle">${escapeHtml(label)}</text>`:'').join('');
  let marks = '';
  if (spec.type === 'bar') {
    const inner = band * 0.72;
    const barWidth = inner / spec.series.length;
    spec.series.forEach((series, si) => {
      series.data.forEach((value, i) => {
        const x = PAD.left + band * i + (band - inner) / 2 + barWidth * si + 1;
        const y = Math.min(sy(value), baseline);
        const height = Math.max(1, Math.abs(sy(value) - baseline));
        const tip = `${spec.labels[i]}\n${series.name || 'Value'}: ${exact(value)}${unit}`;
        marks += `<rect class="aiMagic-chart-mark" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, barWidth - 2).toFixed(1)}" height="${height.toFixed(1)}" rx="4" fill="${color(si)}" data-tip="${attr(tip)}"/>`;
      });
    });
  } else {
    spec.series.forEach((series, si) => {
      const points = series.data.map((value, i) => [PAD.left + band * (i + 0.5), sy(value)]);
      marks += `<polyline class="aiMagic-chart-line" fill="none" stroke="${color(si)}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" points="${points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}"/>`;
      points.forEach((p) => { marks += `<circle class="aiMagic-chart-dot" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.6" fill="${color(si)}"/>`; });
    });
    // One invisible column per label, so the tooltip lists every series at that point.
    for (let i = 0; i < count; i += 1) {
      const lines = [spec.labels[i], ...spec.series.filter((s) => i < s.data.length).map((s) => `${s.name || 'Value'}: ${exact(s.data[i])}${unit}`)];
      marks += `<rect class="aiMagic-chart-hit" x="${(PAD.left + band * i).toFixed(1)}" y="${PAD.top}" width="${band.toFixed(1)}" height="${H - PAD.top - PAD.bottom}" fill="transparent" data-tip="${attr(lines.join('\n'))}"/>`;
    }
  }
  return { svg: `${grid}${labels}${marks}`, names: spec.series.map((s, i) => s.name || `Series ${i + 1}`), showLegend: spec.series.length > 1 };
}

function scatterChart(spec) {
  const xs = spec.series.flatMap((s) => s.data.map((p) => p[0]));
  const ys = spec.series.flatMap((s) => s.data.map((p) => p[1]));
  const scaleX = niceScale(Math.min(...xs), Math.max(...xs));
  const scaleY = niceScale(Math.min(0, ...ys), Math.max(...ys));
  const unit = spec.unit ? ` ${spec.unit}` : '';
  const { sy, grid } = axisBox(scaleY, compact);
  const sx = (value) => PAD.left + ((value - scaleX.min) / (scaleX.max - scaleX.min)) * (W - PAD.left - PAD.right);
  const ticks = scaleX.ticks.map((tick) => `<text class="aiMagic-chart-axis" x="${sx(tick).toFixed(1)}" y="${H - 10}" text-anchor="middle">${escapeHtml(compact(tick))}</text>`).join('');
  let marks = '';
  spec.series.forEach((series, si) => {
    series.data.forEach(([x, y]) => {
      const tip = `${series.name || 'Point'}\n(${exact(x)}, ${exact(y)}${unit})`;
      marks += `<circle class="aiMagic-chart-mark" cx="${sx(x).toFixed(1)}" cy="${sy(y).toFixed(1)}" r="5" fill="${color(si)}" data-tip="${attr(tip)}"/>`;
    });
  });
  return { svg: `${grid}${ticks}${marks}`, names: spec.series.map((s, i) => s.name || `Series ${i + 1}`), showLegend: spec.series.length > 1 };
}

function pieChart(spec) {
  const values = spec.series[0].data;
  const total = values.reduce((sum, value) => sum + value, 0);
  const cx = W / 2;
  const cy = H / 2;
  const radius = 128;
  const inner = spec.type === 'donut' ? radius * 0.55 : 0;
  const unit = spec.unit ? ` ${spec.unit}` : '';
  if (total <= 0) return null;
  let angle = -Math.PI / 2;
  let marks = '';
  values.forEach((value, i) => {
    if (value <= 0) return;
    const sweep = (value / total) * Math.PI * 2;
    const full = sweep >= Math.PI * 2 - 1e-6;
    const end = angle + (full ? Math.PI * 2 - 0.0001 : sweep);
    const pt = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
    const large = sweep > Math.PI ? 1 : 0;
    const d = inner
      ? `M${pt(radius, angle)} A${radius},${radius} 0 ${large} 1 ${pt(radius, end)} L${pt(inner, end)} A${inner},${inner} 0 ${large} 0 ${pt(inner, angle)} Z`
      : `M${cx},${cy} L${pt(radius, angle)} A${radius},${radius} 0 ${large} 1 ${pt(radius, end)} Z`;
    const tip = `${spec.labels[i]}\n${exact(value)}${unit} (${((value / total) * 100).toFixed(1)}%)`;
    marks += `<path class="aiMagic-chart-mark aiMagic-chart-slice" d="${d}" fill="${color(i)}" data-tip="${attr(tip)}"/>`;
    angle += sweep;
  });
  return { svg: marks, names: spec.labels.slice(0, values.length), showLegend: true };
}

/** The chart as an HTML figure (title, SVG, legend), or null when the data cannot be drawn. */
export function renderChartHtml(spec) {
  if (!spec) return null;
  const body = spec.type === 'scatter' ? scatterChart(spec) : (spec.type === 'pie' || spec.type === 'donut') ? pieChart(spec) : categoryChart(spec);
  if (!body) return null;
  const subtitle=[spec.subtitle,spec.unit?`Unit: ${spec.unit}`:''].filter(Boolean).join(' · ');
  const head = `${spec.title ? `<div class="aiMagic-chart-title">${escapeHtml(spec.title)}</div>` : ''}${subtitle ? `<div class="aiMagic-chart-sub">${escapeHtml(subtitle)}</div>` : ''}`;
  const label = spec.title || `${spec.type} chart`;
  return `<figure class="aiMagic-chart">${head}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${attr(label)}" preserveAspectRatio="xMidYMid meet">${body.svg}</svg>${body.showLegend ? legend(body.names) : ''}<div class="aiMagic-chart-tip" role="tooltip" hidden></div></figure>`;
}

/** One tooltip per chart, driven by the data-tip attributes. */
export function attachChartTooltip(figure) {
  const tip = figure.querySelector('.aiMagic-chart-tip');
  if (!tip) return;
  const move = (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (!target) { tip.hidden = true; return; }
    tip.textContent = target.getAttribute('data-tip');
    tip.hidden = false;
    const box = figure.getBoundingClientRect();
    const x = Math.min(event.clientX - box.left + 12, Math.max(0, box.width - tip.offsetWidth - 4));
    tip.style.left = `${Math.max(0, x)}px`;
    tip.style.top = `${Math.max(0, event.clientY - box.top - tip.offsetHeight - 10)}px`;
  };
  figure.addEventListener('pointermove', move);
  figure.addEventListener('pointerleave', () => { tip.hidden = true; });
}

// ── Widgets: model-written HTML in a sandboxed frame ─────────────────────────

const THEME_VARS = ['--ink', '--ink-2', '--panel', '--line', '--brand', '--field', '--danger', '--radius-md', '--radius-sm'];
const frames = new Set();
let listening = false;

function onFrameMessage(event) {
  for (const frame of frames) {
    if (!frame.isConnected) { frames.delete(frame); continue; }
    if (event.source !== frame.contentWindow) continue;
    const height = Number(event.data?.height);
    if (event.data?.type === 'height' && Number.isFinite(height)) {
      frame.style.height = `${Math.min(900, Math.max(40, Math.ceil(height)))}px`;
      frame.title = height>900 ? 'Interactive content — scroll within to see more' : 'Interactive content';
    }
  }
}

/** Puts the HTML in a frame with no access to the app: its own origin, no network, scripts only. */
export function mountWidget(host, html, frameUrl) {
  const frame = document.createElement('iframe');
  frame.className = 'aiMagic-widget-frame';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', 'Interactive content');
  frame.tabIndex = 0;
  frame.src = frameUrl;
  frame.addEventListener('load', () => {
    const style = getComputedStyle(document.documentElement);
    const vars = {};
    for (const name of THEME_VARS) vars[name] = style.getPropertyValue(name).trim();
    // The frame and the page inside it must use the same color scheme. A mismatch makes the browser paint an opaque black backdrop.
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    const dark = scheme.includes('dark') && (!scheme.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
    frame.style.colorScheme = dark ? 'dark' : 'light';
    frame.contentWindow?.postMessage({ type: 'init', html, vars, dark }, '*');
  }, { once: true });
  if (!listening) {
    window.addEventListener('message', onFrameMessage);
    listening = true;
  }
  frames.add(frame);
  host.replaceChildren(frame);
}

// ── Mermaid: a separate bundle, loaded the first time a diagram appears ──────

let mermaidLoad = null;

export function loadMermaid(scriptUrl) {
  if (window.AiMagicMermaid) return Promise.resolve(window.AiMagicMermaid);
  mermaidLoad ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = scriptUrl;
    script.onload = () => (window.AiMagicMermaid ? resolve(window.AiMagicMermaid) : reject(new Error('Mermaid did not load')));
    script.onerror = () => { mermaidLoad = null; reject(new Error('Mermaid did not load')); };
    document.head.appendChild(script);
  });
  return mermaidLoad;
}
