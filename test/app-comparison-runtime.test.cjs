'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {runAppComparison,safeComparisonText}=require('../chat-app-comparison');
const {createComposioTools}=require('../flow-composio-tools');
const {createAutoApprovalPolicy,withinUserRequest}=require('../flow-auto-approval');
const PROMPT='Look for my five most recent job application confirmation emails in Gmail. Compare them with the Job Application Tracker spreadsheet and create a downloadable PDF summary of the matched roles and status. Read only; do not send emails or change the spreadsheet.';
const GMAIL_QUERY='{job role position hiring recruitment employment career candidate recruiter recruiting subject:"your application for" subject:"application received" subject:"application recieved" subject:"thank you for your interest"} {application applying} {confirmation confirmed received recieved submitted acknowledged receipt "thank you for applying" "thanks for applying" "thank you for your application" "thank you for your interest"} -subject:"application for a personal loan" -subject:"application for a mortgage" -subject:"college admission application" -subject:"university admission application"';
const GMAIL='GMAIL_FETCH_EMAILS', SEARCH='GOOGLESHEETS_SEARCH_SPREADSHEETS', NAMES='GOOGLESHEETS_GET_SHEET_NAMES', VALUES='GOOGLESHEETS_VALUES_GET';
const ID='sheetId1234567', G='a'.repeat(64), S='b'.repeat(64);
const schema=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const str={type:'string'},int={type:'integer'},bool={type:'boolean'};
const schemas={
 [GMAIL]:schema({query:str,max_results:int,user_id:str,verbose:bool,include_payload:bool}),
 [SEARCH]:schema({query:str,search_type:str,max_results:int}),
 [NAMES]:schema({spreadsheet_id:str}),
 [VALUES]:schema({spreadsheet_id:str,range:str}),
};
const payloads={
 [GMAIL]:{messages:[
  {subject:'Acme Software Engineer application confirmation',sender:'Hiring Team',snippet:'Application received.',body:'UNRELATED-FULL-BODY',connectionId:'OPAQUE-ID'},
  {subject:'Verification code application confirmation',snippet:'Password secret',sender:'Unknown'},
  {subject:'Personal financial chat',snippet:'UNRELATED-MAIL'},
 ]},
 [SEARCH]:{files:[{id:ID,name:'Job Application Tracker',mimeType:'application/vnd.google-apps.spreadsheet'}]},
 [NAMES]:{spreadsheet_id:ID,sheet_names:['Applications','Interviews']},
 [VALUES]:{spreadsheetId:ID,range:"'Applications'!A1:L100",values:[['Company','Role','Status','Notes'],['Acme','Software Engineer','Applied','PRIVATE-NOTES'],['Acme','Account Manager','Rejected','PRIVATE-NOTES'],['Other','Product Manager','Rejected','EXCLUDED']]},
};
function fixture(over={}){
 const calls=[],approvals=[],controller=new AbortController();
 let account='account-1',active=true,currentApp='',sheetMarkers=0;
 const policy=createAutoApprovalPolicy({getAccount:()=>account});
 const tools=createComposioTools({
  getAccount:()=>account,getAccountLabel:()=>account,isAppsAvailable:()=>active,
  apps:{isDisabled:()=>false},
  requestApproval:async proof=>{
    approvals.push(proof);
    return over.deny?{decision:'declined'}:policy.shouldApprove(proof)?{decision:'approved',automatic:true}:{decision:'declined'};
  },
  request:async(path,opts={})=>{
    calls.push({path,body:opts.body});
    if(path.startsWith('/v1/composio/search')){
      const q=new URL('http://fixture'+path).searchParams.get('q');
      const tool=/Gmail/.test(q)?GMAIL:/search spreadsheets/.test(q)?SEARCH:/get sheet names/.test(q)?NAMES:VALUES;
      currentApp=tool.startsWith('GMAIL')?'gmail':'googlesheets';
      if(over.discovery?.tool===tool)return over.discovery.response;
      return {results:[{primaryToolSlugs:[tool]}],toolSchemas:{[tool]:{inputSchema:schemas[tool]}}};
    }
    if(path.startsWith('/v1/composio/tool-meta')){
      const tool=new URL('http://fixture'+path).searchParams.get('tool');
      return {tool,readOnly:true,version:'v1',schemaStatus:'available',inputSchema:schemas[tool],...over.meta?.[tool]};
    }
    if(path.startsWith('/v1/composio/toolkit-status')){
      const toolkit=new URL('http://fixture'+path).searchParams.get('toolkit');
      assert.equal(toolkit,currentApp);
      assert.equal(new URL('http://fixture'+path).searchParams.get('readProof'),'1');
      const marker=toolkit==='gmail'?G:(++sheetMarkers>1&&over.switchSheetConnection?'c'.repeat(64):S);
      return {toolkit,connectionState:'connected',...(over.noMarker?{}:{readConnectionMarker:marker})};
    }
    if(path==='/v1/composio/execute'){
      const tool=opts.body.tool;
      assert.ok(Object.hasOwn(schemas,tool));
      if(over.cancel===tool){controller.abort();}
      if(over.swapAccount===tool){account='account-2';active=false;}
      return {successful:true,resultType:'completed',readConnectionMarker:over.badReceipt===tool?'e'.repeat(64):opts.body.readConnectionMarker,
        data:over.provider?.(tool,opts.body.arguments)??over.payloads?.[tool]??payloads[tool]};
    }
    throw Error(path);
  },
  record:()=>{},
 });
 const execute=()=>calls.filter(c=>c.path==='/v1/composio/execute');
 const run=(prompt=PROMPT)=>runAppComparison({prompt,signal:controller.signal,chatId:'chat-request-1',isCurrent:()=>active&&!controller.signal.aborted,handle:(call,ctx)=>tools.handle(call,ctx)});
 return {calls,approvals,run,execute,tools,controller};
}
test('exact Test14 comparison uses existing verified read path and direct bounded discovery, no reviews or writes',async()=>{
 // Reproduce why the old generic auto-approval gate rejected the protective
 // negation: the new permit must not loosen this general rule.
 assert.equal(withinUserRequest(GMAIL,{query:'job application confirmation',max_results:5},PROMPT,'read'),false);
 assert.equal(safeComparisonText(PROMPT),true);
 const f=fixture();const result=await f.run();assert.equal(result.status,'ok',JSON.stringify(result));
 assert.deepEqual(f.execute().map(c=>c.body.tool),[GMAIL,SEARCH,NAMES,VALUES]);
 assert.deepEqual(f.execute()[0].body.arguments,{query:GMAIL_QUERY,max_results:5,include_payload:true,user_id:'me',verbose:true});
 assert.deepEqual(f.execute()[1].body.arguments,{query:'Job Application Tracker',search_type:'name',max_results:5});
 assert.deepEqual(f.execute()[3].body.arguments,{spreadsheet_id:ID,range:"'Applications'!A1:L100"});
 assert.equal(f.approvals.length,4);assert.ok(f.approvals.every(a=>a.verifiedConnection&&a.verifiedSchema&&a.verifiedReadConnection&&a.withinUserRequest&&a.verifiedRead));
 assert.match(JSON.stringify(result.evidence),/Software Engineer.*Applied/s);
 assert.doesNotMatch(JSON.stringify(result.evidence),/OPAQUE-ID|UNRELATED|PRIVATE-NOTES|Verification code|Account Manager|Rejected|EXCLUDED/);
});
test('unknown/declined/absent connection never turns into a successful comparison or replay',async()=>{
 for(const [options,status,count]of[
  [{deny:true},'declined',0],
  [{noMarker:true},'connection_unverified',0],
  [{badReceipt:GMAIL},'comparison_receipt_unverified',1],
  [{switchSheetConnection:true},'connection_unverified',2],
  [{meta:{[GMAIL]:{readOnly:false}}},'schema_unverified',0],
  [{discovery:{tool:GMAIL,response:{status:'available',discoveryStatus:'connection_required',connectionState:'disconnected',items:[]}}},'connection_required',0],
  [{cancel:GMAIL},'cancelled',1],
  [{swapAccount:GMAIL},'cancelled',1],
 ]){
  const f=fixture(options);const result=await f.run();
  assert.equal(result.status,status,JSON.stringify({options,result}));assert.deepEqual(result.evidence,[]);
  assert.equal(f.execute().length,count,JSON.stringify(options));
 }
});
test('zero results, duplicate tracker, incorrect returned range and unrelated roles are separate outcomes',async()=>{
 for(const [over,status,count]of[
  [{payloads:{[GMAIL]:{messages:[]}}},'no_results',1],
  [{payloads:{[GMAIL]:{messages:[{subject:'Unrelated private mail',preview:'No receipt'}]}}},'no_verified_messages',1],
  [{payloads:{[GMAIL]:{messages:[{messageId:'no-recognized-subject'}]}}},'unrecognized_messages',1],
  [{payloads:{[SEARCH]:{files:[{id:ID,name:'Job Application Tracker'},{id:'sheetIdOther1234',name:'Job Application Tracker'}]}}},'ambiguous_spreadsheet',2],
  [{payloads:{[VALUES]:{range:'Other!A1:L100',values:[['Company','Role'],['Acme','Software Engineer']]}}},'comparison_evidence_invalid',4],
 ]){
   const f=fixture(over);const result=await f.run();
   assert.equal(result.status,status,JSON.stringify(result));assert.equal(f.execute().length,count);assert.deepEqual(result.evidence,[]);
 }
 const unmatched=fixture({payloads:{[VALUES]:{range:'Applications!A1:L100',values:[['Company','Role','Status'],['Acme','Account Manager','Applied']]}}});
 const unmatchedRes=await unmatched.run();
 assert.equal(unmatchedRes.status,'no_matches',JSON.stringify(unmatchedRes));
 assert.equal(unmatched.execute().length,4);
 assert.deepEqual(unmatchedRes.evidence,[]);
 assert.match(unmatchedRes.message,/0 were unmatched and 1 were ambiguous/);
 assert.doesNotMatch(JSON.stringify(unmatchedRes.evidence),/Account Manager/);
});
test('mixed writes, unsupported negations and forged permit cannot grant scoped comparison authority',async()=>{
 const f=fixture();
 for(const prompt of [PROMPT.replace('do not send','send'),PROMPT+' Then delete the emails.',PROMPT.replace('Read only;','Do not read Gmail;'),'> '+PROMPT]){
   const result=await f.run(prompt);assert.equal(result.status,'scope_mismatch',prompt);assert.deepEqual(result.evidence,[]);
 }
 assert.equal(f.calls.length,0);
 const ctx={chatId:'forged',signal:f.controller.signal,userRequest:PROMPT,isUserRequestCurrent:()=>true,comparisonReadPermit:{}};
 await f.tools.handle({id:'find',name:'composio_search',args:{query:'Gmail fetch emails'}},ctx);
 const out=await f.tools.handle({id:'evil',name:'composio_propose_action',args:{tool:GMAIL,arguments:{query:'job application confirmation',max_results:5}}},ctx);
 assert.equal(out.status,'not_run');assert.equal(out.reason,'scope_mismatch');assert.equal(f.execute().length,0);
});



