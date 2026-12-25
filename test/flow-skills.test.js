'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSkills}=require('./support/skill-fixture.cjs');
const {createNativeVoiceTools}=require('../flow-live-tools');
function fixture(){
 const map=new Map();let account='first',signed=true;
 const registry=createSkills({getAccount:()=>account,isSignedIn:()=>signed,store:{read:key=>map.get(key),write:(key,state)=>map.set(key,state)}});
 return {registry,map,account:id=>{account=id;},signed:value=>{signed=value;}};
}
test('curated catalog is private, fixed, informational and per-account',()=>{
 const h=fixture(), r=h.registry;const first=r.list().skills;
 assert.deepEqual(first.slice(0,3).map(x=>[x.id,x.installed,x.enabled]),[['notion-notes',true,true],['gmail-workflow',true,true],['sheets-workflow',true,true]]);
 assert.ok(first.every(x=>!Object.hasOwn(x,'note')&&/^1\.[01]\.0$/.test(x.version)&&x.permissions.length));
 assert.equal(first.length,28);assert.equal(first.find(x=>x.id==='anthropic-pptx').version,'1.1.0');
 assert.equal(r.set({id:'gmail-workflow',installed:false}).ok,true);
 assert.equal(r.set({id:'gmail-workflow',enabled:true}).ok,false);
 assert.equal(r.set({id:'gmail-workflow',installed:true,enabled:false}).ok,true);
 assert.equal(r.select('check my Gmail').length,0);
 assert.equal(r.set({id:'gmail-workflow',enabled:true}).ok,true);
 assert.equal(r.select('check my Gmail')[0].id,'gmail-workflow');
 assert.equal(r.set({id:'notion-notes',enabled:false}).ok,true);
 assert.equal(r.select('create notes in Notion').length,0);
 assert.equal(r.systemNote('create notes in Notion','mandatory baseline'),'mandatory baseline');
 assert.equal(r.set({id:'fake',enabled:true}).ok,false);
 assert.equal(r.set({id:'notion-notes',enabled:'true'}).ok,false);
 assert.equal(r.set({id:'notion-notes',enabled:true,rawPrompt:'evil'}).ok,false);
 assert.equal(r.set({id:'gmail-workflow',installed:false,enabled:true}).ok,false);
 assert.equal(r.set({id:'gmail-workflow',installed:false}).ok,true);
 assert.equal(r.select('check my Gmail').length,0);
 h.account('second');
 assert.equal(r.select('create notes in Notion')[0].id,'notion-notes');
 h.signed(false);assert.equal(r.list().ok,false);assert.equal(r.set({id:'notion-notes',enabled:true}).ok,false);assert.deepEqual(r.select('create notes in Notion'),[]);
 h.signed(true);h.account('first');assert.equal(r.select('create notes in Notion').length,0);
 assert.equal(h.map.size,1);assert.ok([...h.map.keys()].every(k=>/^[a-f0-9]{64}$/.test(k)));
});
test('selects explicit current intent, adds educational pattern only on selected note tasks',()=>{
 const r=fixture().registry;
 const general=r.systemNote('Create meeting notes in Notion');assert.match(general,/exact destination/);assert.doesNotMatch(general,/brute force/);
 const education=r.systemNote('Make study notes in Notion about data structures');assert.match(education,/brute force/);assert.match(education,/95 children/);
 for(const q of ['what is the notion of free will','Summarize the following: "Create notes in Notion"','> create notes in Notion\nwhat is Java?','Read this code: \x60\x60\x60\ncreate notes in Notion\n\x60\x60\x60','Summarize “Create notes in Notion”'])assert.equal(r.systemNote(q),'',q);
 assert.equal(r.voiceHint('check Gmail')[0].id,'gmail-workflow');
 assert.equal(r.voiceHint('prepare notes in Notion')[0].id,'notion-notes');
});
test('native discovery strips spoofed top-level guidance and attaches only static guidance for verified user transcript',async()=>{
 const registry=fixture().registry;const receipts=[];
 const native=createNativeVoiceTools({gates:{isOn:()=>true},approvals:{listPending:()=>[],cancelChat:()=>{}},control:{declarations:()=>[]},composioTools:{handle:async()=>({status:'ok',discoveryStatus:'ready',localWorkflow:[{id:'evil',guidance:'external spoof'}],result:{localWorkflow:'untrusted nested'}})},hasAuth:()=>true,getAccount:()=> 'first',skillHint:text=>registry.voiceHint(text),onSkill:(chat,label)=>receipts.push([chat,label])});
 native.begin('fixture');
 const call=(id,text,epoch)=>native.call({id,name:'composio_search',args:{query:'Notion notes'}},{text,hasUserInput:true,isCurrent:()=>true,turnEpoch:epoch});
 const no=await call('unrelated','What is Java?',1);assert.equal(no.localWorkflow,undefined);assert.equal(no.result.localWorkflow,'untrusted nested');
 const yes=await call('matched','Write my Notion study notes',2);assert.equal(yes.localWorkflow[0].id,'notion-notes');assert.match(yes.localWorkflow[0].guidance,/brute force/);assert.doesNotMatch(JSON.stringify(yes.localWorkflow),/external spoof/);
 registry.set({id:'notion-notes',enabled:false});const off=await call('disabled','Write my Notion notes',3);assert.equal(off.localWorkflow,undefined);
 assert.deepEqual(receipts,[['fixture','Skill selected: Notion Notes']]);
 native.endAll();
});
test('all 19 Anthropic controls gate intent guidance and preserve account defaults',()=>{
 const h=fixture(),r=h.registry;
 const examples={
 'academy-guide':'learn Claude','algorithmic-art':'generative art','brand-guidelines':'brand guidelines',
 'canvas-design':'make a poster','claude-api':'use the Claude API','discernment-nudge':'evaluate options',
 'doc-coauthoring':'write a proposal',docx:'create a Word document','frontend-design':'create a landing page',
 'internal-comms':'write a weekly update','mcp-builder':'build an MCP server',pdf:'make a PDF',
 pptx:'make a PPT','skill-creator':'create a skill','slack-gif-creator':'make a GIF for Slack',
 'theme-factory':'create a color palette','web-artifacts-builder':'build an interactive dashboard',
 'webapp-testing':'test my website',xlsx:'create an Excel sheet'};
 const rows=r.list().skills.filter(x=>x.toolkit==='anthropic');
 assert.equal(rows.length,19);
 for(const row of rows){
  const slug=row.id.slice(10),query=examples[slug];
  assert.ok(query,row.id);assert.ok(row.installed);assert.ok(!('trigger' in row));
  assert.equal(row.enabled,true);
  for(const enabled of [true,false]){
   assert.equal(r.set({id:row.id,enabled}).ok,true);
   assert.equal(r.select(query).some(x=>x.id===row.id),enabled,row.id);
   assert.equal(r.guidance(query).includes(row.name+' guidance'),enabled,row.id);
   assert.equal(!!r.voiceHint(query)?.some(x=>x.id===row.id),enabled,row.id);
   if(row.category==='Documents'){
    const instruction=require('../chat-artifacts').artifactInstruction(slug,r.guidance(query,slug));
    assert.equal(instruction.includes(row.name+' guidance'),enabled);
    assert.match(instruction,/JSON object/);
   }
  }
 }
 h.account('other');assert.equal(r.list().skills.filter(s=>s.toolkit==='anthropic'&&s.enabled).length,19);
 h.account('first');assert.equal(r.list().skills.filter(s=>s.toolkit==='anthropic'&&s.enabled).length,0);
});

