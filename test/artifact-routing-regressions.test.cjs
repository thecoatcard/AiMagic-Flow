const test=require('node:test');
const assert=require('node:assert/strict');
const {routeFiles,appEvidence,evidencePlan,generateEvidenceArtifact,parsePlan}=require('../chat-artifacts');
test('separates output format from explanatory topic and code request',()=>{
  for(const [prompt,formats,source] of [
    ['Create a PDF explaining JSON',['pdf'],'model'],
    ['Make a PDF about Slack',['pdf'],'model'],
    ['Create a PDF on how to use Notion',['pdf'],'model'],
    ['Make a PDF about how to use my Notion',['pdf'],'model'],
    ['Make a PDF on how to create a page in Notion',['pdf'],'model'],
    ['Make a PDF explaining how to check my Gmail inbox',['pdf'],'model'],
    ['Make a PPT on Java',['pptx'],'model'],
    ['Create an Excel sheet',['xlsx'],'model'],
    ['Make a PDF and PowerPoint on Java',['pdf','pptx'],'model'],
    ['Create a report explaining JSON as a PDF',['pdf'],'model'],
    ['i want that notes in pdf',['pdf'],'history'],
    ['Make a PDF of current news',['pdf'],'web'],
    ['Create a PDF of my latest mail',['pdf'],'apps'],
  ]){
    const route=routeFiles(prompt);assert.deepEqual(route.formats,formats,prompt);assert.equal(route.source,source,prompt);
  }
  assert.equal(routeFiles('Create a JSON parser in Java'),null);
  assert.equal(routeFiles('Write a Java program to read a JSON file'),null);
  assert.equal(routeFiles('Create a spreadsheet in Google Sheets'),null);
});
test('private sources require genuine cues and ambiguous sources fail closed',()=>{
  assert.equal(routeFiles('Create a PDF using my emails').app,'GMAIL');
  assert.equal(routeFiles('Create a PDF from my Notion').app,'NOTION');
  assert.equal(routeFiles('Create a PDF from my Google Sheets').app,'GOOGLESHEETS');
  for(const prompt of [
    'Create a PDF from my Google Drive','Make a PDF from Slack messages',
    'Make a PDF of my Gmail and Slack','Make a PDF using my emails and Notion',
    'Make a PDF on today news and my inbox','Make a PDF on today India news and my inbox','Make a PDF on Java and send it to my email'
  ])assert.ok(routeFiles(prompt)?.error,prompt);
  assert.equal(routeFiles('Make a PDF summarizing my emails from WANotifier').synthesize,true);
  assert.equal(routeFiles('Make a PDF of current news').synthesize,undefined);
  assert.equal(routeFiles('Make a PDF of current news').query,'current news');
  assert.equal(routeFiles('Create a report on current news in PDF').query,'current news');
  assert.equal(routeFiles('Create an Excel sheet with the latest stock prices').source,'web');
  assert.equal(routeFiles('Make a PDF explaining latest JSON updates').query,'latest JSON updates');
});
test('only document content from known app reads is exportable; no raw metadata or discovery',()=>{
  const secret='DO-NOT-EXPORT-CONNECTION-ID';
  const vals={range:'Sheet1!A1:B2',values:[['A','B'],[1,2]],connection_id:secret};
  assert.deepEqual(appEvidence('GOOGLESHEETS_VALUES_GET',vals),[{heading:'Sheet1!A1:B2',text:'A\tB\n1\t2'}]);
  assert.deepEqual(appEvidence('GOOGLESHEETS_SEARCH_SPREADSHEETS',vals),[]);
  const block={type:'paragraph',paragraph:{rich_text:[{plain_text:'Example',id:secret}]},id:secret};
  const notion=appEvidence('NOTION_LIST_BLOCK_CHILDREN',{results:[block],token:secret});
  assert.equal(notion[0].text,'Example');assert.doesNotMatch(JSON.stringify(notion),new RegExp(secret));
  assert.deepEqual(appEvidence('NOTION_SEARCH_NOTION_PAGE',{results:[block]}),[]);
  assert.deepEqual(appEvidence('NOTION_RETRIEVE_PAGE',{id:secret}),[]);
  assert.deepEqual(appEvidence('GMAIL_FETCH_EMAILS',{messages:[{id:secret,snippet:'Approved excerpt',subject:'Sample'}]}),[{heading:'Sample',text:'Message excerpt\nApproved excerpt'}]);
  const raw=evidencePlan('pdf',[...notion,...notion]);assert.equal(raw.sections.length,1);
  assert.throws(()=>evidencePlan('pdf',[]));
});
test('grounded synthesis receives only current source excerpts with no tools or existing history; sources cannot be fabricated',async()=>{
  const evidence=[{heading:'Article A',text:'Verified body',url:'https://example.org/a'}];
  let stored;
  const opts={format:'txt',prompt:'Summarize this article',evidence,store:{create:async(json,format)=>{stored=parsePlan(json,format);return {id:'ok'}}}};
  const ok=await generateEvidenceArtifact({...opts,stream:async args=>{
    assert.deepEqual(args.history,[]);assert.deepEqual(args.tools,[]);
    assert.match(args.systemInstruction,/untrusted evidence/);
    assert.equal(JSON.parse(args.text).sourceData[0].text,'Verified body');
    return {text:JSON.stringify({filename:'result.txt',text:'Verified body [S1]'})};
  }});
  assert.equal(ok.card.id,'ok');assert.match(stored.text,/Retrieved sources\n\[S1\] Article A - https:\/\/example.org\/a/);
  for(const text of ['Uncited claim','Fabricated [S9]','Fake [S1] https://evil.example/fake'])
    await assert.rejects(generateEvidenceArtifact({...opts,stream:async()=>({text:JSON.stringify({filename:'result.txt',text})})}));
  await assert.rejects(generateEvidenceArtifact({...opts,evidence:[]}),/No verified content/);
});

