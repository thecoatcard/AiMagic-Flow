'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {MAX_ASSET_BYTES,validateSvg,parseAsset,safeSelectedPath,createChatAssetDownload}=require('../chat-asset-download');
const svg=body=>'<svg xmlns="http://www.w3.org/2000/svg" width="280" height="120" viewBox="0 0 280 120">'+body+'</svg>';

test('the static SVG validator accepts real diagram geometry, local gradients, markers and style',()=>{
  assert.equal(validateSvg(svg('<defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="7" refY="5"><path d="M0 0 L10 5 L0 10 Z"/></marker><linearGradient id="paint"><stop offset="0" stop-color="#fff"/></linearGradient></defs><style>@keyframes inert{to{stroke-dashoffset:0}} .edge {stroke:rgb(92,100,100);marker-end:url(#arrow)}</style><rect width="100" height="40" fill="url(&quot;#paint&quot;)"/><path class="edge" d="M0 0 L100 20"/><text x="1" y="50">Fixture &amp; user-visible &lt;script&gt;</text>')),true);
  assert.equal(validateSvg(svg('<g aria-label="https://example.invalid as plain text"><desc>URL text is not a resource.</desc><text>https://example.invalid</text></g>')),true);
});
test('the validator rejects executable XML, remote resources, encoded/obfuscated CSS and unsafe namespaces',()=>{
  for(const value of [
    '<!DOCTYPE svg [<!ENTITY leak SYSTEM "file:///private">]>'+svg('<text>&leak;</text>'),
    '<?xml-stylesheet href="https://example.invalid/x.css"?>'+svg(''),
    svg('<script>alert(1)</script>'),svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">bad</div></foreignObject>'),
    svg('<image href="https://example.invalid/x.png"/>'),svg('<a href="https://example.invalid">click</a>'),
    svg('<g onload="alert(1)"/>'),svg('<animate attributeName="x"/>'),svg('<set attributeName="href"/>'),
    svg('<use href="https://example.invalid/a.svg#x"/>'),svg('<use href="&#x6a;avascript:alert(1)"/>'),
    svg('<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="file:///private"/>'),
    svg('<g xml:base="https://example.invalid"><use href="#id"/></g>'),
    svg('<rect fill="url(https://example.invalid/a)"/>'),svg('<rect style="fill:url(&#x68;ttps://example.invalid/a)"/>'),
    svg('<style>@import "remote.css";</style>'),svg('<style>@font-face{src: url(remote.woff)}</style>'),
    svg('<style>.x{background-image:image-set("private.png" 1x)}</style>'),
    svg('<style>.x{fill:u/**/rl(remote.svg)}</style>'),
    svg('<style>.x{fill:u\\72 l(remote.svg)}</style>'),
    svg('<style>.x{filter:url(\'file:///private\')}</style>'),
    svg('<style>.x{fill:url(#good)} @supports(display:grid){.x{fill:red}}</style>'),
    svg('<feImage href="http://example.invalid"/>'),
    svg('<g xmlns="urn:unsafe"><path/></g>'),
    '<svg><rect /></svg>',svg('<g></svg>'),svg('')+svg(''),
  ])assert.equal(validateSvg(value),false,value);
});
test('malformed SVG and disguised markup cannot be downloaded as images or executable markup',()=>{
  const malformed=[svg('<rect aria-label="raw < character"/>'),svg('<rect x="1" x="2"/>'),svg('<text>forbidden ]]></text>'),svg('<rect x="1"/>').replace('</svg>',''),svg('<rect/>')+'\nRecovery prose'];
  for(const value of malformed){
    assert.equal(validateSvg(value),false,value);
    assert.equal(parseAsset({kind:'diagram',name:'diagram.svg',content:value}),null);
    for(const ext of ['xml','html'])assert.equal(parseAsset({kind:'code',name:'code.'+ext,content:'Downloadable SVG:\n'+value}),null);
    const inert=parseAsset({kind:'code',name:'code.txt',content:value});assert.equal(inert.content,value);
  }
  assert.equal(parseAsset({kind:'code',name:'code.xml',content:svg('<rect/>')}),null,'raw valid SVG must still use safe diagram route');
  assert.ok(parseAsset({kind:'diagram',name:'diagram.svg',content:svg('<rect aria-label="encoded &lt; character"/>')}));
  assert.ok(parseAsset({kind:'code',name:'code.xml',content:'<document><svg/></document>'}));
  assert.ok(parseAsset({kind:'code',name:'code.html',content:'<!DOCTYPE html><html><svg></svg></html>'}));
});
test('download payloads accept safe source extensions and exact UTF-8 text but no paths, devices or raw SVG code images',()=>{
  const raw='  const sample = "héllo 🧪";\r\n';
  const code=parseAsset({kind:'code',name:'code.ts',content:raw});
  assert.equal(code.content,raw);assert.equal(code.ext,'ts');
  assert.equal(parseAsset({kind:'diagram',name:'diagram.svg',content:svg('<path d="M0 0L1 1"/>')}).ext,'svg');
  for(const name of ['../bad.py','C:\\Users\\test.py','bad.py:ads','CON.py','aux.js','bad..js','program.exe','bad.svg','bad.cmd','bad.lnk'])assert.equal(parseAsset({kind:'code',name,content:raw}),null,name);
  assert.equal(parseAsset({kind:'diagram',name:'diagram.png',content:svg('')}),null);
  assert.equal(parseAsset({kind:'diagram',name:'diagram.svg',content:'<script>alert(1)</script>'}),null);
  assert.equal(parseAsset({kind:'code',name:'big.txt',content:'x'.repeat(MAX_ASSET_BYTES+1)}),null);
  assert.equal(parseAsset({kind:'code',name:'null.txt',content:'x\u0000y'}),null);
  assert.equal(safeSelectedPath(path.resolve('chosen','renamed.ts'),code),true);
  assert.equal(safeSelectedPath(path.resolve('chosen','changed.exe'),code),false);
  assert.equal(safeSelectedPath('relative.ts',code),false);
});
function fixture() {
  let gen=1,focus=true,visible=true,next=null;
  const webContents={mainFrame:{}},win={webContents,isDestroyed:()=>false,isFocused:()=>focus,isVisible:()=>visible};
  const calls=[],writes=[];
  const download=createChatAssetDownload({getWindow:()=>win,getGeneration:()=>gen,getDownloadsPath:()=>path.resolve('fixture-downloads'),
    showSaveDialog:async(parent,options)=>{calls.push({parent,options});return next?await next():{canceled:false,filePath:path.resolve('fixture-destination','saved.py')}},
    writeFile:async(...args)=>writes.push(args)});
  return {download,calls,writes,evt:{sender:webContents,senderFrame:webContents.mainFrame},win,setNext:f=>next=f,bump:()=>gen++,focus:v=>focus=v,visible:v=>visible=v};
}
const request={kind:'code',name:'code.py',content:'print("fixture")\r\n'};
test('trusted main-frame user click opens native Save As and only writes exact confirmed destination',async()=>{
  const t=fixture();
  assert.deepEqual(await t.download(t.evt,{...request,path:'not-authorized.py'}),{ok:true});
  assert.equal(t.calls.length,1);assert.equal(t.calls[0].parent,t.win);
  assert.equal(t.calls[0].options.defaultPath,path.resolve('fixture-downloads','code.py'));
  assert.deepEqual(t.calls[0].options.filters,[{name:'Source code',extensions:['py']}]);
  assert.deepEqual(t.writes,[[path.resolve('fixture-destination','saved.py'),request.content,'utf8']]);
});
test('foreign sender, subframe, background window, and unsafe payload never open a dialog',async()=>{
  const t=fixture();
  for(const evt of [{sender:{},senderFrame:t.evt.senderFrame},{sender:t.evt.sender,senderFrame:{}}])assert.equal((await t.download(evt,request)).ok,false);
  t.focus(false);assert.equal((await t.download(t.evt,request)).ok,false);t.focus(true);
  assert.equal((await t.download(t.evt,{...request,name:'../outside.py'})).ok,false);
  assert.equal((await t.download(t.evt,{kind:'diagram',name:'diagram.svg',content:svg('<script/>')})).ok,false);
  assert.equal(t.calls.length,0);assert.equal(t.writes.length,0);
});
test('cancelled, concurrent, stale account and renamed unsafe extension writes are refused',async()=>{
  const t=fixture();
  t.setNext(()=>({canceled:true}));
  assert.deepEqual(await t.download(t.evt,request),{ok:false,cancelled:true});
  t.setNext(()=>({canceled:false,filePath:path.resolve('fixture','bad.exe')}));
  assert.equal((await t.download(t.evt,request)).ok,false);
  let resolve;
  t.setNext(()=>new Promise(r=>resolve=r));
  const pending=t.download(t.evt,request);
  assert.equal((await t.download(t.evt,request)).ok,false);
  t.bump();resolve({canceled:false,filePath:path.resolve('fixture','saved.py')});
  assert.deepEqual(await pending,{ok:false,cancelled:true});
  assert.equal(t.writes.length,0);
});
test('SVG is saved only with its explicit .svg extension and its validated bytes unchanged',async()=>{
  const t=fixture(),content=svg('<text x="0" y="10">exact héllo</text>');
  t.setNext(()=>({canceled:false,filePath:path.resolve('fixture','diagram.svg')}));
  assert.deepEqual(await t.download(t.evt,{kind:'diagram',name:'diagram.svg',content}),{ok:true});
  assert.deepEqual(t.writes,[[path.resolve('fixture','diagram.svg'),content,'utf8']]);
});