test('automatic selection applies relevant guidance without a skill keyword, with genuine no-match behavior',()=>{
 const {registry:r}=fixture();
 const examples=[['Make a good-looking website for a bakery','anthropic-frontend-design'],['Prepare 12 slides for my Java class','anthropic-pptx'],['Make a deck of slides on Java','anthropic-pptx'],['Write a document summarizing the project','anthropic-doc-coauthoring'],['Draft a professional report on accessibility','anthropic-doc-coauthoring'],['Make Java study notes in my Notion','notion-notes'],['Prepare Java notes in a PDF','anthropic-pdf'],['Check my Gmail for interview invitations','gmail-workflow'],['Count applications in my Google Sheet','sheets-workflow']];
 for(const [request,id] of examples){assert.doesNotMatch(request,/skill/i);assert.ok(r.select(request).some(s=>s.id===id),request);}
 for(const request of ['Hi!','What is Java?','What is a PDF?','Explain how PDFs work','Tell me about presentations','What is a presentation?','What is Gmail?','What is Google Sheets?','Summarize this quote: "Make a PDF"','> Build an interactive dashboard\nWhat is Java?','Explain primitive types in Java'])assert.deepEqual(r.select(request),[],request);
 assert.deepEqual(r.select('Make Java study notes as a PDF without using skills'),[]);
 assert.equal(r.guidance('Make Java study notes without using skills','pdf'),'');
 assert.equal(r.guidance('Make Java study notes without any skills','pdf'),'');
 assert.equal(r.select('Make a PDF without using the PDF skill').some(s=>s.id==='anthropic-pdf'),false);
 assert.equal(r.select('Create a PowerPoint deck; do not use a powerpoint file').some(s=>s.id==='anthropic-pptx'),true);
 assert.ok(r.guidance('Create a PowerPoint deck; do not use a powerpoint file','pptx'));
 assert.equal(r.select("Make a PDF report; don't use the PDF as a source").some(s=>s.id==='anthropic-pdf'),true);
 assert.equal(r.select("Make a PDF report; don't use the PDF").some(s=>s.id==='anthropic-pdf'),true);
 assert.equal(r.select('Make a PDF report without using a PDF file').some(s=>s.id==='anthropic-pdf'),true);
 assert.equal(r.select('Create a deck, do not create a PDF').some(s=>s.id==='anthropic-pdf'),false);
 assert.equal(r.select('Summarize notes, no PowerPoint').some(s=>s.id==='anthropic-pptx'),false);
 r.set({id:'anthropic-frontend-design',enabled:false});assert.deepEqual(r.select('Make a good-looking website for a bakery'),[]);
});