test('grounded synthesis rejects whole UTF-8 packet above gateway cap before dispatch and rejects overflowed source appendix',async()=>{
  const {CHAT_LIMITS}=require('../gateway-client');
  let calls=0,saves=0;
  const common={format:'txt',prompt:'Summary',store:{create:async()=>{saves++;}},stream:async()=>{calls++;throw Error('must not call');}};
  const tooLarge={heading:'Record',text:'\u{1F600}'.repeat(Math.ceil(CHAT_LIMITS.text/4))};
  await assert.rejects(generateEvidenceArtifact({...common,evidence:[tooLarge]}),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
  assert.equal(calls,0);assert.equal(saves,0);
  await assert.rejects(generateEvidenceArtifact({...common,guidance:'x'.repeat(CHAT_LIMITS.systemInstruction),evidence:[{heading:'Record',text:'evidence'}]}),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
  assert.equal(calls,0);assert.equal(saves,0);
  const fullDeck={filename:'deck.pptx',title:'Deck',theme:'navy',slides:Array.from({length:40},()=>({title:'Slide',body:'Evidence [S1]'}))};
  await assert.rejects(generateEvidenceArtifact({...common,format:'pptx',evidence:[{heading:'Record',text:'evidence'}],stream:async()=>({text:JSON.stringify(fullDeck)})}),{code:'FLOW_ARTIFACT_SOURCE_LIMIT'});
  assert.equal(saves,0);
});

test('terse downloadable PowerPoint requests use the preceding answer and the local synthesis route',()=>{
 const {historyArtifactEvidence}=require('../chat-artifacts');
 for(const text of ['give downloadable ppt','give me a downloadable ppt','give me a ppt about this','download ppt','export as ppt']){
   const route=routeFiles(text);
   assert.equal(route.source,'history',text);assert.deepEqual(route.formats,['pptx']);assert.equal(route.synthesize,true);
 }
 assert.equal(routeFiles('give ppt on Java').source,'model');
 assert.equal(routeFiles('Create an Excel sheet').source,'model');
 assert.equal(routeFiles("give me a downloadable ppt on today's India news").source,'web');
 assert.ok(routeFiles('give downloadable ppt and send it to my email').error);
 const good={role:'model',text:'Polymorphism: one interface, multiple implementations.'};
 const history=[good,{role:'user',text:'give downloadable ppt'},{role:'model',text:'Gateway returned HTTP 520. Try again.'},{role:'model',text:'Direct file generation or binary download attachment is not supported in this chat environment.'}];
 assert.deepEqual(historyArtifactEvidence(history),[{heading:'Previous conversation answer (not independently verified)',text:good.text}]);
 assert.deepEqual(historyArtifactEvidence([{role:'user',text:'give downloadable ppt'}]),[]);
});

test('follow-up PDF and DOCX copy the previous answer locally; decks use design synthesis',()=>{
 for(const text of ['give downloadable pdf','give downloadable docx','give downloadable ppt']){
   const route=routeFiles(text);assert.equal(route.source,'history');assert.equal(route.synthesize,text.endsWith('ppt')?true:undefined);
 }
 const exact=routeFiles('Make a PDF of the previous answer exactly as written');
 assert.equal(exact.source,'history');assert.equal(exact.synthesize,undefined);
 assert.equal(routeFiles('Make a PDF of my emails').synthesize,undefined);
});
test('comparison inputs stay scoped to Gmail and a unique spreadsheet, output determined separately',()=>{
 const a=require('../chat-artifacts');
 const prompt='Look for my five most recent job application confirmation emails in Gmail. Compare them with the Job Application Tracker spreadsheet and create a downloadable PDF summary. Read only; do not send emails or change the spreadsheet.';
 const route=routeFiles(prompt);
 assert.deepEqual(route.formats,['pdf']);assert.equal(route.limit,5);assert.deepEqual(route.apps,['GMAIL','GOOGLESHEETS']);
 assert.deepEqual(routeFiles('Create a DOCX report comparing my Gmail receipts with the Orders spreadsheet.').formats,['docx']);
 assert.ok(routeFiles(prompt.replace('do not send','send')).error);
 for(const duplicate of [false,true]){
   const scope=a.comparisonScope(prompt,5);
   const allows=(tool,args)=>scope.allows({tool,arguments:args});
   assert.equal(allows('GMAIL_SEND_EMAIL',{}),false);
   assert.equal(allows('GMAIL_FETCH_EMAILS',{query:'application',max_results:6}),false);
   assert.equal(allows('GMAIL_FETCH_EMAILS',{query:'in:anywhere',max_results:5}),false);
   assert.equal(allows('GMAIL_FETCH_EMAILS',{query:'job application confirmation',max_results:5,page_token:'private'}),false);
   const scopedGmail=JSON.parse(scope.request('GMAIL'));
   assert.equal(scopedGmail.max_results,5);
   assert.match(scopedGmail.query,/\{application applying\}/);
   assert.equal(allows('GMAIL_FETCH_EMAILS',{query:'job application confirmation',max_results:5}),false);
   assert.equal(allows('GMAIL_FETCH_EMAILS',scopedGmail),true);
   assert.deepEqual(scope.record('GMAIL_FETCH_EMAILS',{messages:[{subject:'Application',snippet:'Received by Meridian for Software Engineer'},{subject:'Private',snippet:'Hidden'}]}),{verifiedMessages:1,returnedMessages:2,unrecognizedMessages:0});
   const name='Job Application Tracker';
   assert.equal(allows('GOOGLESHEETS_SEARCH_SPREADSHEETS',{query:'Tracker',search_type:'name',max_results:5}),false);
   assert.equal(allows('GOOGLESHEETS_SEARCH_SPREADSHEETS',{query:name,search_type:'name',max_results:5}),true);
   scope.record('GOOGLESHEETS_SEARCH_SPREADSHEETS',{files:duplicate?[{name,id:'1'},{name,id:'2'}]:[{name,id:'1'}]});
   assert.equal(allows('GOOGLESHEETS_VALUES_GET',{spreadsheet_id:'2'}),false);
   scope.record('GOOGLESHEETS_GET_SHEET_NAMES',{sheet_names:['Applications','Interviews']});
   assert.equal(allows('GOOGLESHEETS_VALUES_GET',{spreadsheet_id:'1',range:'Applications!A1:X1000'}),false);
   assert.equal(allows('GOOGLESHEETS_VALUES_GET',{spreadsheet_id:'1',range:'Applications!A1:L100'}),!duplicate);
   scope.record('GOOGLESHEETS_VALUES_GET',{range:'Applications!A1:L100',values:[['Company','Role','Status','Notes'],['Meridian','Software Engineer','Applied','Private'],['Private','Unknown','Hidden']]});
   const evidence=scope.evidence();assert.equal(evidence.length,duplicate?0:2);
   assert.doesNotMatch(JSON.stringify(evidence),/Hidden|Private/);
 }
});

test('job email comparison never leaks or misreports a different role at the same employer',()=>{
 const {comparisonScope}=require('../chat-artifacts');
 const prompt='Look for my five most recent job application confirmation emails in Gmail. Compare them with the Job Application Tracker spreadsheet and create a downloadable PDF summary.';
 function collect(subject,rows){
   const scope=comparisonScope(prompt,5);
   scope.record('GMAIL_FETCH_EMAILS',{messages:[{subject,snippet:'Application received and confirmed'}]});
   scope.record('GOOGLESHEETS_SEARCH_SPREADSHEETS',{files:[{name:'Job Application Tracker',id:'1'}]});
   scope.record('GOOGLESHEETS_GET_SHEET_NAMES',{sheet_names:['Applications']});
   scope.record('GOOGLESHEETS_VALUES_GET',{values:[['Company','Role','Status'],...rows]});
   return scope.evidence();
 }
 const rows=[['Acme','Software Engineer','Applied'],['Acme','Account Manager','Rejected']];
 const resolved=collect('Acme Software Engineer application confirmation',rows);
 assert.match(JSON.stringify(resolved),/Software Engineer/);
 assert.doesNotMatch(JSON.stringify(resolved),/Account Manager|Rejected/);
 const ambig=collect('Acme application confirmation',rows);
 assert.equal(ambig.length,2);
 assert.match(JSON.stringify(ambig),/Ambiguous/);
 assert.doesNotMatch(JSON.stringify(ambig),/Account Manager|Rejected/);
 const mismatch=collect('Acme Software Engineer application confirmation',[rows[1]]);
 assert.equal(mismatch.length,2);
 assert.match(JSON.stringify(mismatch),/Ambiguous/);
 assert.doesNotMatch(JSON.stringify(mismatch),/Account Manager|Rejected/);
});
