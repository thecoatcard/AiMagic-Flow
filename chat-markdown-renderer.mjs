import { marked } from 'marked';
import markedKatex from 'marked-katex-extension';
import katex from 'katex';
import 'katex/contrib/mhchem';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import sql from 'highlight.js/lib/languages/sql';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import kotlin from 'highlight.js/lib/languages/kotlin';
import swift from 'highlight.js/lib/languages/swift';
import graphql from 'highlight.js/lib/languages/graphql';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import markdown from 'highlight.js/lib/languages/markdown';
import { parseChartSpec, renderChartHtml, attachChartTooltip, mountWidget, loadMermaid } from './chat-rich.mjs';
import { mountStaticDiagram, refreshDiagramViewer, attachChartVisualActions } from './chat-diagram-viewer.mjs';
import { renderRecoverableVector } from './chat-vector-repair.mjs';
import { renderChartSvg } from './chat-chart-export.mjs';
import svgSourceIntent from './svg-source-intent.js';
const { isStandaloneSvgSource } = svgSourceIntent;

const languages = {
  javascript, js: javascript, jsx: javascript,
  typescript, ts: typescript, tsx: typescript,
  python, py: python,
  java,
  html: xml, xml, svg: xml,
  css, scss,
  json, jsonc: json,
  yaml, yml: yaml,
  sql,
  bash, sh: bash, shell: bash, zsh: bash,
  powershell, ps1: powershell, pwsh: powershell,
  c, cpp, 'c++': cpp, cc: cpp, cxx: cpp,
  csharp, 'c#': csharp, cs: csharp,
  go, golang: go,
  rust, rs: rust,
  php, ruby, rb: ruby,
  kotlin, kt: kotlin,
  swift,
  graphql, gql: graphql,
  dockerfile, docker: dockerfile,
  markdown, md: markdown,
};