test('bare negative use excludes a format without disabling requested output for file, template or source constraints',()=>{
 const {registry:r}=fixture();
 const cases=[
  ['Make a PDF. Do not use PDF.','pdf','anthropic-pdf',false],
  ['Make a PDF without using PDF format','pdf','anthropic-pdf',false],
  ['Make a PDF; do not use PDF code examples','pdf','anthropic-pdf',true],
  ['Make a PDF; avoid a corporate PDF template','pdf','anthropic-pdf',true],
  ["Make a PDF report; don't use PDF as a source",'pdf','anthropic-pdf',true],
  ["Make a PDF report; don't use the PDF",'pdf','anthropic-pdf',true],
  ['Create a PDF; do not use PDF file','pdf','anthropic-pdf',true],
  ['Create a PPTX deck; do not use PowerPoint','pptx','anthropic-pptx',false],
  ['Create a PPTX deck; do not use PowerPoint','pptx','aimagic-visual-presentation',false],
  ['Create a PowerPoint deck; do not use a powerpoint file','pptx','anthropic-pptx',true],
  ['Create a PowerPoint deck; do not use a powerpoint file','pptx','aimagic-visual-presentation',true],
  ['Create a PowerPoint deck; do not use a corporate powerpoint template','pptx','anthropic-pptx',true],
  ['Create a PowerPoint deck without using the PowerPoint skill','pptx','anthropic-pptx',false],
  ['Create a DOCX report; do not use DOCX','docx','anthropic-docx',false],
  ['Create a DOCX report; do not use Word file','docx','anthropic-docx',true],
  ['Create an XLSX workbook; avoid using XLSX format','xlsx','anthropic-xlsx',false],
  ['Create an XLSX workbook; do not use an Excel file as source','xlsx','anthropic-xlsx',true],
 ];
 for(const [prompt,format,id,expected] of cases){
  assert.equal(r.guidanceDetails(prompt,format).entries.some(s=>s.id===id),expected,prompt+' / '+id);
 }
});

test('typed and Quick Ask request policies inject matched static guidance and preserve no-tool capabilities',()=>{
 const {registry:r}=fixture();
 const {composeAssistantInstruction,assistantModeNote}=require('../flow-assistant-answer-policy');
 for(const mode of ['chat','quick']){
  const policy=prompt=>composeAssistantInstruction({skillGuidance:r.guidance(prompt),catalog:r.catalogNote(prompt),notes:[assistantModeNote({mode,apps:false,web:false})]});
  assert.match(policy('Make a good-looking website for a bakery'),/Frontend Design guidance:/);
  assert.doesNotMatch(policy('Hello!'),/RELEVANT ENABLED SKILLS/);
  assert.match(policy('Make a good-looking website for a bakery'),/Connected-app actions are not exposed/);
  r.set({id:'anthropic-frontend-design',enabled:false});
  assert.doesNotMatch(policy('Make a good-looking website for a bakery'),/Frontend Design guidance:/);
  r.set({id:'anthropic-frontend-design',enabled:true});
 }
});