test('orders dated matches newest first, carries only authoritative source IDs and discloses incomplete date coverage',async()=>{
 const f=fixture({payloads:{
  [GMAIL]:{messages:[
    {messageId:'mail_old_1234',date:'2026-12-01T00:00:00Z',subject:'Acme Software Engineer application confirmation',snippet:'Application received.'},
    {messageId:'mail_new_1234',date:'2026-12-20T00:00:00Z',subject:'Acme Software Engineer application confirmation',snippet:'Application confirmed.'},
    {messageId:'mail_nodate_1234',subject:'Acme Software Engineer application confirmation',snippet:'Application accepted.'},
    {messageId:'mail_unmatched_1',date:'2026-12-23T00:00:00Z',subject:'OtherCo Marketing application confirmation',snippet:'Application received.'},
  ]},
  [NAMES]:{spreadsheetId:ID,sheets:[{properties:{title:'Job Applications'}},{properties:{title:'Interviews'}}]},
  [VALUES]:{spreadsheetId:ID,valueRange:{range:"'Job Applications'!A1:D4",values:[['Company','Role','Status'],['Acme','Software Engineer','Applied']]}}
 }});
 const result=await f.run();assert.equal(result.status,'ok',JSON.stringify(result));
 assert.equal(f.execute()[3].body.arguments.range,"'Job Applications'!A1:L100");
 assert.match(result.evidence[0].text,/mail_new_1234/);assert.match(result.evidence[1].text,/mail_old_1234/);assert.match(result.evidence[2].text,/mail_nodate_1234/);
 assert.equal(result.evidence.length,4);
 assert.doesNotMatch(JSON.stringify(result.evidence),/mail_unmatched_1|OtherCo Marketing/);
 assert.match(result.evidence.at(-1).text,/requested 5 recent messages, provider returned 4, 4 receipt-like candidates and 3 verified matches\. Unmatched candidates: 1/);
 assert.match(result.evidence.at(-1).text,/exact newest order cannot be confirmed/);
});
test('generalizes named email topics and sheet names without job-specific target authority',async()=>{
 const prompt='Compare my three recent vendor receipt emails in Gmail with the Orders spreadsheet and create a downloadable PDF summary.';
 const f=fixture({payloads:{
  [GMAIL]:{messages:[{messageId:'receipt_msg_123',subject:'Vendor receipt',snippet:'Vendor receipt for Northwind order ABC123.'}]},
  [SEARCH]:{files:[{name:'Orders',id:ID}]},
  [NAMES]:{sheet_names:['Orders']},
  [VALUES]:{range:'Orders!A1:C2',values:[['Customer','Order ID','Status'],['Northwind','ABC123','Paid']]}
 }});
 const result=await f.run(prompt);
 assert.equal(result.status,'ok',JSON.stringify(result));
 assert.deepEqual(f.execute()[0].body.arguments,{query:'vendor receipt',max_results:3,include_payload:true,user_id:'me',verbose:true});
 assert.equal(f.execute()[1].body.arguments.query,'Orders');
 assert.match(JSON.stringify(result.evidence),/ABC123.*Paid/s);
});



