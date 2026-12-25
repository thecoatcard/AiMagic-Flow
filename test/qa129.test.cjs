const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const a=require('../chat-artifacts'),{withinUserRequest}=require('../flow-auto-approval');
const prompt='create a detailed java notes in my notion use required skills';
test('screenshot parent search is narrow',()=>{
 for(const query of ['Java','Finance',''])assert.equal(withinUserRequest('NOTION_SEARCH_NOTION_PAGE',{query},prompt,'read'),query==='Java');
});
test('detailed Java notes select learning guidance',()=>{
 const s=require('./support/skill-fixture.cjs').createSkills({getAccount:()=>'a',isSignedIn:()=>true,store:{read:()=>({})}});
 assert.match(s.systemNote(prompt),/misconceptions/);
});
test('natural export intent and code requests',()=>{
 for(const [input,expected] of [['i want that notes in pdf','pdf'],['Make a PPT on Java','pptx'],['Create an Excel sheet','xlsx'],['Write a Java program to read a JSON file',null]]) assert.equal(a.artifactIntent(input),expected);
 assert.deepEqual(a.routeFiles('Make a PDF and DOCX about Java').formats,['pdf','docx']);
});
test('grounding cannot silently fall through',()=>{
 assert.equal(a.routeFiles("Make a PDF of today's India news").source,'web');
 assert.equal(a.routeFiles('Create a PDF using my emails').source,'apps');
 assert.throws(()=>a.evidencePlan('pdf',[]));
});
test('tray, DOCX XML and PDF extraction',async()=>{
 const headers=Array.from({length:8},(_,i)=>'Column'+i);
 const plan={title:'Java हिंदी',sections:[{heading:'Basics',paragraphs:['नमस्ते दुनिया English'],bullets:['Hello'],tables:[{headers,rows:[headers.map((_,i)=>String.fromCharCode(65+i).repeat(2000))]}]}]};
 const dir=fs.mkdtempSync(require('path').join(require('os').tmpdir(),'qa-docs-'));
 console.log(dir);
 for(const ext of ['pdf','docx'])fs.writeFileSync(dir+'/qa.'+ext,await a.renderBuffer(plan,ext));
 const xml=await (await require('jszip').loadAsync(fs.readFileSync(dir+'/qa.docx'))).file('word/numbering.xml').async('string');
 assert.match(xml,/w:val="•"/);
 assert.doesNotMatch(fs.readFileSync('main.js','utf8'),/â€|â€¦/);
});
test('disk restore and durable receipts',()=>{
 const {vault}=require('../flow-vault');
 let owner='alice';
 const config={owner:()=>owner,root:fs.mkdtempSync(require('path').join(require('os').tmpdir(),'vault-')),crypto:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}};
 const first=vault(config);first.put('task','123',{blocked:true}); first.put('file','123',{name:'a.pdf'});
 const next=vault(config);assert.ok(next.get('task','123').blocked);assert.equal(next.get('file','123').name,'a.pdf');
 owner='bob';assert.equal(next.get('file','123'),null);owner='alice';next.remove('file','123');assert.equal(first.get('file','123'),null);
});
test('direct inbox exports are bounded and sends stay manual',()=>{
 const q='Create a PDF using my emails';
 for(const [args,ok] of [[{query:'in:inbox',max_results:10},true],[{max_results:11},false],[{max_results:5,user_id:'other'},false]])
   assert.equal(withinUserRequest('GMAIL_FETCH_EMAILS',args,q,'read'),ok);
 assert.equal(withinUserRequest('GMAIL_SEND_EMAIL',{},q,'write'),false);
 assert.deepEqual(a.appEvidence('GMAIL_FETCH_EMAILS',{messages:[]}),[]);
 assert.deepEqual(a.appEvidence('GMAIL_FETCH_EMAILS',{error:'Offline'}),[]);
 const rows=a.appEvidence('GMAIL_FETCH_EMAILS',{messages:[{subject:'Demo',snippet:'fixture message',id:'not exported'}]});
 const plan=a.evidencePlan('pdf',rows);
 assert.match(JSON.stringify(plan),/fixture message/);
 assert.doesNotMatch(JSON.stringify(plan),/not exported/);
 assert.ok(a.routeFiles('Create a PDF from my Slack messages').error);
 assert.ok(a.routeFiles('Make an EPUB').error);
});
test('recovered checkpoint never dispatches an already appended batch',async()=>{
 const {runToolLoop}=require('../flow-composio-tools');
 const call={name:'composio_propose_action',args:{tool:'NOTION_ADD_MULTIPLE_PAGE_CONTENT',arguments:{block_id:'page',children:[{text:'Java basics'}]}}};
 let calls=0,checkpoint;
 const common={chatId:'qa',handle:async()=>{calls++;return {status:'done'};},
  onCheckpoint:v=>{checkpoint=JSON.parse(JSON.stringify(v));}};
 function turns(){
   let count=0;
   return async function*(){if(count++===0)yield {toolCall:{...call,id:'batch'}};else yield {text:'Completed section'};};
 }
 await runToolLoop({...common,prompt:'Make Java notes in Notion',streamTurn:turns()});
 assert.equal(calls,1);
 await runToolLoop({...common,prompt:'continue',continuation:checkpoint,streamTurn:turns()});
 assert.equal(calls,1);
});
test('expired or deleted records never restore',async()=>{
 let clock=Date.now();
 const owner=()=>'alice',now=()=>clock;
 const root=fs.mkdtempSync(require('path').join(require('os').tmpdir(),'flow-expiry-'));
 const vault=require('../flow-vault').vault({owner,root,now,crypto:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}});
 const store=a.makeStore({owner,vault,now});
 const card=await store.create('{"filename":"a.txt","text":"test"}','txt');
 clock+=86400001;
 assert.equal(await store.read(card.id),null);
 assert.equal(await a.makeStore({owner,vault,now}).read(card.id),null);
});
test('dated RSS articles without snippets retain title, publisher, timestamp and URL',()=>{
 const rows=a.publicEvidence([{title:'India news',publisher:'Sample',publishedAt:'2026-05-04T12:00:00Z',url:'https://example.org/india'}]);
 assert.equal(rows.length,1);
 assert.match(rows[0].text,/Sample.*2026-05-04/);
 assert.match(rows[0].text,/https:\/\/example.org\/india/);
 assert.deepEqual(a.publicEvidence([{title:'Incomplete',url:'https://example.org'}]),[]);
});
test('installed upgrade checks chat storage and preferences for 1.0.28',()=>{
 const script=fs.readFileSync('scripts/verify-windows-installed-upgrade.cjs','utf8');
 assert.match(script,/const storageFixture = \[[^\]]*'1\.0\.28'/);
});

