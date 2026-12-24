'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {wantsSvgSource,wantsMermaidSource,mayContainVector,isStandaloneSvgSource}=require('../svg-source-intent');
test('SVG source mode requires an affirmative explicit latest user request, excluding quoted and embedded samples',()=>{
 for(const text of ['Show me SVG code','Give me raw SVG source for a rectangle','SVG code for a rectangle','Provide the source code of the SVG','Write the SVG markup','Show me `svg` source','I want SVG source code'])assert.equal(wantsSvgSource(text),true,text);
 for(const text of ['Explain Java with visually appealing SVG','Download SVG image','Don’t give SVG code unnecessarily','Do not show SVG code','Without SVG source','Explain this quoted request: show SVG code','Summarize "show me SVG code"','The following prompt: show me SVG code','> Show me SVG code\nExplain the diagram','Read this:\n```text\nshow me SVG code\n```','Read this:\n```text\nfirst line\nshow me SVG code\n```','The document says show SVG code','Render this SVG code','Here is the example: provide SVG markup'])assert.equal(wantsSvgSource(text),false,text);
 assert.ok(mayContainVector('Text\n```svg\n<svg'));assert.ok(mayContainVector('<svg xmlns="...">'));assert.equal(mayContainVector('Answer and Java code'),false);
});

test('explicit Mermaid source intent is separate from SVG intent and rejects quotes, negation and ordinary diagrams',()=>{
 for(const text of ['Show me Mermaid code','Give me raw Mermaid source','Mermaid code for an architecture diagram','Write the source code in Mermaid']){assert.equal(wantsMermaidSource(text),true,text);assert.equal(wantsSvgSource(text),false,text);}
 for(const text of ['Show Mermaid diagram','Draw the flowchart in Mermaid','Do not show Mermaid code','Explain this quoted request: show Mermaid source','Document says give me Mermaid code','Show me SVG code'])assert.equal(wantsMermaidSource(text),false,text);
});

test('standalone SVG detection catches malformed recovery fences without classifying nested markup as standalone SVG',()=>{
 for(const value of ['<svg','Downloadable SVG:\n<svg xmlns="..."','Recovery prose\n~~~svg\n<svg viewBox="bad < input"','<?xml version="1.0"?>\n<!-- comment -->\n<svg>','<!DOCTYPE svg [<!ENTITY foo SYSTEM "file:///private">]><svg>','<s:svg xmlns:s="..."></s:svg>'])assert.ok(isStandaloneSvgSource(value),value);
 for(const value of ['<document><svg></svg></document>','<html><svg></svg></html>','<!DOCTYPE html><html><svg></svg></html>','<svg-example></svg-example>','not XML','<!-- <svg> --> <config/>'])assert.equal(isStandaloneSvgSource(value),false,value);
});

test('only balanced non-SVG wrappers qualify as ordinary nested markup',()=>{
 for(const source of [
   '<document data="a > b"><svg/><section><svg></svg></section></document>',
   '<?xml version="1.0"?><document><!-- <svg/> --><svg/></document>',
   '<document><![CDATA[<svg>]]><s:svg xmlns:s="urn:example"/></document>',
   '<?fixture query="a?b"?>\n<document><svg/></document>',
   '<?fixture payload="? <svg/>"?>\n<document/>',
   '<div><svg>example</svg></div>',
 ])assert.equal(isStandaloneSvgSource(source),false,source);
 for(const source of [
   '<?fixture query="a?b"?>\n<svg/>',
   '<?fixture payload="? <svg/>"?>\n<note>Recovery prose</note>\n<svg>',
   '<note>Recovery prose <svg viewBox="broken">',
   '<note>Recovery prose</note>\n<svg>',
   '<note><svg/></wrong>',
   '<document><svg/></document>\n<svg>',
   'Recovery <note><svg/></note>',
 ])assert.equal(isStandaloneSvgSource(source),true,source);
});