test('verified comparison evidence feeds the tool-free PDF synthesis and real native PDF renderer',async()=>{
 const f=fixture(),result=await f.run();
 assert.equal(result.status,'ok');
 const {generateEvidenceArtifact,parsePlan,renderBuffer}=require('../chat-artifacts');
 let bytes,sourcePlan,modelCalls=0;
 const generated=await generateEvidenceArtifact({format:'pdf',prompt:PROMPT,evidence:result.evidence,
  stream:async options=>{
   modelCalls++;
   assert.deepEqual(options.history,[]);assert.deepEqual(options.tools,[]);
   const packet=JSON.parse(options.text);
   assert.equal(packet.sourceData.length,2);
   assert.match(packet.sourceData[1].text,/Software Engineer\tApplied/);
   assert.match(packet.sourceData[1].text,/requested 5 recent messages/);
   assert.doesNotMatch(JSON.stringify(packet.sourceData),/PRIVATE-NOTES|Account Manager|UNRELATED/);
   return {text:JSON.stringify({filename:'comparison.pdf',title:'Application comparison',sections:[
      {heading:'Matched role',paragraphs:['Acme Software Engineer: Applied [S1] [S2].']},
      {heading:'Coverage',paragraphs:['One matching confirmation was verified. Some message dates were unavailable; exact recency could not be confirmed [S2].']}
   ]})};
  },store:{create:async(raw,format,opts)=>{
   assert.equal(format,'pdf');sourcePlan=parsePlan(raw,format,{trustedPalette:opts?.trustedPalette===true});
   bytes=await renderBuffer(sourcePlan,format);
   return {id:'local-native-pdf',name:'comparison.pdf',size:bytes.length};
  }}});
 assert.equal(modelCalls,1);
 assert.equal(f.execute().length,4);
 assert.equal(generated.card.id,'local-native-pdf');
 assert.ok(Buffer.isBuffer(bytes));assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
 assert.ok(bytes.length>1000);assert.match(JSON.stringify(sourcePlan),/Retrieved sources/);
 assert.doesNotMatch(JSON.stringify(sourcePlan),/Account Manager|PRIVATE-NOTES|UNRELATED/);
 // Read the actual native PDF page content, not only the input plan.
 const pdf=bytes.toString('latin1'),page=/\/Type \/Page\b[^]*?\/Contents (\d+) 0 R/.exec(pdf);
 assert.ok(page);
 const stream=new RegExp('(?:^|\\n)'+page[1]+' 0 obj\\r?\\n[^]*?\\/Length (\\d+)[^]*?stream\\r?\\n').exec(pdf);
 assert.ok(stream);
 const offset=stream.index+stream[0].length;
 const pageText=require('node:zlib').inflateSync(bytes.subarray(offset,offset+Number(stream[1]))).toString('latin1');
 assert.match(pageText,/ActualText/);assert.ok((pageText.match(/ActualText/g)||[]).length>=5);
});



