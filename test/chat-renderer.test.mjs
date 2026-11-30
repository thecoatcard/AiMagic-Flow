import assert from 'node:assert/strict';
import test from 'node:test';
import { renderChatMarkdown, decodeCode, copyCode, safeHref } from '../chat-markdown-renderer.mjs';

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