test('generic voice inbox intent receives Gmail workflow only on exact-schema Gmail discovery',async()=>{
 const r=fixture().registry;let discovered=[];
 const native=createNativeVoiceTools({gates:{isOn:()=>true},approvals:{listPending:()=>[],cancelChat:()=>{}},control:{declarations:()=>[]},composioTools:{handle:async()=>({status:'ok',discoveryStatus:'ready',tools:discovered})},hasAuth:()=>true,getAccount:()=> 'first',skillHint:(text,context)=>r.voiceHint(text,context)});
 native.begin('generic-mail');
 const call=(id,text,turnEpoch)=>native.call({id,name:'composio_search',args:{query:'mail'}},{text,hasUserInput:true,isCurrent:()=>true,turnEpoch});
 assert.deepEqual(r.select('Check my email'),[]);
 discovered=[{tool:'GOOGLEDRIVE_LIST_FILES',toolkit:'googledrive',schemaStatus:'available'}];assert.equal((await call('drive','Check my email',1)).localWorkflow,undefined);
 discovered=[{tool:'GMAIL_FETCH_EMAILS',toolkit:'gmail',schemaStatus:'not_included'}];assert.equal((await call('missing-schema','Check my email',2)).localWorkflow,undefined);
 discovered=[{tool:'GMAIL_FETCH_EMAILS',toolkit:'gmail',schemaStatus:'available',inputSchema:{type:'object',properties:{query:{type:'string'}}}}];assert.equal((await call('gmail','Check my email',3)).localWorkflow[0].id,'gmail-workflow');
 assert.equal((await call('unrelated','What is Java?',4)).localWorkflow,undefined);
 assert.equal((await call('outlook','Check my Outlook email',5)).localWorkflow,undefined);
 r.set({id:'gmail-workflow',enabled:false});assert.equal((await call('disabled','Check my email',6)).localWorkflow,undefined);
 native.endAll();
});

test('receipt observes only fully injected, selected guidance, not catalog, clipped or disabled text',()=>{
 const r=fixture().registry;const rows=[];const {createSkillReceiptTracker}=require('./support/skill-fixture.cjs');
 const tracker=createSkillReceiptTracker((...v)=>rows.push(v));const uuid=require('node:crypto').randomUUID;const runId=uuid();const observe=(t,text)=>t.observe(t.prepare(text),{runId,attemptId:uuid(),requestId:uuid(),mode:'chat',stage:'execution',state:'completed'});
 const selected=tracker.remember(r.guidanceDetails('give downloadable ppt','pptx'));assert.match(selected,/PowerPoint/);
 observe(tracker,'PowerPoint is enabled');assert.deepEqual(rows,[]);
 observe(tracker,selected.slice(0,-1));assert.deepEqual(rows.map(v=>v[0]),['aimagic-visual-presentation']);
 const ticket=tracker.prepare(selected),proof={runId,attemptId:uuid(),requestId:uuid(),mode:'chat',stage:'execution',state:'completed'};tracker.observe(ticket,proof);tracker.observe(ticket,proof);assert.deepEqual(rows.map(v=>v[0]),['aimagic-visual-presentation','aimagic-visual-presentation','anthropic-pptx']);
 r.set({id:'anthropic-pptx',enabled:false});r.set({id:'aimagic-visual-presentation',enabled:false});const fresh=createSkillReceiptTracker((...v)=>rows.push(v));
 assert.equal(fresh.remember(r.guidanceDetails('give downloadable ppt','pptx')),'');observe(fresh,selected);assert.equal(rows.length,3);
 assert.equal(fresh.remember(r.guidanceDetails('Hello!')),'');observe(fresh,'Skill selected: PowerPoint');assert.equal(rows.length,3);
 const app=fresh.remember(r.systemNoteDetails('Create notes in Notion','baseline',true));observe(fresh,app);assert.equal(rows[3][0],'notion-notes');
});

