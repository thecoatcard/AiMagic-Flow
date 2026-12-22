import mermaid from 'mermaid';
import { makeDiagramPalette, makeThemeVariables, isSafeDiagramSource } from './chat-diagram-theme.mjs';

let counter = 0;
let queue = Promise.resolve();

function resolvePalette() {
  // Reading the app's resolved CSS colors handles explicit palettes, system and high contrast.
  const probe = document.createElement('span');
  probe.hidden = true;
  document.documentElement.append(probe);
  function color(token) {
    probe.style.color = 'var(' + token + ')';
    return getComputedStyle(probe).color;
  }
  try {
    return makeDiagramPalette({
      surface: color('--panel'), ink: color('--ink'), muted: color('--ink-2'),
      brand: color('--brand'), highContrast: document.documentElement.dataset.palette === 'high-contrast',
    });
  } finally { probe.remove(); }
}

function cleanRenderedSvg(svg, palette, shapes) {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const element = parsed.documentElement;
  if (element.localName !== 'svg' || parsed.querySelector('parsererror')) throw new Error('Invalid diagram');
  // Mermaid strict mode already sanitizes its SVG. Keep this second boundary for static diagrams:
  // no external resources, click targets, scripts/HTML or event attributes.
  for (const node of element.querySelectorAll('script, foreignObject, iframe, object, embed, image, animate, animateMotion, animateTransform, set')) node.remove();
  for (const link of element.querySelectorAll('a')) link.replaceWith(...link.childNodes);
  for (const node of [element, ...element.querySelectorAll('*')]) {
    for (const attr of Array.from(node.attributes)) {
      const name = attr.localName.toLowerCase();
      const unsafeUrl = [...attr.value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)].some(v=>!/^#[\w.-]+$/.test(v[2]));
      if (name.startsWith('on') || (name === 'href' && !/^#[\w.-]+$/.test(attr.value)) || name === 'src' || unsafeUrl) node.removeAttributeNode(attr);
    }
  }
  // Fragments produced by Mermaid are safe to reference locally. Other URL-bearing CSS is forbidden.
  for (const node of element.querySelectorAll('style')) {
    if (/@import\b|url\(\s*['"]?(?!#)/i.test(node.textContent)) {
      // Quoted local fragments are used by some Mermaid renderers; check all URLs explicitly.
      const urls = [...node.textContent.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)];
      if (/\@import\b/i.test(node.textContent) || urls.some(v=>!/^#[\w.-]+$/.test(v[2]))) throw new Error('External diagram style');
    }
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  const themeStyle = parsed.createElementNS(svgNS, 'style');
  // Target actual geometry, not inferred node labels. No change to edges, labels, data or graph semantics.
  const id = element.getAttribute('id');
  if (!/^aiMagicMermaid\d+$/.test(id)) throw new Error('Invalid diagram identity');
  const selector = '#' + id + ' ';
  for (const node of element.querySelectorAll('.node[id]')) {
    const role = shapes.get(node.id.slice(id.length + 1));
    if (role) node.setAttribute('data-flow-shape', role);
  }
  themeStyle.textContent = `
    ${selector}.node rect.basic, ${selector}.node rect.label-container { rx:7px; ry:7px; }
    ${selector}.node .basic, ${selector}.node .label-container { stroke-width:${palette.highContrast?2:1.4}px; filter:none !important; }
    ${selector}.node[data-flow-shape="decision"] .label-container { fill:${palette.decision} !important; stroke:${palette.decisionBorder} !important; }
    ${selector}.node[data-flow-shape="terminal"] .label-container, ${selector}.node[data-flow-shape="terminal"] .label-container > path { fill:${palette.terminal} !important; stroke:${palette.terminalBorder} !important; }
    ${selector}.node[data-flow-shape="storage"] .label-container { fill:${palette.storage} !important; stroke:${palette.storageBorder} !important; }
    ${selector}.cluster rect { rx:10px; ry:10px; stroke-width:1.25px; filter:none !important; }
    ${selector}.cluster-label text, ${selector}.cluster-label tspan, ${selector}.titleText { font-weight:600; }
    ${selector}.flowchart-link, ${selector}.relation, ${selector}.messageLine0, ${selector}.messageLine1 { stroke-linecap:round; stroke-linejoin:round; }
    ${selector}.edgeLabel rect { rx:4px; ry:4px; opacity:1; }
  `;
  element.append(themeStyle);
  const width = Number((element.getAttribute('viewBox') || '').split(/\s+/)[2]);
  if (Number.isFinite(width) && width > 0) element.style.minWidth = Math.min(1400, Math.round(width * .72)) + 'px';
  element.setAttribute('role','img');
  if (!element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby')) element.setAttribute('aria-label','Diagram');
  return new XMLSerializer().serializeToString(element);
}

// Mermaid initializes a global configuration; serialize renders so palettes can't race.
window.AiMagicMermaid = {
  async render(code) {
    if (!isSafeDiagramSource(code)) throw new Error('Unsupported diagram directives');
    const palette = resolvePalette();
    const job = queue.catch(()=>{}).then(async()=>{
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base',
        themeVariables: makeThemeVariables(palette), htmlLabels: false, look: 'classic',
        secure: ['secure','securityLevel','startOnLoad','maxTextSize','maxEdges','suppressErrorRendering','theme','themeVariables','themeCSS','look','htmlLabels','flowchart','sequence','class','state','er','gantt','pie'],
        maxTextSize: 20000, maxEdges: 160, suppressErrorRendering: true,
        flowchart: { curve: 'basis', nodeSpacing: 36, rankSpacing: 42, padding: 15, useMaxWidth: true },
        sequence: { actorMargin: 44, boxMargin: 10, messageMargin: 30, useMaxWidth: true },
      });
      const staging = document.createElement('div');
      staging.setAttribute('aria-hidden','true');
      Object.assign(staging.style, { position:'fixed', top:'0', left:'-100000px', width:'1200px', visibility:'hidden', pointerEvents:'none' });
      document.body.append(staging);
      try {
        const shapes = new Map();
        const parsed = await mermaid.mermaidAPI.getDiagramFromText(code);
        if (typeof parsed.db.getVertices === 'function') {
          for (const node of parsed.db.getVertices().values()) {
            const type = node.shape || node.type;
            const role = ['diamond','diam','decision'].includes(type) ? 'decision' : ['stadium','pill'].includes(type) ? 'terminal' : ['cylinder','cyl','database'].includes(type) ? 'storage' : null;
            if (role && typeof node.domId === 'string') shapes.set(node.domId,role);
          }
        }
        const {svg} = await mermaid.render('aiMagicMermaid' + (++counter),code,staging);
        return cleanRenderedSvg(svg,palette,shapes);
      } finally { staging.remove(); }
    });
    queue = job.catch(()=>{});
    return job;
  },
};