for (const [name, language] of Object.entries(languages)) {
  if (!hljs.getLanguage(name)) hljs.registerLanguage(name, language);
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function normalizedLanguage(value = '') {
  return typeof value === 'string' ? value.trim().split(/[\s,{]/, 1)[0].toLowerCase() : '';
}

function encodeCode(code) {
  const bytes = new TextEncoder().encode(code);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeCode(encoded) {
  const binary = atob(encoded);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

const RICH_KINDS = new Set(['chart', 'widget', 'mermaid', 'flow-svg']);
const RICH_LABEL = { chart: 'Chart', widget: 'Interactive content', mermaid: 'Diagram', 'flow-svg': 'Vector diagram' };

const PLAIN_LANGUAGE = { chart: 'text', widget: 'html', 'flow-svg': 'svg' };
const CODE_FILE_TYPES = Object.freeze({ javascript:'js',js:'js',jsx:'jsx',typescript:'ts',ts:'ts',tsx:'tsx',python:'py',py:'py',java:'java',html:'html',xml:'xml',css:'css',scss:'scss',json:'json',jsonc:'jsonc',yaml:'yaml',yml:'yaml',sql:'sql',bash:'sh',sh:'sh',shell:'sh',zsh:'zsh',powershell:'ps1',ps1:'ps1',pwsh:'ps1',c:'c',cpp:'cpp','c++':'cpp',cc:'cpp',cxx:'cpp',csharp:'cs','c#':'cs',cs:'cs',go:'go',golang:'go',rust:'rs',rs:'rs',php:'php',ruby:'rb',rb:'rb',kotlin:'kt',kt:'kt',swift:'swift',graphql:'graphql',gql:'graphql',dockerfile:'dockerfile',docker:'dockerfile',markdown:'md',md:'md' });
function codeDownloadName(language) {
  const key=normalizedLanguage(language);
  // Raw SVG is source text, not a validated static diagram. Do not make it an
  // executable SVG image through the ordinary code download path.
  return 'code.'+(Object.hasOwn(CODE_FILE_TYPES,key)?CODE_FILE_TYPES[key]:'txt');
}

function renderPlainCode(text, kind) {
  return renderCode({ text, lang: PLAIN_LANGUAGE[kind] || '', label: kind==='flow-svg'?'SVG source (text only)':kind==='chart'?'Chart data (text only)':kind, forceCode: true });
}

function startsWithSvg(text) { return /^\s*(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*)*(?:<svg\b|<!DOCTYPE\s+svg\b)/i.test(text); }
function renderCode({ text, lang = '', label: forcedLabel, forceCode = false }) {
  let language = normalizedLanguage(lang);
  const isVector = language === 'svg' || language === 'flow-svg' || ((!language || ['xml','html','xhtml','markup','text','txt','plaintext','plain'].includes(language)) && isStandaloneSvgSource(text));
  if (!forceCode && isVector) {
    if (svgSourceRender) language = 'svg';
    else language = 'flow-svg';
  }
  if (!forceCode && RICH_KINDS.has(language) && !(svgSourceRender && isVector) && !(language==='mermaid' && mermaidSourceRender)) {
    // Drawn after the answer is complete (see hydrate). While it streams, only a placeholder shows.
    return `<div class="aiMagic-rich" data-kind="${language}" data-src="${encodeCode(text)}"><div class="aiMagic-rich-pending">${RICH_LABEL[language]}…</div></div>`;
  }
  const knownLanguage = hljs.getLanguage(language) ? language : '';
  const label = forcedLabel || (language==='svg'?'SVG source (text only)':'') || knownLanguage || (language ? language : 'text');
  let highlighted;
  try {
    highlighted = knownLanguage && !streamingRender
      ? hljs.highlight(text, { language: knownLanguage, ignoreIllegals: true }).value
      : escapeHtml(text);
  } catch {
    highlighted = escapeHtml(text);
  }
  const copyButton = streamingRender ? '' : `<button class="aiMagic-copy-btn" type="button" aria-label="Copy ${escapeHtml(label)} code" data-code="${encodeCode(text)}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg><span>Copy</span></button>`;
  const downloadButton = streamingRender ? '' : `<button class="aiMagic-download-btn" type="button" aria-label="Download ${escapeHtml(label)} code" title="Download code" data-file-name="${codeDownloadName(language)}"><svg data-icon="download" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg><svg data-icon="saved" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="m5 12 4 4L19 6"/></svg></button>`;
  return `<div class="aiMagic-code-container"><div class="aiMagic-code-header"><span class="aiMagic-code-lang">${escapeHtml(label)}</span><div class="aiMagic-code-actions">${copyButton}${downloadButton}</div></div><pre tabindex="0" role="region" aria-label="${escapeHtml(label)} code, scrollable"><code class="hljs${knownLanguage ? ` language-${escapeHtml(knownLanguage)}` : ''}">${highlighted}</code></pre></div>`;
}

function safeHref(value, { image = false } = {}) {
  if (typeof value !== 'string' || /[\u0000-\u0020\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (image) return ['https:', 'http:'].includes(url.protocol) ? value : null;
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

let streamingRender = false;
let svgSourceRender = false;
let mermaidSourceRender = false;
let rawFenceContents = [];

function normalizeLineEndings(text) {
  return text.replace(/\r\n?/g, '\n');
}

function preserveCodeLineEndings(text) {
  const index = rawFenceContents.findIndex((raw) => normalizeLineEndings(raw) === text);
  return index < 0 ? text : rawFenceContents.splice(index, 1)[0];
}

const renderer = {
  code(token) {
    return renderCode({ ...token, text: preserveCodeLineEndings(token.text) });
  },
  html({ text }) {
    if(startsWithSvg(text))return renderCode({text,lang:'svg'});
    return escapeHtml(text);
  },
  link({ href, title, tokens }) {
    const label = this.parser.parseInline(tokens);
    const safe = safeHref(href);
    if (!safe) return label;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${escapeHtml(safe)}"${titleAttr} target="_blank" rel="noopener noreferrer" data-external-link="true">${label}</a>`;
  },
  image({ href, title, text }) {
    const safe = safeHref(href, { image: true });
    if (!safe) return escapeHtml(text || 'Image unavailable');
    // A chat's partial HTML is replaced as text arrives. Don't create repeatedly discarded
    // image requests while the answer streams; the complete answer draws the lazy image.
    if (streamingRender) return `<span class="aiMagic-image-fallback">${escapeHtml(text || 'Image')} (loading after reply)</span>`;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img class="aiMagic-chat-image is-loading" src="${escapeHtml(safe)}" alt="${escapeHtml(text)}"${titleAttr} loading="lazy" decoding="async" referrerpolicy="no-referrer" aria-busy="true">`;
  },
};

// Markdown HTML blocks stop at blank lines and split declaration/comment prefixes.
// Recognize only an SVG-looking block at the cursor; its contents are held as
// escaped data, then the static-vector sanitizer validates/rebuilds the entire XML.
// Find the boundary of the outer element, not the validity of its XML.
// Quote-aware scanning prevents self-closing nested SVGs, comments, CDATA,
// and tag-like attribute values from consuming the following markdown.
// All recognized content still passes through the unchanged sanitizer.
function rawSvgEnd(source){
  let cursor=0,depth=0;
  const tag=/<(\/?)([A-Za-z_:][\w:.-]*)/y;
  while((cursor=source.indexOf('<',cursor))!==-1){
    const special=source.startsWith('<!--',cursor)?['<!--','-->']:
      source.startsWith('<![CDATA[',cursor)?['<![CDATA[',']]>']:
      source.startsWith('<?',cursor)?['<?','?>']:null;
    if(special){
      const end=source.indexOf(special[1],cursor+special[0].length);
      if(end<0)return undefined;
      cursor=end+special[1].length;continue;
    }
    tag.lastIndex=cursor;
    const match=tag.exec(source);
    const declaration=source.startsWith('<!',cursor);
    if(!match&&!declaration){cursor++;continue;}
    // DTD internal subsets may contain further angle-bracket declarations;
    // keep those inside the inert source block, never interpret them.
    let quote='',brackets=0,end=cursor+1;
    for(;end<source.length;end++){
      const c=source[end];
      if(quote){if(c===quote)quote='';continue;}
      if(c==='"'||c==="'"){quote=c;continue;}
      if(declaration&&source.startsWith('<!--',end)){
        const close=source.indexOf('-->',end+4);if(close<0)return undefined;
        end=close+2;continue;
      }
      if(declaration&&c==='['){brackets++;continue;}
      if(declaration&&c===']'&&brackets){brackets--;continue;}
      if(c==='>'&&!brackets)break;
    }
    if(end===source.length)return undefined;
    if(match&&match[2].toLowerCase()==='svg'){
      if(match[1]){
        if(depth>0&&--depth===0)return end+1;
      }else if(source[end-1]==='/'){
        if(depth===0)return end+1;
      }else depth++;
    }
    cursor=end+1;
  }
}
const rawSvgExtension = {
  name: 'rawSvg', level: 'block',
  start(source) { const match=/(?:^|\n)[ \t]*(?:<svg\b|<\?xml\b|<!--|<!DOCTYPE\s+svg\b)/i.exec(source); return match?.index; },
  tokenizer(source) {
    if(!startsWithSvg(source))return undefined;
    const end=rawSvgEnd(source);
    const raw=source.slice(0,end??source.length);
    return {type:'rawSvg',raw,text:raw};
  },
  renderer(token){return renderCode({text:token.text,lang:'svg'});},
};

const latexBracketExtension = {
  name: 'latexBracket',
  level: 'inline',
  start(source) {
    const round = source.indexOf('\\(');
    const square = source.indexOf('\\[');
    if (round < 0) return square < 0 ? undefined : square;
    return square < 0 ? round : Math.min(round, square);
  },
  tokenizer(source) {
    const displayMode = source.startsWith('\\[');
    const open = displayMode ? '\\[' : '\\(';
    const close = displayMode ? '\\]' : '\\)';
    if (!source.startsWith(open)) return undefined;
    const end = source.indexOf(close, open.length);
    if (end < open.length) return undefined;
    const raw = source.slice(0, end + close.length);
    return { type: 'latexBracket', raw, formula: source.slice(open.length, end), displayMode };
  },
  renderer(token) {
    if (streamingRender) return escapeHtml(token.raw);
    try {
      return katex.renderToString(token.formula, { displayMode: token.displayMode, throwOnError: true, strict: 'ignore' });
    } catch {
      return escapeHtml(token.raw);
    }
  },
};

const latexDisplayExtension = {
  name: 'latexDisplay',
  level: 'block',
  start(source) {
    const index = source.indexOf('\\[');
    return index < 0 ? undefined : index;
  },
  tokenizer(source) {
    const match = source.match(/^\\\[([\s\S]+?)\\\](?:\n|$)/);
    if (!match) return undefined;
    return { type: 'latexDisplay', raw: match[0], formula: match[1] };
  },
  renderer(token) {
    if (streamingRender) return escapeHtml(token.raw);
    try {
      return katex.renderToString(token.formula, { displayMode: true, throwOnError: true, strict: 'ignore' });
    } catch {
      return escapeHtml(token.raw);
    }
  },
};

marked.use({ renderer, gfm: true, breaks: false, extensions: [latexBracketExtension, latexDisplayExtension, rawSvgExtension] });
// Math markup creates dozens of DOM nodes per formula. Like code highlighting,
// defer KaTeX expansion until the final answer; render the exact escaped source
// while streaming, so long answers never rebuild every completed formula per chunk.
const katexExtension = markedKatex({ throwOnError: false, nonStandard: false });
marked.use({ ...katexExtension, extensions: katexExtension.extensions.map(extension => ({
  ...extension,
  renderer(token) {
    return streamingRender
      ? escapeHtml(token.raw)
      : extension.renderer.call(this, token);
  },
})) });

function renderChatMarkdown(source, { streaming = false, svgSource = false, mermaidSource = false } = {}) {
  if (typeof source !== 'string' || !source) return '';
  try {
    streamingRender = streaming;
    svgSourceRender = svgSource === true;
    mermaidSourceRender = mermaidSource === true;
    rawFenceContents = [...source.matchAll(/^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)^ {0,3}\1[ \t]*(?:\r?\n|$)/gm)]
      .map((match) => match[2].replace(/\r?\n$/, ''));
    return marked.parse(source);
  } catch {
    if((!svgSource && /(?:flow-svg|<\s*svg\b|(?:`{3,}|~{3,})\s*svg\b)/i.test(source))||(!mermaidSource&&/(?:`{3,}|~{3,})\s*mermaid\b/i.test(source))) return '<p>Visual response could not be rendered safely.</p>';
    return `<p>${escapeHtml(source).replace(/\r?\n/g, '<br>')}</p>`;
  } finally {
    streamingRender = false;
    svgSourceRender = false;
    mermaidSourceRender = false;
    rawFenceContents = [];
  }
}

const FRAME_URL = 'flow-dist/widget-frame.html';
const MERMAID_URL = 'flow-dist/chat-mermaid.js';
const diagramVersions = new WeakMap();
let diagramObserver, diagramRefreshPending = false;
function refreshHydratedDiagrams() {
  if (diagramRefreshPending) return;
  diagramRefreshPending = true;
  requestAnimationFrame(() => {
    diagramRefreshPending = false;
    refreshDiagramViewer();
    for (const host of document.querySelectorAll('.aiMagic-rich[data-kind="mermaid"][data-ready]')) {
      try { renderDiagram(host, decodeCode(host.dataset.src)); } catch {}
    }
    for (const host of document.querySelectorAll('.aiMagic-rich[data-kind="flow-svg"][data-ready]')) {
      let code;
      try { code = decodeCode(host.dataset.src); }
      catch { showVectorFallback(host,''); continue; }
      try { renderVector(host,code); }
      catch (error) { showVectorFallback(host,code,'flow-svg','Vector diagram could not be rendered safely.',typeof error?.code==='string'?error.code:''); }
    }
  });
}
function watchDiagramTheme() {
  if (diagramObserver) return;
  diagramObserver = new MutationObserver(refreshHydratedDiagrams);
  diagramObserver.observe(document.documentElement, { attributes:true, attributeFilter:['class','data-palette'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshHydratedDiagrams);
}
function renderDiagram(host, code) {
  watchDiagramTheme();
  const version = (diagramVersions.get(host) || 0) + 1;
  diagramVersions.set(host, version);
  host.setAttribute('aria-busy','true');
  loadMermaid(window.AiMagicMermaidUrl || MERMAID_URL)
    .then(mermaid => host.isConnected && diagramVersions.get(host) === version ? mermaid.render(code) : null)
    .then(svg => {
      if (!svg || !host.isConnected || diagramVersions.get(host) !== version) return;
      mountStaticDiagram(host,svg,()=>loadMermaid(window.AiMagicMermaidUrl || MERMAID_URL).then(mermaid=>mermaid.render(code)));
      host.removeAttribute('aria-busy');
    })
    .catch(error => {
      if (!host.isConnected || diagramVersions.get(host) !== version) return;
      const message = error?.message === 'Unsupported diagram directives'
        ? 'Diagram uses unsupported elements or exceeds the safe size limit.'
        : 'Diagram could not be rendered.';
      showVectorFallback(host,code,'mermaid',message);
    });
}

function showVectorFallback(host,code,kind='flow-svg',message='Vector diagram could not be rendered safely.',reasonCode='') {
  const safeReason=/^[A-Z0-9_]{3,40}$/.test(reasonCode)?reasonCode:'';
  const panel=document.createElement('div');panel.className='aiMagic-vector-fallback';
  const status=document.createElement('div');status.setAttribute('role','status');status.textContent=message+' No downloadable diagram was created.';
  if(safeReason){host.dataset.vectorError=safeReason;status.dataset.vectorError=safeReason;}
  const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Reveal source (text only)';
  details.append(summary);panel.append(status);
  if(typeof window.requestChartVisualRepair==='function'){
    const retry=document.createElement('button');retry.type='button';retry.className='btn quiet flow-visual-regenerate';retry.textContent='Regenerate visual';retry.title='Rebuild only this visual, without app or web access';
    retry.addEventListener('click',()=>{const error=window.requestChartVisualRepair(host,kind,code);if(error){status.textContent=error;return;}retry.disabled=true;panel.dataset.regenerationPending='true';status.textContent='Regenerating visual.';});panel.append(retry);
  }
  panel.append(details);
  // Only generate escaped/highlighted code after an explicit user disclosure.
  details.addEventListener('toggle',()=>{
    if(!details.open||details.querySelector('.aiMagic-code-container'))return;
    const body=document.createElement('div');body.innerHTML=renderPlainCode(code,kind);details.append(body);
  });
  delete host.dataset.kind;delete host.dataset.src;host.removeAttribute('aria-busy');
  host.replaceChildren(panel);
}
function renderVector(host, code) {
  const result=renderRecoverableVector(code);
  const render=()=>renderRecoverableVector(code).svg;
  watchDiagramTheme();
  mountStaticDiagram(host,result.svg,render);
  if(result.recovered){host.dataset.recovered='true';host.querySelector('.flow-diagram-bar-title').textContent='Diagram · repaired';}
}

// Replaces the placeholders in a finished answer with charts, widgets and diagrams. A block that cannot be drawn stays as code.
function hydrate(container) {
  const selector = '.aiMagic-rich[data-kind]';
  const hosts = container.matches?.(selector) ? [container] : container.querySelectorAll(selector);
  for (const host of hosts) {
    if (host.dataset.ready) continue;
    host.dataset.ready = '1';
    const kind = host.dataset.kind;
    let code;
    try { code = decodeCode(host.dataset.src); } catch { continue; }
    const fallback = () => { host.outerHTML = renderPlainCode(code, kind); };
    if (kind === 'chart') {
      const spec=parseChartSpec(code);
      const html = renderChartHtml(spec);
      if (!html) { showVectorFallback(host,code,'chart','Chart data could not be rendered safely.'); continue; }
      host.innerHTML = html;
      const figure=host.firstElementChild;
      attachChartTooltip(figure);
      watchDiagramTheme();
      attachChartVisualActions(host,figure,()=>renderChartSvg(figure,spec));
    } else if (kind === 'widget') {
      mountWidget(host, code, window.AiMagicWidgetFrameUrl || FRAME_URL);
    } else if (kind === 'flow-svg') {
      try { renderVector(host,code); } catch (error) { showVectorFallback(host,code,'flow-svg','Vector diagram could not be rendered safely.',typeof error?.code==='string'?error.code:''); }
    } else if (kind === 'mermaid') {
      renderDiagram(host, code);
    }
  }
}

async function copyCode(text, primaryWriter, fallbackWriter) {
  try {
    await primaryWriter(text);
    return true;
  } catch {
    try {
      await fallbackWriter(text);
      return true;
    } catch {
      return false;
    }
  }
}

if (typeof window !== 'undefined') {
  window.AiMagicMessageRenderer = { render: renderChatMarkdown, decodeCode, copyCode, hydrate };
}

export { renderChatMarkdown, decodeCode, copyCode, safeHref, codeDownloadName };