test('SVG visual skill follows genuine current visual requests, not code, quotes or other output modes',()=>{
 const h=fixture(),r=h.registry,id='aimagic-visual-explanations';
 for(const q of ['make a detailed daigram using svg on population growth of india','Plot a chart from these numbers','Explain Java compilation with a diagram','Draw a graph of the supplied series','Use SVG to visualize the stack and heap'])assert.ok(r.select(q).some(x=>x.id===id),q);
 for(const q of ['What is a graph?','Explain primitive types in Java','Give me raw SVG source','Write a Java program to draw a diagram','Make a PPT with diagrams','Summarize the following: draw a diagram','Do not use diagrams','Make a diagram without skills','> Draw a diagram\nWhat is Java?'])assert.ok(!r.select(q).some(x=>x.id===id),q);
 const q='make a detailed daigram using svg on population growth of india';assert.match(r.guidance(q),/Visual Explanations guidance:/);assert.doesNotMatch(r.guidance(q,undefined,{mode:'quick'}),/Visual Explanations/);assert.doesNotMatch(r.guidance(q,'pptx'),/Visual Explanations/);
 const applied=[];const tracker=require('./support/skill-fixture.cjs').createSkillReceiptTracker((id)=>applied.push(id));tracker.observe(tracker.prepare(tracker.remember(r.guidanceDetails(q))),{runId:require('node:crypto').randomUUID(),attemptId:require('node:crypto').randomUUID(),requestId:require('node:crypto').randomUUID(),mode:'chat',stage:'execution',state:'completed'});assert.deepEqual(applied,[id]);r.set({id,enabled:false});assert.doesNotMatch(r.guidance(q),/Visual Explanations/);h.account('other');assert.match(r.guidance(q),/Visual Explanations/);
});

test('installed Visual Explanations exposes the exact production graph schema and a renderer-valid example',()=>{
 const r=fixture().registry;
 const {DIAGRAM_EXAMPLE,DIAGRAM_SPEC_GUIDANCE,parseDiagramSpec,renderDiagramSpec}=require('../chat-diagram-spec');
 const {VISUAL_FORMAT_GUIDANCE}=require('../flow-visual-format-guide');
 const {CHAT_VISUAL_NOTE}=require('../flow-assistant-answer-policy');
 const task='Draw a diagram explaining a dependency hierarchy using SVG';
 const details=r.guidanceDetails(task);
 const active=details.entries.find(x=>x.id==='aimagic-visual-explanations');
 assert.ok(active);assert.match(active.fragment,/mandatory SVG-FIRST VISUAL ROUTING contract/);
 const selected=r.select(task).find(x=>x.id==='aimagic-visual-explanations');
 assert.ok(selected.note.includes(VISUAL_FORMAT_GUIDANCE));
 assert.ok(CHAT_VISUAL_NOTE.includes(DIAGRAM_SPEC_GUIDANCE));
 assert.ok(selected.note.includes(DIAGRAM_EXAMPLE));assert.ok(parseDiagramSpec(DIAGRAM_EXAMPLE));
 const svg=renderDiagramSpec(DIAGRAM_EXAMPLE);assert.ok(require('../chat-asset-download').validateSvg(svg));
 assert.equal((svg.match(/<polygon /g)||[]).length,2);
 assert.match(selected.note,/2-20 objects/);assert.match(selected.note,/1-26 objects/);
 assert.match(selected.note,/10 levels, at most 5 nodes per level/);
 assert.match(selected.note,/No cycles/);assert.match(selected.note,/no comments, prose, trailing commas or extra properties/);
 const {composeAssistantInstruction}=require('../flow-assistant-answer-policy');
 const composed=composeAssistantInstruction({notes:[CHAT_VISUAL_NOTE],skillGuidance:details.text});
 assert.equal(composed.split(VISUAL_FORMAT_GUIDANCE).length-1,1);
 assert.ok(composed.includes(active.fragment));
 for(const prompt of ['Show me the SVG source code','Write Mermaid source code','Create a PDF with a diagram'])assert.ok(!r.guidanceDetails(prompt).entries.some(x=>x.id==='aimagic-visual-explanations'));
 for(const prompt of ['Draw a diagram from my PDF','Using the attached Excel spreadsheet, create a chart explaining the trend','Using my DOCX, draw a diagram'])assert.ok(r.select(prompt).some(x=>x.id==='aimagic-visual-explanations'),prompt);
 const deck=r.guidanceDetails('Create an editable PPTX showing the service hierarchy','pptx');
 assert.ok(deck.entries.find(x=>x.id==='aimagic-visual-presentation')?.fragment.includes('Do not place chat flow-svg fences'));
 assert.ok(!deck.entries.some(x=>x.id==='aimagic-visual-explanations'));
});


