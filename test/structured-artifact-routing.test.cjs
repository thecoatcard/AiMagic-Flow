'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {routeFiles}=require('../chat-artifacts');
const exact=fs.readFileSync(path.join(__dirname,'fixtures','java-streams-masterclass-user-prompt.txt'),'utf8');
test('original unshortened structured masterclass brief routes to editable PPTX and ordered dependent outputs',()=>{
 assert.ok(exact.length>11000);assert.match(exact,/100–150 slides/);assert.match(exact,/Streams from files/);
 const route=routeFiles(exact);assert.equal(route.source,'model');assert.deepEqual(route.formats,['pptx']);assert.deepEqual(route.deliverables,[{kind:'pptx',role:'primary'},{kind:'pdf',role:'dependent',relationship:'mirror'},{kind:'java',role:'dependent'},{kind:'exercises',role:'dependent'},{kind:'cheat-sheet',role:'dependent'},{kind:'verification',role:'dependent'}]);
});
test('Markdown command headings and role prefaces preserve real artifact intent',()=>{
 for(const p of ['# Create a downloadable PPTX about Java','## Generate an editable PowerPoint presentation about databases','Act as a technical educator.\n\nCreate a downloadable PDF about Java.'])assert.ok(routeFiles(p)?.formats.length,p);
 assert.equal(routeFiles('# Explain Streams from files.'),null);
 assert.equal(routeFiles('Create a PPT about file handling').source,'model');assert.equal(routeFiles('Create a PDF about databases').source,'model');assert.equal(routeFiles('Create a PPT explaining Google Drive').source,'model');
 assert.equal(routeFiles('# Create a PPT about Java\n\n## Curriculum\n- Streams from files\n- Streams from messages').source,'model');
});
test('explicit private or attached-file reads remain fail-closed or route to the correct connector',()=>{
 for(const p of ['Create a PDF from my files','Create a PDF by reading my uploaded Java file','Create a PDF from my Google Drive documents','# Create a PPT\n- Read files from my Google Drive']){
  const route=routeFiles(p);assert.ok(route?.error||route?.source==='apps',p);
 }
 assert.equal(routeFiles('# Create a PDF using my Gmail inbox').source,'apps');
 assert.ok(routeFiles('Create a PDF from files')?.error);
});

test('negative styling constraints in original masterclass prompt keep real PowerPoint and visual guidance enabled',()=>{
 const {createSkills}=require('./support/skill-fixture.cjs');const r=createSkills({getAccount:()=> 'fixture',isSignedIn:()=>true,store:{read:()=>null,write:()=>{}}});
 const ids=r.guidanceDetails(exact,'pptx').entries.map(x=>x.id);assert.ok(ids.includes('aimagic-visual-presentation'));assert.ok(ids.includes('anthropic-pptx'));assert.ok(ids.includes('anthropic-theme-factory'));
 assert.ok(r.guidance('Create a PDF. Do not use a generic corporate PDF template.','pdf').includes('PDF guidance'));
 assert.equal(r.guidance('Create a PowerPoint without using the PowerPoint skill','pptx').includes('PowerPoint · PPTX guidance:'),false);
 assert.equal(r.guidance('Make a PDF. Do not use PDF.','pdf').includes('PDF guidance:'),false);
 for(const constraint of ['Do not use PDF as a source.','Do not use PDF code examples.','Do not use the PDF file.','Do not use a generic PDF template.'])assert.ok(r.guidance('Create a PDF. '+constraint,'pdf').includes('PDF guidance:'),constraint);
 assert.ok(r.guidanceDetails('Create a PowerPoint. Do not use a PowerPoint file.','pptx').entries.some(x=>x.id==='aimagic-visual-presentation'));
});