test('receipt synonym query and both provider body flags resolve ordinary ATS titles without expanding the exact cap',async()=>{
 // Public Composio contract: verbose=false fetches metadata only, whereas
 // verbose=true plus include_payload=true exposes the body. A Gmail bare
 // three-word query needs all three words; this receipt contains only a
 // synonym for confirmation. Role is present in the body, not the preview.
 const f=fixture({provider:(tool,args)=>{
   if(tool!==GMAIL)return undefined;
   const searchable='Thank you for applying to Acme for the Software Engineer position. Your application was received.';
   if(args.query==='job application confirmation')return {messages:[]};
   assert.equal(args.query,GMAIL_QUERY);
   assert.ok(/position/.test(searchable)&&/application/.test(searchable)&&/received/.test(searchable));
   assert.equal(args.max_results,5);
   return {messages:[
    {messageId:'provider_ats_id_1234',subject:'Thank you for applying',sender:'Acme recruiting',
      messageTimestamp:'2026-12-20T10:00:00Z',preview:'Your application was received.',
      ...(args.verbose&&args.include_payload?{messageText:searchable+' UNRELATED OPTIONAL FOOTER.'}:{})},
    {message_id:'provider_alias_1234',subject:'Acme Software Engineer application received',
      message_timestamp:'2026-12-19T10:00:00Z',preview:'Thank you for your application.'},
    {subject:'Application rejected',preview:'Acme Software Engineer application received.'},
    {subject:'Verification code',preview:'Acme Software Engineer application received. Password secret'},
    {subject:'Unrelated personal mail',preview:'Private content'},
   ]};
 }});
 const result=await f.run();
 assert.equal(result.status,'ok',JSON.stringify(result));
 assert.equal(f.execute().length,4);
 assert.match(result.evidence[0].text,/provider_ats_id_1234/);
 assert.match(result.evidence[0].text,/Additional matched message excerpt:.*Software Engineer/);
 assert.match(result.evidence[1].text,/provider_alias_1234/);
 assert.doesNotMatch(JSON.stringify(result.evidence),/Password secret|Private content|rejected|UNRELATED OPTIONAL FOOTER/);
 assert.match(result.evidence.at(-1).text,/provider returned 5, 2 receipt-like candidates and 2 verified matches/);
});