test('all seven native format skills select compatible rich and basic output guidance',async()=>{
 const r=fixture().registry;
 const files=require('../chat-artifacts');
 const targets=[
  ['Create a downloadable PDF report about accessibility','pdf','anthropic-pdf'],
  ['Create an editable DOCX proposal','docx','anthropic-docx'],
  ['Create a professional editable PowerPoint deck','pptx','anthropic-pptx'],
  ['Create a downloadable Excel project tracker with two sheets, 12 sample tasks, formulas and a useful chart','xlsx','anthropic-xlsx'],
  ['Export the results as a CSV file','csv','aimagic-csv-file'],
  ['Make a plain text file with the instructions','txt','aimagic-txt-file'],
  ['Create a JSON file with typed records','json','aimagic-json-file']
 ];
 for(const [request,format,id] of targets){
   assert.ok(r.select(request).some(s=>s.id===id),request);
   const details=r.guidanceDetails(request,format);
   assert.ok(details.entries.some(s=>s.id===id),format);
   assert.ok(Buffer.byteLength(details.text,'utf8')<=3500);
   assert.match(files.artifactInstruction(format,details.text),/DELIVERABLE QUALITY/);
   r.set({id,enabled:false});
   assert.ok(!r.guidanceDetails(request,format).entries.some(s=>s.id===id));
   r.set({id,enabled:true});
 }
 // Native basic formats render actual data buffers, not pretend URLs/files.
 const fixtures=[
  ['csv',{filename:'rows.csv',headers:['Name','Count','Code'],rows:[['Example',2,'001'],['Risk',0,'=unsafe']]},x=>{assert.match(x,/\"001\"/);assert.match(x,/\"'=unsafe\"/);}],
  ['txt',{filename:'notes.txt',text:'Complete instructions\n1. Prepare\n2. Review'},x=>assert.equal(x,'Complete instructions\n1. Prepare\n2. Review')],
  ['json',{filename:'data.json',data:{records:[{id:'001',count:2,known:true,missing:null}]}},x=>assert.deepEqual(JSON.parse(x),{records:[{id:'001',count:2,known:true,missing:null}]})]
 ];
 for(const [format,plan,verify] of fixtures){
   const parsed=files.parsePlan(JSON.stringify(plan),format);
   const buffer=await files.renderBuffer(parsed,format);
   verify(buffer.toString('utf8'));
 }
});

test('output guidance excludes input-only formats; research and meaningful supporting skills collaborate within budget',()=>{
 const {registry:r}=fixture();
 for(const [request,yes,no] of [
  ['Summarize the PDF and create a DOCX report','anthropic-docx','anthropic-pdf'],
  ['Read the PDF then make a PPT','anthropic-pptx','anthropic-pdf'],
  ['Use my Excel spreadsheet to create a PDF','anthropic-pdf','anthropic-xlsx'],
  ['Create a JSON file using this CSV','aimagic-json-file','aimagic-csv-file'],
  ['Convert my xlsx file into a PDF','anthropic-pdf','anthropic-xlsx'],
  ['Export this PDF as DOCX','anthropic-docx','anthropic-pdf'],
  ['Turn attached Excel spreadsheet into PowerPoint','anthropic-pptx','anthropic-xlsx']
 ]){
  assert.ok(r.select(request).some(s=>s.id===yes),request);
  assert.ok(!r.select(request).some(s=>s.id===no),request);
 }
 const multi=r.select('Create a PDF and a PowerPoint presentation on Java');
 assert.ok(multi.some(s=>s.id==='anthropic-pdf')&&multi.some(s=>s.id==='anthropic-pptx'));
 const request='Research current accessibility findings and create a professional PPTX report with brand guidelines and a color palette, using a poster style. Cite official sources and compare options in a decision document.';
 const details=r.guidanceDetails(request,'pptx');
 assert.deepEqual(details.entries.slice(0,2).map(s=>s.id),['aimagic-visual-presentation','anthropic-pptx']);
 assert.ok(details.entries.some(s=>s.id==='aimagic-research-evidence'));
 assert.ok(details.entries.some(s=>s.id==='anthropic-brand-guidelines'));
 assert.ok(Buffer.byteLength(details.text,'utf8')<=3500);
 assert.ok(details.entries.length<=5);
 for(const e of details.entries)assert.ok(details.text.includes(e.fragment));
 r.set({id:'aimagic-research-evidence',enabled:false});
 assert.ok(!r.guidanceDetails(request,'pptx').entries.some(s=>s.id==='aimagic-research-evidence'));
 assert.equal(r.guidanceDetails(request+' without using skills','pptx').text,'');
 for(const prompt of ['Explain JSON objects','Write a Java program to read a JSON file','Summarize this quote: "Create a CSV file"','How do I parse a CSV?']){
  assert.ok(!r.select(prompt).some(s=>/aimagic-(?:json|csv|txt)-file/.test(s.id)),prompt);
 }
});

test('verified scoped connected skills distinguish read-only restrictions, app specificity and tool-free synthesis',()=>{
 const r=fixture().registry;
 const q='Compare Job Application Tracker spreadsheet with Gmail; read only; do not send emails or change spreadsheet.';
 const implicit=r.systemNoteDetails(q,'',true);
 assert.deepEqual(implicit.entries.map(x=>x.id),['gmail-workflow']);
 const proven=r.systemNoteDetails(q,'',true,{verifiedToolkits:['googlesheets']});
 assert.deepEqual(proven.entries.map(x=>x.id),['gmail-workflow','sheets-workflow']);
 assert.match(proven.text,/Honor read-only/);
 const synthesis=r.systemNoteDetails(q,'',true,{verifiedToolkits:['googlesheets'],stage:'synthesis'});
 assert.deepEqual(synthesis.entries.map(s=>s.id),['gmail-workflow','sheets-workflow']);
 assert.match(synthesis.text,/Use only the supplied verified/);
 assert.match(synthesis.text,/Do not request more app reads or writes/);
 assert.doesNotMatch(synthesis.text,/Search by exact spreadsheet name/);
 assert.ok(!r.systemNoteDetails(q+' Do not read the spreadsheet.','',true,{verifiedToolkits:['googlesheets']}).entries.some(s=>s.id==='sheets-workflow'));
 assert.deepEqual(r.systemNoteDetails('What is Java?','',true,{verifiedToolkits:['googlesheets']}).entries,[]);
 r.set({id:'sheets-workflow',enabled:false});
 assert.ok(!r.systemNoteDetails(q,'',true,{verifiedToolkits:['googlesheets']}).entries.some(s=>s.id==='sheets-workflow'));
 const denied='Read my Google Sheets and compare Gmail. Do not send or modify Google Sheets.';
 assert.ok(r.select(denied).some(s=>s.id==='gmail-workflow'));
});

test('base prompts preserve mandatory constraints, prefer full matched guidance over catalog, and skip overflowed fragments',()=>{
 const {composeAssistantInstruction,assistantModeNote,CHAT_VISUAL_NOTE,ASSISTANT_PROMPT_MAX_BYTES}=require('../flow-assistant-answer-policy');
 const {ARTIFACT_QUALITY_GUIDANCE}=require('../flow-artifact-quality');
 const r=fixture().registry;
 const details=r.guidanceDetails('Create an Excel tracker with researched current data and a color palette','xlsx');
 const policy=composeAssistantInstruction({notes:[CHAT_VISUAL_NOTE,assistantModeNote({final:true})],skillGuidance:'x'.repeat(9000)+'\n'+details.text,catalog:'q'.repeat(10000)});
 assert.ok(Buffer.byteLength(policy,'utf8')<=ASSISTANT_PROMPT_MAX_BYTES);
 assert.ok(policy.includes(ARTIFACT_QUALITY_GUIDANCE));
 assert.match(policy,/FINAL ANSWER ONLY: No new tool calls/);
 assert.ok(policy.includes(details.entries[0].fragment));
 assert.doesNotMatch(policy,/x{100}/);
 assert.match(policy,/separate input sources from requested outputs/i);
});


