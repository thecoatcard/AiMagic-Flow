import test from 'node:test';
import assert from 'node:assert/strict';
import {contrast,makeDiagramPalette,makeThemeVariables,rgbToHex,isSafeDiagramSource,prepareDiagramSource} from '../chat-diagram-theme.mjs';

test('diagram role text/edge contrast and pie values remain readable',()=>{
  for(const config of [
    {surface:'#101629',ink:'#edf1fc',muted:'#9ca9c8',brand:'#8e96ff'},
    {surface:'#ffffff',ink:'#172032',muted:'#536176',brand:'#4b53e3'},
    {surface:'#04353f',ink:'#eee8d5',muted:'#93a1a1',brand:'#00aad7'},
    {surface:'#2b2c26',ink:'#f8f8f2',muted:'#c2bfae',brand:'#a6e22e'},
    {surface:'#080808',ink:'#ffffff',muted:'#ffffff',brand:'#ffd700',highContrast:true},
  ]){
    const p=makeDiagramPalette(config),v=makeThemeVariables(p);
    for(const color of [p.primary,p.decision,p.terminal,p.storage,p.neutral]) assert.ok(contrast(p.ink,color)>=4.5);
    for(const [stroke,fill] of [[p.primaryBorder,p.primary],[p.decisionBorder,p.decision],[p.terminalBorder,p.terminal],[p.storageBorder,p.storage]]) assert.ok(contrast(stroke,fill)>=3);
    for(const color of p.pieColors) assert.ok(contrast(p.pieText,color)>=4.5);
    assert.ok(contrast(p.edge,p.surface)>=4.5);
    assert.equal(v.primaryColor,p.primary);assert.equal(v.background,p.surface);assert.equal(v.useGradient,false);
  }
});
test('color input only accepts resolved numeric colors',()=>{
  assert.equal(rgbToHex('rgb(16, 22, 41)'),'#101629');
  assert.equal(rgbToHex('#Aabbcc'),'#aabbcc');
  for(const input of ['url(example)','rgb(300, 0, 0)','#bad','red;display:none','var(--brand)']) assert.equal(rgbToHex(input),null);
});
test('untrusted custom style, links and resource directives are rejected; regular class and flowcharts remain supported',()=>{
  for(const code of ['%%{init: {"securityLevel":"loose"}}%%\nflowchart TD\nA --> B',
    '---\nconfig:\n themeCSS: bad\n---\nflowchart TD\nA --> B','flowchart TD\n A --> B; click A "https://example.test"',
    'flowchart TD\n style A fill:red','flowchart TD\n classDef red fill:red','flowchart TD\n linkStyle 0 stroke:red',
    'flowchart TD\n A@{img:"local.png",shape:img}','flowchart TD\n A["<img src=https://example.test>"]',
  ]) assert.equal(isSafeDiagramSource(code),false,code);
  assert.equal(isSafeDiagramSource('classDiagram\n class Animal\n Animal <|-- Dog'),true);
  assert.equal(isSafeDiagramSource('flowchart TD\nA([Start]) --> B{Check?}\nB --> C[(Storage)]'),true);
});

test('only recognized standalone static flowchart presentation is removed before parsing',()=>{
 const base='graph TB\nsubgraph Client ["Client Layer"]\n direction LR\n Mob[("Mobile Apps")]\n Web["Web Browser"]\nend\n Mob -->|HTTPS| Web';
 const cosmetic='\n classDef client fill:#e8f3ff,stroke:#3567ab,stroke-width:2px;\n class Mob,Web client\n style Client fill:#eef,stroke:#445\n linkStyle 0 stroke:#445,stroke-width:2px';
 const normalized=prepareDiagramSource(base+cosmetic);assert.ok(normalized);assert.ok(normalized.startsWith(base));assert.match(normalized,/class Mob,Web client/);assert.doesNotMatch(normalized,/style Client|classDef|linkStyle/);assert.ok(isSafeDiagramSource(normalized));
 for(const bad of ['\n style Client fill:url(https://example.invalid/image)','\n classDef bad fill:#fff,stroke:url(#a)','\n style Client fill:red;click Mob "https://example.invalid"','\n classDef bad background-image:url(https://example.invalid/x)','\n classDef bad fill:red,behavior:evil','\n linkStyle 0 stroke:red\n click Mob "https://example.invalid"','\n %%{init:{}}%%','\n A["foo\n style A fill:red\nbar"]','\n style Client fill:red\n A@{img:"https://example.invalid/x",shape:img}'])assert.equal(prepareDiagramSource(base+bad),null,bad);
 assert.equal(prepareDiagramSource(base+'\n A[foo\n style A fill:red\nbar]'),null);
 assert.equal(prepareDiagramSource('classDiagram\n class Animal\n classDef thing fill:red'),null);
 assert.equal(prepareDiagramSource('graph TD\n'+ 'A'.repeat(20000)),null);
});


test('ordinary hierarchy style variants normalize without changing nodes, edge labels or class assignment',()=>{
  const header='flowchart TD\n%% Styling classes (quote " is merely a comment)\n';
  const style='classDef executive fill:#1a365d,stroke:#2b6cb0,stroke-width:2px,color:#fff; classDef department fill:rgb(219,234,254),stroke:rgba(43,108,176,.8),stroke-dasharray:5\\,5; %% comments follow styles\n';
  const graph='CEO["Chief Executive\nOfficer"]:::executive -->|Reports to (directly)| CTO["Chief Technology Officer"]:::department\nclass CEO, CTO executive;';
  const normalized=prepareDiagramSource(header+style+graph);
  assert.ok(normalized);
  assert.ok(normalized.includes(graph),'graph structure and multiline labels remain byte-for-byte');
  assert.doesNotMatch(normalized,/classDef|stroke-dasharray|rgb\(/);
  assert.equal(isSafeDiagramSource(normalized),true);
  const numeric=prepareDiagramSource('graph TD; 1 --> 2; style 1 fill:#fff; linkStyle 0, 1 stroke:#aaa,stroke-width:2px;');
  assert.ok(numeric);
  assert.match(numeric,/1 --> 2/);
  assert.doesNotMatch(numeric,/style 1|linkStyle/);
});
test('style recovery rejects mixed unsafe declarations, script directives and HTML resources',()=>{
  const safe='flowchart TD\nA["Executive"] --> B["Operations"]\nclassDef executive fill:#fff;';
  for(const malicious of [
    ' classDef department stroke-dasharray:5\\,5,fill:url(https://bad.invalid/x);',
    ' classDef department fill:rgb(10,20,300);',
    ' classDef department fill:rgba(10,20,30,2);',
    ' classDef department fill:rgb(10,20,30),filter:blur(2px);',
    ' classDef department fill:rgb(10,20,30); click A "https://bad.invalid";',
    ' classDef department stroke:#fff; %%{init: {"securityLevel":"loose"}}%%',
    '\n classDef department fill:#fff;\n A@{img:"https://bad.invalid/x"}',
    '\n classDef department fill:#fff;\n A["<script>alert(1)</script>"]',
    ' classDef department fill:var(--evil);',
    ' classDef department fill:#fff,stroke-dasharray:5\\;5;',
    '\n A["unfinished\n style A fill:red',
  ])assert.equal(prepareDiagramSource(safe+malicious),null,malicious);
});