test('projection refuses implicit body access when provider lacks a verified verbose boolean',async()=>{
 const f=fixture({meta:{[GMAIL]:{inputSchema:schema({query:str,max_results:int,user_id:str,include_payload:bool})}}});
 const result=await f.run();
 assert.equal(result.status,'ok',JSON.stringify(result));
 assert.equal(f.execute()[0].body.arguments.include_payload,false);
 assert.equal(Object.hasOwn(f.execute()[0].body.arguments,'verbose'),false);
});


test('scoped Gmail criteria cover ordinary receipt subject styles, typo and interest idiom without accepting non-job or platform mail',async()=>{
 const candidates=[
   {messageId:'synthetic_01',subject:'Your application for Northstar Labs - Founding Engineer',
    messageText:'Thank you for applying to Northstar Labs. We will review your application.',messageTimestamp:'2026-12-21T10:00:00Z'},
   {messageId:'synthetic_02',subject:'Application Recieved - Software Engineer',
    messageText:'Your application to Cedar Systems was recieved. We will review it.',messageTimestamp:'2026-12-20T10:00:00Z'},
   {messageId:'synthetic_03',subject:'Orchid Labs - Thank you for your interest!',
    messageText:'Our team will review your application for Backend Developer.',messageTimestamp:'2026-12-19T10:00:00Z'},
   {messageId:'synthetic_04',subject:'Welcome to Hiring Portal',messageText:'Thanks for applying! Set up your candidate account and profile.'},
   {messageId:'synthetic_05',subject:'Your application for a personal loan',messageText:'Your application was received.'},
 ];
 // Small independent evaluator of the documented Gmail syntax used here:
 // whitespace groups are AND, alternatives in braces OR, subject:"..."
 // only matches the subject. This tests the intended recall logic without
 // claiming to reproduce the provider's search engine or using a mailbox.
 const termMatches=(term,m)=>{
   const subject=term.startsWith('subject:');
   const needle=term.replace(/^subject:/,'').replace(/^"|"$/g,'').toLowerCase();
   const text=(subject?m.subject:m.subject+' '+m.messageText).toLowerCase();
   return text.includes(needle);
 };
 const queryMatches=(query,m)=>{
   const groups=[...query.matchAll(/\{([^}]+)\}/g)].map(x=>x[1].match(/subject:"[^"]+"|"[^"]+"|[^\s]+/g));
   const excludes=[...query.matchAll(/-subject:"([^"]+)"/g)].map(x=>'subject:"'+x[1]+'"');
   return groups.every(g=>g.some(term=>termMatches(term,m)))&&!excludes.some(term=>termMatches(term,m));
 };
 const f=fixture({provider:(tool,args)=>{
   if(tool!==GMAIL)return undefined;
   assert.equal(args.query,GMAIL_QUERY);
   assert.equal(args.max_results,5);
   const matches=candidates.filter(m=>queryMatches(args.query,m));
   assert.deepEqual(matches.map(m=>m.messageId),['synthetic_01','synthetic_02','synthetic_03','synthetic_04']);
   return {messages:matches.slice(0,args.max_results)};
 },payloads:{
   [VALUES]:{range:'Applications!A1:D5',values:[['Company','Role','Status'],
      ['Northstar Labs','Founding Engineer','Applied'],['Cedar Systems','Software Engineer','Applied'],
      ['Orchid Labs','Backend Developer','Applied'],['Hiring Portal','Candidate','Applied']]}
 }});
 const result=await f.run();
 assert.equal(result.status,'ok',JSON.stringify(result));
 assert.equal(f.execute().length,4);
 assert.equal(result.evidence.length,4);
 assert.match(JSON.stringify(result.evidence),/synthetic_01.*synthetic_02.*synthetic_03/s);
 assert.doesNotMatch(JSON.stringify(result.evidence),/synthetic_04|synthetic_05|Hiring Portal|personal loan/);
});

