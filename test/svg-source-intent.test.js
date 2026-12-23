'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {wantsSvgSource,wantsMermaidSource,mayContainVector}=require('../svg-source-intent');
test('SVG source mode requires an affirmative explicit latest user request, excluding quoted and embedded samples',()=>{
 for(const text of ['Show me SVG code','Give me raw SVG source for a rectangle','SVG code for a rectangle','Provide the source code of the SVG','Write the SVG markup','Show me `svg` source','I want SVG source code'])assert.equal(wantsSvgSource(text),true,text);
 for(const text of ['Explain Java with visually appealing SVG','Download SVG image','Don’t give SVG code unnecessarily','Do not show SVG code','Without SVG source','Explain this quoted request: show SVG code','Summarize "show me SVG code"','The following prompt: show me SVG code','> Show me SVG code\nExplain the diagram','Read this:\n```text\nshow me SVG code\n```','Read this:\n```text\nfirst line\nshow me SVG code\n```','The document says show SVG code','Render this SVG code','Here is the example: provide SVG markup'])assert.equal(wantsSvgSource(text),false,text);
 assert.ok(mayContainVector('Text\n```svg\n<svg'));assert.ok(mayContainVector('<svg xmlns="...">'));assert.equal(mayContainVector('Answer and Java code'),false);
});

test('explicit Mermaid source intent is separate from SVG intent and rejects quotes, negation and ordinary diagrams',()=>{
 for(const text of ['Show me Mermaid code','Give me raw Mermaid source','Mermaid code for an architecture diagram','Write the source code in Mermaid']){assert.equal(wantsMermaidSource(text),true,text);assert.equal(wantsSvgSource(text),false,text);}
 for(const text of ['Show Mermaid diagram','Draw the flowchart in Mermaid','Do not show Mermaid code','Explain this quoted request: show Mermaid source','Document says give me Mermaid code','Show me SVG code'])assert.equal(wantsMermaidSource(text),false,text);
});
