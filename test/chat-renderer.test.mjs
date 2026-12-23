import assert from 'node:assert/strict';
import test from 'node:test';
import { renderChatMarkdown, decodeCode, copyCode, safeHref, codeDownloadName } from '../chat-markdown-renderer.mjs';

test('renders Markdown blocks, inline formatting, nested lists and blockquotes', () => {
  const html = renderChatMarkdown('# Heading\n\n**bold _italic_** ~~gone~~ and `code`\n\n- one\n  - nested\n\n> quote\n>\n> ## nested heading\n\n---\n\n###### last heading');
  assert.match(html, /<h1>Heading<\/h1>/);
  assert.match(html, /<strong>bold <em>italic<\/em><\/strong>/);
  assert.match(html, /<del>gone<\/del>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul>[\s\S]*<ul>/);
  assert.match(html, /<blockquote>[\s\S]*<h2>nested heading<\/h2>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<h6>last heading<\/h6>/);
});

test('renders GFM tables, alignment, task lists and autolinks', () => {
  const html = renderChatMarkdown('| A | B | C |\n|:--|:--:|--:|\n| `x` | **y** | https://example.com |\n\n- [x] done\n- [ ] todo');
  assert.match(html, /<table>/);
  assert.match(html, /align="left"/);
  assert.match(html, /align="center"/);
  assert.match(html, /align="right"/);
  assert.match(html, /<input[^>]+checked/);
  assert.match(html, /data-external-link="true"/);
});

test('renders inline and display math, advanced notation, and mhchem', () => {
  const html = renderChatMarkdown('Inline $x=\\frac{-b+\\sqrt{b^2-4ac}}{2a}$ and \\(\\alpha_1\\).\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}\n$$\n\n\\[\\ce{2H2 + O2 -> 2H2O}\\]');
  assert.match(html, /class="katex"/);
  assert.match(html, /class="katex-display"/);
  assert.match(html, /x-arrow/);
  assert.doesNotMatch(html, /katex-error/);
});

test('preserves code bytes, highlights known languages, and safely handles unknown languages', () => {
  const code = '  const greeting = "héllo 🧪";\r\n\r\nconsole.log(greeting);';
  const html = renderChatMarkdown(`\`\`\`typescript\n${code}\n\`\`\`\n\n\`\`\`madeup\n<script>&\n\`\`\``);
  const encoded = html.match(/data-code="([^"]+)"/)[1];
  assert.equal(decodeCode(encoded), code);
  assert.match(html, /language-typescript/);
  assert.match(html, /hljs-keyword/);
  assert.match(html, /&lt;script&gt;&amp;/);
  assert.match(html, /madeup/);
  assert.equal((html.match(/class="aiMagic-copy-btn"/g) || []).length, 2);
});

test('recognizes the supported code fence languages', () => {
  const names = ['java', 'python', 'javascript', 'typescript', 'jsx', 'tsx', 'html', 'css', 'scss', 'json', 'yaml', 'xml', 'sql', 'bash', 'shell', 'powershell', 'c', 'cpp', 'csharp', 'go', 'rust', 'php', 'ruby', 'kotlin', 'swift', 'graphql', 'dockerfile', 'markdown'];
  for (const name of names) {
    const html = renderChatMarkdown(`\`\`\`${name}\nconst value = 1;\n\`\`\``);
    assert.match(html, new RegExp(`language-${name === 'shell' ? 'shell' : name === 'csharp' ? 'csharp' : name}`), `${name} should be recognized`);
    assert.match(html, /hljs/);
  }
});

test('streamed partial syntax renders safely and withholds copy until final', () => {
  const partial = renderChatMarkdown('Answer **still open and $x=\\frac{\n\n```java\nclass A {', { streaming: true });
  assert.match(partial, /\*\*still open/);
  assert.match(partial, /class="aiMagic-code-container"/);
  assert.doesNotMatch(partial, /aiMagic-copy-btn/);
  assert.doesNotThrow(() => renderChatMarkdown('`\n\\[\\frac{1}{2}'));
  assert.match(renderChatMarkdown('```java\nclass A {}\n```'), /aiMagic-copy-btn/);
});