test('job-receipt tracker requires employer plus exact role or application reference for a match and labels unconfirmed rows ambiguous',async()=>{
 for(const [message,rows,expectedStatus,evidencePattern] of [
   [{subject:'Your application for Northstar Labs',preview:'Review details in the portal.'},[['Company','Role','Status'],['Northstar Labs','Founding Engineer','Applied']],'no_verified_messages',null],
   [{subject:'Application confirmation for Northstar Labs',preview:'Your application was received.'},[['Company','Status'],['Northstar Labs','Applied']],'no_matches',/1 were ambiguous/],
   [{subject:'Application confirmation',preview:'Application ID ABC123 was received.'},[['Company','Role','Application ID'],['Northstar Labs','Engineer','ABC123']],'no_matches',/1 were unmatched/],
 ]){
   const f=fixture({payloads:{[GMAIL]:{messages:[message]},[VALUES]:{range:'Applications!A1:D2',values:rows}}});
   const out=await f.run();
   assert.equal(out.status,expectedStatus,JSON.stringify(out));
   if(evidencePattern)assert.match(out.message,evidencePattern);
   assert.deepEqual(out.evidence,[]);
 }
});
test('Bug C exact prompt without my/our/connected routes cleanly, separates tab/limit failures, tightens welcome exclusion and reports zero-match counts without exporting private evidence',async()=>{
 const {routeFiles}=require('../chat-artifacts');
 const exactPrompt='Find the five most recent job application confirmation emails, compare them against the Job Application Tracker spreadsheet, and create a downloadable PDF summary. Read only.';
 const route=routeFiles(exactPrompt);
 assert.deepEqual(route,{formats:['pdf'],source:'apps',app:'GMAIL',apps:['GMAIL','GOOGLESHEETS'],limit:5,synthesize:true});
 for(const negative of [
  'Explain how to compare job application confirmation emails against the Job Application Tracker spreadsheet and create a PDF.',
  'Find the five most recent job application confirmation emails, compare them against the Job Application Tracker spreadsheet, and send a reply.',
  'Find the five most recent job application confirmation emails, compare them against the Job Application Tracker spreadsheet, and create a PDF and DOCX.',
 ]){
  const r=routeFiles(negative);
  assert.ok(!r||r.error||r.source!=='apps',negative+' -> '+JSON.stringify(r));
 }
 const okRun=fixture({payloads:{[GMAIL]:{messages:[
  {messageId:'unmatched_01',subject:'Your application for Zenith Corp - Engineer',preview:'Application received.'},
  {messageId:'welcome_bad_1',subject:'Welcome to LinkedIn — complete your job application profile',preview:'Application received.'},
  {messageId:'welcome_ok_1',subject:'Welcome! Your application for Orbit Labs was received',preview:'Thank you for applying.'},
 ]},[VALUES]:{range:'Applications!A1:D2',values:[['Company','Role','Status'],['Other','Manager','Applied']]}}});
 const res=await okRun.run(exactPrompt);
 assert.equal(res.status,'no_matches',JSON.stringify(res));
 assert.deepEqual(res.evidence,[]);
 assert.match(res.message,/Gmail returned 3 bounded candidates; 2 were unmatched and 0 were ambiguous/);
 assert.doesNotMatch(JSON.stringify(res),/unmatched_01|welcome_ok_1|welcome_bad_1|Zenith Corp|Orbit Labs/);
 // Ambiguous tracker tabs report distinct status with bounded sanitized tab names.
 const tabRun=fixture({payloads:{[NAMES]:{spreadsheet_id:ID,sheet_names:['Applications','Job Applications','Notes']}}});
 const tabRes=await tabRun.run(exactPrompt);
 assert.equal(tabRes.status,'ambiguous_tracker_tab',JSON.stringify(tabRes));
 assert.deepEqual(tabRes.tabs,['Applications','Job Applications']);
 // Provider limit exceeded returns distinct status.
 const overLimit=fixture({payloads:{[GMAIL]:{messages:Array.from({length:6},(_,i)=>({messageId:'msg_'+i,subject:'Acme Software Engineer application confirmation',preview:'Received'}))}}});
 const overRes=await overLimit.run(exactPrompt);
 assert.equal(overRes.status,'provider_limit_exceeded',JSON.stringify(overRes));
 assert.match(overRes.message,/returned 6 messages, exceeding the bounded limit of 5/);
});


test('matched-only comparison withholds unmatched and ambiguous private candidate data, including explicit detail request without independent proof',async()=>{
 const messages=[
   {messageId:'confirmed_match_123',subject:'Acme Software Engineer application confirmation',preview:'Application received.'},
   {messageId:'unmatched_financial_123',subject:'Your application for Horizon Credit - Account received',sender:'PRIVATE-FINANCIAL-SENDER',preview:'Application received. PRIVATE-UNRELATED-DETAIL'},
   {messageId:'ambiguous_private_123',subject:'Acme application confirmation',sender:'PRIVATE-AMBIGUOUS-SENDER',preview:'Application received. PRIVATE-AMBIGUOUS-DETAIL'},
 ];
 for(const prompt of [PROMPT,PROMPT.replace('matched roles and status.','matched roles and status; include unmatched email details only if verified.')]){
   const f=fixture({payloads:{[GMAIL]:{messages}}});
   const result=await f.run(prompt);
   assert.equal(result.status,'ok',JSON.stringify(result));
   assert.equal(f.execute().length,4);
   assert.equal(result.evidence.length,2);
   const text=JSON.stringify(result.evidence);
   assert.match(text,/confirmed_match_123/);
   assert.match(text,/Unmatched candidates: 1; ambiguous candidates: 1\. Unconfirmed message details withheld/);
   assert.doesNotMatch(text,/unmatched_financial_123|ambiguous_private_123|Horizon Credit|PRIVATE-FINANCIAL|PRIVATE-UNRELATED|PRIVATE-AMBIGUOUS/);
 }
});