test('escapes raw HTML and only permits safe link and image protocols', () => {
  const html = renderChatMarkdown('<img src=x onerror=alert(1)>\n\n[javascript](javascript:alert%281%29) [https](https://example.com)\n\n![bad](file:///secret.png) ![ok](https://example.com/image.png)');
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img src=x onerror=/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.doesNotMatch(html, /src="file:/);
  assert.match(html, /src="https:\/\/example\.com\/image\.png"[^>]+loading="lazy"/);
  assert.equal(safeHref('data:text/html,boom'), null);
  assert.equal(safeHref('mailto:user@example.com'), 'mailto:user@example.com');
});

test('renders inline link labels and keeps local paths from navigating the desktop window', () => {
  const html = renderChatMarkdown('[**Guide**](https://example.org) and [`details`](./settings.html)');
  assert.match(html, /<strong>Guide<\/strong><\/a>/);
  assert.match(html, /and <code>details<\/code>/);
  assert.doesNotMatch(html, /href="\.\//);
});

test('copy falls back cleanly and reports failure when both clipboard paths fail', async () => {
  const calls = [];
  assert.equal(await copyCode('exact\r\n🧪', async () => { throw new Error('denied'); }, async (value) => calls.push(value)), true);
  assert.deepEqual(calls, ['exact\r\n🧪']);
  assert.equal(await copyCode('x', async () => { throw new Error('denied'); }, async () => { throw new Error('unavailable'); }), false);
});

import { parseChartSpec, renderChartHtml } from '../chat-rich.mjs';

test('chart, widget and mermaid blocks become placeholders that carry their source', () => {
  for (const kind of ['chart', 'widget', 'mermaid']) {
    const html = renderChatMarkdown(`\`\`\`${kind}\n{"a":"<b>"}\n\`\`\``);
    assert.match(html, new RegExp(`class="aiMagic-rich" data-kind="${kind}" data-src="`));
    assert.doesNotMatch(html, /<b>/);
    const src = html.match(/data-src="([^"]+)"/)[1];
    assert.equal(decodeCode(src), '{"a":"<b>"}');
  }
});

test('a chart spec is checked before it is drawn', () => {
  assert.equal(parseChartSpec('not json'), null);
  assert.equal(parseChartSpec('{"type":"radar","series":[{"data":[1]}]}'), null);
  assert.equal(parseChartSpec('{"type":"bar","series":[{"data":["x"]}]}'), null);
  assert.equal(parseChartSpec('{"type":"pie","labels":["a"],"series":[{"data":[-1]}]}'), null);
  assert.equal(parseChartSpec('{"type":"scatter","series":[{"data":[[1]]}]}'), null);
  assert.equal(parseChartSpec('{"type":"bar","labels":["a"],"series":[{"name":"s","data":[1,2]}]}'), null);
  const spec = parseChartSpec('{"type":"bar","labels":["a","2"],"series":[{"name":"s","data":[1,2]}]}');
  assert.deepEqual(spec.labels, ['a', '2']);
});

test('each chart type draws SVG, escapes text and adds tooltips', () => {
  const labels = ['2021', '2022', '<img onerror=x>'];
  const series = [{ name: 'A', data: [20, 35, 30] }, { name: 'B', data: [5, 10, 15] }];
  for (const type of ['bar', 'line']) {
    const html = renderChartHtml(parseChartSpec(JSON.stringify({ type, title: 'T <b>', labels, series })));
    assert.match(html, /<svg viewBox/);
    assert.match(html, /data-tip="/);
    assert.doesNotMatch(html, /<img onerror|<b>/);
    assert.match(html, /aiMagic-chart-legend/);
  }
  const scatter = renderChartHtml(parseChartSpec('{"type":"scatter","series":[{"name":"p","data":[[2021,20],[2022,35]]}]}'));
  assert.equal((scatter.match(/<circle/g) || []).length, 2);
  const donut = renderChartHtml(parseChartSpec('{"type":"donut","labels":["a","b"],"series":[{"data":[1,3]}]}'));
  assert.equal((donut.match(/<path/g) || []).length, 2);
  assert.match(donut, /75\.0%/);
  assert.equal(renderChartHtml(parseChartSpec('{"type":"pie","labels":["a"],"series":[{"data":[0]}]}')), null);
});

test('complete code blocks expose safe language-specific download names without duplicating or changing source',()=>{
  for(const [lang,name] of Object.entries({python:'code.py',typescript:'code.ts',javascript:'code.js','c++':'code.cpp',csharp:'code.cs',bash:'code.sh',powershell:'code.ps1',svg:'code.txt',madeup:'code.txt',exe:'code.txt'})){
    assert.equal(codeDownloadName(lang),name);
    const code='  const example = "héllo";\r\n';
    const html=renderChatMarkdown('```'+lang+'\n'+code+'\n```',{svgSource:lang==='svg'});
    assert.match(html,new RegExp('data-file-name="'+name.replace('.','\\.')+'"'));
    assert.match(html,/class="aiMagic-download-btn"[^>]*aria-label="Download/);
    assert.match(html,/class="aiMagic-copy-btn"/);
    assert.equal((html.match(/data-code="/g)||[]).length,1);
  }
  assert.doesNotMatch(renderChatMarkdown('```python\nprint(1)',{streaming:true}),/aiMagic-download-btn/);
});

test('math streams as escaped source and expands all delimiter forms only once the reply is complete', () => {
  const text = 'Inline $x^2$ and \\(\\alpha_1\\).\n\n$$\n\\frac{1}{2}\n$$\n\n\\[\\sqrt{x}\\]\n\n$<img src=x onerror=alert(1)>$';
  const partial = renderChatMarkdown(text, { streaming: true });
  assert.doesNotMatch(partial, /class="katex(?:"|-display")/);
  assert.match(partial, /\$x\^2\$/);
  assert.match(partial, /\\alpha_1/);
  assert.match(partial, /\\frac\{1\}\{2\}/);
  assert.match(partial, /\\sqrt\{x\}/);
  assert.doesNotMatch(partial, /<img/);
  assert.match(partial, /&lt;img/);
  const complete = renderChatMarkdown('Inline $x^2$ and \\(\\alpha_1\\).\n\n$$\n\\frac{1}{2}\n$$\n\n\\[\\sqrt{x}\\]');
  assert.ok((complete.match(/class="katex"/g) || []).length >= 4);
  assert.match(complete, /class="katex-display"/);
});

test('raw SVG boundaries preserve trailing prose for self-closing and tag-like lexical content',()=>{
 const candidates=[
   '<svg viewBox="0 0 20 20"/>',
   '<svg viewBox="0 0 20 20"><svg viewBox="0 0 5 5"/><svg><rect/></svg><rect/></svg>',
   '<svg viewBox="0 0 20 20" data-note="fake <svg> and >"><text label=\'fake </svg>\'>ok</text></svg>',
   '<?xml version="1.0"?><!-- fake <svg/> --><svg viewBox="0 0 20 20"><![CDATA[<svg></svg>]]><rect/></svg>',
   '<!DOCTYPE svg [<!ENTITY fake "<svg>">]><svg><text>&fake;</text></svg>',
   '<svg><script>window.__pwned=1</script><svg/></svg>',
 ];
 for(const source of candidates){
   const html=renderChatMarkdown(source+'\n\n**Trailing prose.**');
   const payloads=[...html.matchAll(/data-src="([^"]+)"/g)].map(m=>decodeCode(m[1]));
   assert.deepEqual(payloads,[source],source);
   assert.match(html,/<strong>Trailing prose\.<\/strong>/);
   assert.doesNotMatch(html,/<script>|<svg\b/);
 }
 const consecutive=candidates[0]+'\n\n'+candidates[1]+'\n\nTrailing prose.';
 const html=renderChatMarkdown(consecutive);
 assert.deepEqual([...html.matchAll(/data-src="([^"]+)"/g)].map(m=>decodeCode(m[1]).trimStart()),candidates.slice(0,2));
 assert.match(html,/<p>Trailing prose\.<\/p>/);
 const partial='<svg><svg/><text label="unterminated';
 const streaming=renderChatMarkdown(partial,{streaming:true});
 assert.equal(decodeCode(streaming.match(/data-src="([^"]+)"/)[1]),partial);
 assert.doesNotMatch(streaming,/<svg\b/);
});