test('receipt matching rejects finance, admission and profile applications with coincidentally matching employer and occupation',async()=>{
 const subject='Application confirmation';
 const person='Employer: Acme. Occupation: Software Engineer.';
 const cases=[
   {subject:'Credit card application receipt',preview:'Application received. '+person},
   {subject:'Loan application confirmation',preview:'Application received. '+person},
   {subject,preview:'Your credit card application was received. '+person},
   {subject,preview:'Your loan application was received. '+person},
   {subject:'University admission application received',preview:'Application received. '+person},
   {subject:'For your Acme Software Engineer profile registration',preview:'Your application was received.'},
   {subject,preview:'Application received. '+person},
   {subject:'Application received: Acme Software Engineer',preview:'We received your application for a personal line of credit.'},
   {subject:'Application received: Acme Software Engineer',preview:'Account opening application confirmation.'},
   {subject:'Application received: Acme Software Engineer',preview:'Housing rental application submitted.'},
   {subject:'Acme Software Engineer job application confirmation',preview:'We received your application for a personal line of credit.'},
 ];
 for(const [index,message] of cases.entries()){
   const f=fixture({payloads:{[GMAIL]:{messages:[{...message,messageId:'false_receipt_'+index}]}}});
   const result=await f.run();
   assert.ok(['no_matches','no_verified_messages'].includes(result.status),JSON.stringify({message,result}));
   assert.deepEqual(result.evidence,[]);
 }
});

test('employment context accepts legitimate bank, university and ordinary ATS role receipts without hardcoded company exclusions',async()=>{
 const messages=[
   {messageId:'bank_hire_123',subject:'North Bank Software Engineer application confirmation',preview:'Application received.'},
   {messageId:'university_hire_123',subject:'Thank you for applying',preview:'Your application was received.',messageText:'Thank you for applying to West University for the Research Engineer position.'},
   {messageId:'ats_hire_123',subject:'Application Recieved - Java Developer',preview:'Your application to Cedar Systems was recieved.'},
   {messageId:'interest_hire_123',subject:'Orchid Labs - Thank you for your interest!',preview:'We will review your application for Backend Developer.'},
 ];
 const f=fixture({payloads:{[GMAIL]:{messages},[VALUES]:{range:'Applications!A1:D5',values:[['Company','Role','Status'],['North Bank','Software Engineer','Applied'],['West University','Research Engineer','Applied'],['Cedar Systems','Java Developer','Applied'],['Orchid Labs','Backend Developer','Applied']]}}});
 const result=await f.run();assert.equal(result.status,'ok',JSON.stringify(result));assert.equal(result.evidence.length,5);
 for(const message of messages)assert.ok(JSON.stringify(result.evidence).includes(message.messageId));
});


test('explicit alternative receipt purposes do not exclude real employment at banking or housing companies',async()=>{
 const messages=[
   {messageId:'account_specialist_123',subject:'North Bank - Account Opening Specialist job application confirmation',preview:'Your job application was received.'},
   {messageId:'housing_engineer_123',subject:'Home Rental Housing Software Engineer application received',preview:'Thank you for applying to Home Rental Housing for the Software Engineer position.'},
   {messageId:'card_product_hire_123',subject:'Cedar Bank Credit Card Product Manager job application confirmation',preview:'We received your application for the Credit Card Product Manager position.'},
 ];
 const f=fixture({payloads:{[GMAIL]:{messages},[VALUES]:{range:'Applications!A1:D4',values:[['Company','Role','Status'],['North Bank','Account Opening Specialist','Applied'],['Home Rental Housing','Software Engineer','Applied'],['Cedar Bank','Credit Card Product Manager','Applied']]}}});
 const result=await f.run(); assert.equal(result.status,'ok',JSON.stringify(result)); assert.equal(result.evidence.length,4);
 for(const message of messages)assert.ok(JSON.stringify(result.evidence).includes(message.messageId));
});
