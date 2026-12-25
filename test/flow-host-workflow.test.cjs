'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createHistoryStore}=require('../flow-history-store');
const {createPrivateWorkflowScope}=require('../flow-private-workflows');
const {createHostWorkflow}=require('../flow-host-workflow');
const {createArtifactWave}=require('../artifact-worker-wave');
const {streamFlowChat,fetchFlowRecoveryStatus,recoverFlowText}=require('../gateway-client');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t,'utf8'),decryptString:b=>b.toString('utf8')};
const delay=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
function fixture(t,{prompt='Explain Java streams',prior=[]}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'host-run-fixture-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let accountId='account-A';
 const session=createOwnerSession({identity:()=>({issuer:'https://fixture.example',accountId,installationId:'device-'+accountId})});
 const lease=session.sync(),historyStore=createHistoryStore({root:path.join(root,'history'),session,crypto});
 const privateWorkflows=createPrivateWorkflowScope({root:path.join(root,'workflow'),session,crypto});
 const chatId=randomUUID(),runId=randomUUID(),userMessageId=randomUUID(),assistantMessageId=randomUUID();
 historyStore.commit(lease,{chatId,opId:randomUUID(),expectedRevision:0,metadata:{title:'Fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[...prior,{id:userMessageId,role:'user',text:prompt,run:{id:runId,assistantMessageId,state:'running',seq:1}}]});
 const events=[],controller=new AbortController(),args={lease,chatId,runId,userMessageId,assistantMessageId,prompt,request:{prompt,history:[{role:'model',text:'FORGED RENDERER CONTEXT'}]},signal:controller.signal,emit:(c,v)=>{if(c==='chat:done'||c==='chat:error'){const projected=historyStore.input(lease,chatId,userMessageId,runId,assistantMessageId);assert.notEqual(projected?.run.state,'running');assert.notEqual(privateWorkflows.workflowStore.load(lease,runId)?.value.state,'running');}events.push([c,v]);}};
 const make=(runRuntime,extra={})=>createHostWorkflow({session,historyStore,privateWorkflows,verifyArtifact:async()=>null,runRuntime,stream:async()=>{throw Error('No network fixture expected');},lookupStatus:async()=>null,recoverText:recoverFlowText,...extra});
 return {session,historyStore,privateWorkflows,lease,args,events,controller,make,switch:next=>{accountId=next;return session.sync();}};
}
test('actual host projection requires exact encrypted input and durable terminal before renderer done; renderer history ignored',async t=>{
 const f=fixture(t);
 let dispatched=0;const run=f.make(async(req,host)=>{dispatched++;assert.equal(req.prompt,f.args.prompt);assert.deepEqual(req.history,[]);host.emit('chat:chunk','answer');host.emit('chat:done','answer');});
 await assert.rejects(run({...f.args,prompt:'forged'}));assert.equal(dispatched,0);
 await run(f.args);assert.equal(dispatched,1);assert.deepEqual(f.events,[['chat:chunk','answer'],['chat:done','answer']]);
 const saved=f.privateWorkflows.workflowStore.load(f.lease,f.args.runId).value;
 assert.equal(saved.state,'completed');assert.equal(saved.steps['host-request'].receipt.kind,'verification');
 assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).text,'answer');
 await assert.rejects(run(f.args));assert.equal(dispatched,1);
});
test('actual host scope selects current verified history, ignores renderer context and late stale account cannot publish',async t=>{
 const f=fixture(t,{prior:[{id:randomUUID(),role:'user',text:'Java streams useful detail'},{id:randomUUID(),role:'model',text:'Java streams specific example'}]});
 const entered=delay(),release=delay();
 const run=f.make(async(req,host)=>{assert.ok(req.history.some(r=>r.text.includes('specific example')));assert.ok(!JSON.stringify(req.history).includes('FORGED'));entered.resolve();await release.promise;assert.equal(host.guard(),false);host.emit('chat:done','stale');});
 const task=run(f.args);await entered.promise;f.switch('account-B');release.resolve();await assert.rejects(task);assert.equal(f.events.length,0);
});
test('actual host refuses deleted conversation after async runtime and suppresses late outputs',async t=>{
 const f=fixture(t),entered=delay(),release=delay();
 const run=f.make(async(_req,host)=>{entered.resolve();await release.promise;assert.equal(host.guard(),false);host.emit('chat:done','late');});
 const task=run(f.args);await entered.promise;
 f.historyStore.commit(f.lease,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:1,delete:true});
 release.resolve();await assert.rejects(task);assert.deepEqual(f.events,[]);assert.equal(f.historyStore.read(f.lease,f.args.chatId),null);
});
test('actual host verifies file receipts before any file card or terminal, refuses nonexistent artifact',async t=>{
 const f=fixture(t);const artifactId=randomUUID();
 await f.make(async(_req,host)=>{host.emit('chat:file',{id:artifactId});host.emit('chat:done','Published!');})(f.args);
 assert.equal(f.events.some(([c])=>c==='chat:file'),false);
 assert.equal(f.events.at(-1)[0],'chat:error');
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'unknown');
});
test('actual host selected pure no-tools stream uses durable gateway proof and never retries a missing frame',async t=>{
 for(const gap of [false,true]){
  const f=fixture(t);
  const requestId=randomUUID(),txt='Verified text',endpoint='https://fixture.invalid',calls=[];
  const frame=(id,kind,obj)=>'id: '+id+'\nevent: '+kind+'\ndata: '+JSON.stringify({event_id:id,request_id:requestId,...obj})+'\n\n';
  const proof={version:1,kind:'text',digest:createHash('sha256').update(JSON.stringify([requestId,2,txt])+'\n').digest('hex'),event_count:2,byte_count:Buffer.byteLength(txt)};
  const status={version:1,request_id:requestId,state:'SUCCEEDED',operation:'flow_chat',output_proof:proof,usage:null};
  const fetchImpl=async(_url,opts)=>{calls.push(opts.method);if(opts.method==='GET')return calls.length===1?Response.json({code:'RECOVERY_UNAVAILABLE'},{status:404}):Response.json(status);return new Response(frame(1,'started',{model_used:'text_fast'})+(gap?'':frame(2,'delta',{text:txt}))+frame(3,'completed',{state:'SUCCEEDED',output_proof:proof}),{headers:{'content-type':'text/event-stream','x-flow-recovery':'1','x-request-id':requestId}});};
  const run=f.make(async(req,host)=>{host.enableRecovery();const result=await host.stream({gatewayUrl:endpoint,accessToken:'synthetic',text:req.prompt,signal:host.signal,tools:[],fetchImpl});host.emit('chat:done',result.text);},{stream:streamFlowChat,lookupStatus:params=>fetchFlowRecoveryStatus({...params,gatewayUrl:endpoint,accessToken:'synthetic',fetchImpl})});
  await run(f.args);assert.equal(calls.filter(x=>x==='POST').length,1);assert.equal(f.events.at(-1)[0],gap?'chat:error':'chat:done');
  if(!gap)assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).text,txt);
 }
});
test('real artifact worker wave executes independent synthesis in overlap inside protected host and publishes only after all verified',async t=>{
 const f=fixture(t),barrier=delay();let running=0,max=0,queued=0,save=0;
 const run=f.make(async(_req,host)=>{
  const queue=[{name:'outline-1'},{name:'outline-2'}];
  const wave=createArtifactWave({queue,limit:2,persist:async()=>{save++;return true;},scopeCurrent:host.guard,signal:host.signal,
   execute:async part=>{queued++;running++;max=Math.max(max,running);if(queued===2)barrier.resolve();await barrier.promise;running--;return {card:{name:part.name}};},
   describeError:()=>null,unknownPause:()=>({reason:'unknown'}),checkPause:async()=> 'safe',storageError:()=>Error('storage'),cancelError:()=>Error('cancel'),recoveryError:()=>Error('recovery')});
  const first=await wave.get(queue[0]);wave.consume(queue.shift());const second=await wave.get(queue[0]);wave.consume(queue.shift());
  host.emit('chat:done',first.card.name+' '+second.card.name);
 });
 await run(f.args);assert.equal(max,2);assert.ok(save>=3);assert.deepEqual(f.events.at(-1),['chat:done','outline-1 outline-2']);
});
test('same original durable run resumes after lost terminal projection, no new runtime or ID, exact account even after new epoch',async t=>{
 const f=fixture(t);let invokes=0,fail=true;
 const proxy={...f.historyStore,projectTerminal:(lease,value)=>{if(fail)throw Error('simulated process failure before projection');return f.historyStore.projectTerminal(lease,value);}};
 const run=f.make(async(_req,host)=>{invokes++;host.emit('chat:done','Recovered already saved output');},{historyStore:proxy});
 await assert.rejects(run(f.args));assert.equal(invokes,1);
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'running');
 const b=f.switch('account-B');assert.equal((await run.resume({...f.args,lease:b})).state,'unavailable');
 const a=f.switch('account-A');fail=false;
 assert.equal((await run.resume({...f.args,lease:a,assistantMessageId:randomUUID()})).state,'unavailable');
 const result=await run.resume({...f.args,lease:a});assert.equal(result.state,'completed');assert.equal(invokes,1);
 const rows=f.historyStore.read(a,f.args.chatId).messages;assert.equal(rows.length,2);assert.equal(rows[0].run.id,f.args.runId);assert.equal(rows[1].id,f.args.assistantMessageId);assert.equal(rows[1].text,'Recovered already saved output');
});
test('read-only resume restores exact missing UI output from complete local bound frames, never POSTs again',async t=>{
 const f=fixture(t);const requestId=randomUUID(),text='Completed on server',endpoint='https://fixture.invalid',calls=[];
 const sse=(id,kind,data)=>'id: '+id+'\nevent: '+kind+'\ndata: '+JSON.stringify({event_id:id,request_id:requestId,...data})+'\n\n';
 const proof={version:1,kind:'text',digest:createHash('sha256').update(JSON.stringify([requestId,2,text])+'\n').digest('hex'),event_count:2,byte_count:Buffer.byteLength(text)};
 const status={version:1,request_id:requestId,state:'SUCCEEDED',operation:'flow_chat',output_proof:proof,usage:null};
 let terminalFail=true;
 const proxy={...f.historyStore,projectTerminal:(lease,value)=>{if(terminalFail)throw Error('simulated crash');return f.historyStore.projectTerminal(lease,value);}};
 const fetchImpl=async(_url,opts)=>{calls.push(opts.method);if(opts.method==='GET')return calls.length===1?Response.json({code:'RECOVERY_UNAVAILABLE'},{status:404}):Response.json(status);return new Response(sse(1,'started',{model_used:'text_fast'})+sse(2,'delta',{text})+sse(3,'completed',{state:'SUCCEEDED',output_proof:proof}),{headers:{'content-type':'text/event-stream','x-flow-recovery':'1','x-request-id':requestId}});};
 const run=f.make(async(req,host)=>{host.enableRecovery();await host.stream({gatewayUrl:endpoint,accessToken:'synthetic',text:req.prompt,signal:host.signal,tools:[],fetchImpl});/* Actual result not emitted before process failure. */},{historyStore:proxy,stream:streamFlowChat,lookupStatus:params=>fetchFlowRecoveryStatus({...params,gatewayUrl:endpoint,accessToken:'synthetic',fetchImpl})});
 await assert.rejects(run(f.args));assert.equal(f.privateWorkflows.workflowStore.load(f.lease,f.args.runId).value.state,'unknown');
 terminalFail=false;assert.equal((await run.resume(f.args)).state,'completed');assert.equal(calls.filter(c=>c==='POST').length,1);
 assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).id,f.args.assistantMessageId);assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).text,text);
});
test('original run recovers missing local native verification only, preserving validated synthesis and terminal sibling',async t=>{
 const f=fixture(t),artifactId=randomUUID(),proof={id:artifactId,sha256:'a'.repeat(64),planDigest:'b'.repeat(64),manifestDigest:'c'.repeat(64)};
 const original=f.privateWorkflows.workflowStore;let crash=true,runtimeCalls=0,localReads=0;
 const wrapped={...f.privateWorkflows,workflowStore:{load:original.load,compareAndSet:(lease,id,revision,value)=>{
  if(crash&&value.lastEvent?.stepId==='verify-artifacts'&&value.lastEvent.state==='validated'){crash=false;throw Error('simulated crash before durable native verification receipt');}
  return original.compareAndSet(lease,id,revision,value);
 }}};
 const verifyArtifact=async(_lease,id,expected)=>{assert.equal(id,artifactId);localReads++;if(expected)assert.deepEqual(expected,proof);return {card:{id},proof};};
 const run=f.make(async(_req,host)=>{runtimeCalls++;host.emit('chat:file',{id:artifactId});host.emit('chat:done','Generated file');},{privateWorkflows:wrapped,verifyArtifact,verifyArtifactCurrent:(_lease,id,expected)=>id===artifactId&&JSON.stringify(expected)===JSON.stringify(proof)});
 await assert.rejects(run(f.args));const before=original.load(f.lease,f.args.runId).value;assert.equal(before.steps['host-request'].state,'validated');assert.equal(before.steps['verify-terminal'].state,'validated');assert.equal(before.steps['verify-artifacts'].state,'dispatching');
 const readBefore=localReads;assert.equal((await run.resume(f.args)).state,'completed');
 const after=original.load(f.lease,f.args.runId).value;assert.equal(after.steps['verify-terminal'].attempt.id,before.steps['verify-terminal'].attempt.id);assert.equal(after.steps['host-request'].attempt.id,before.steps['host-request'].attempt.id);assert.equal(runtimeCalls,1);assert.ok(localReads>readBefore);assert.equal(after.steps['verify-artifacts'].state,'validated');
 assert.deepEqual(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).fileIds,[artifactId]);
});
test('restart cannot recover a previous contextual response after context proof is gone, even when saved terminal journal exists',async t=>{
 const f=fixture(t,{prompt:'continue',prior:[{id:randomUUID(),role:'model',text:'Prior contextual record'}]});
 const proxy={...f.historyStore,projectTerminal:()=>{throw Error('simulated crash');}};
 const run=f.make(async(_req,host)=>host.emit('chat:done','Context-derived result'),{historyStore:proxy});
 await assert.rejects(run(f.args));assert.ok(f.privateWorkflows.workflowStore.load(f.lease,f.args.runId).value.contextRef);
 assert.equal((await run.resume(f.args)).state,'unavailable');
});
test('same-owner first native receipt invalidated during final second receipt verification cannot project success or emit cards',async t=>{
 const f=fixture(t),ids=[randomUUID(),randomUUID()],proofs=new Map(ids.map((id,i)=>[id,{id,sha256:String(i).repeat(64),planDigest:'b'.repeat(64),manifestDigest:'c'.repeat(64)}]));
 let firstCurrent=true,raceObserved=false;
 const run=f.make(async(_req,host)=>{for(const id of ids)host.emit('chat:file',{id});host.emit('chat:done','Both files created');},{
  verifyArtifact:async(_lease,id,expected)=>{const proof=proofs.get(id);if(expected)assert.deepEqual(expected,proof);
   if(id===ids[1]&&f.privateWorkflows.workflowStore.load(f.lease,f.args.runId)?.value.state==='completed'){firstCurrent=false;raceObserved=true;}return {card:{id},proof};},
  verifyArtifactCurrent:(_lease,id,proof)=>JSON.stringify(proof)===JSON.stringify(proofs.get(id))&&(id!==ids[0]||firstCurrent),
 });
 await run(f.args);assert.equal(raceObserved,true);assert.equal(f.events.at(-1)[0],'chat:error');assert.ok(!f.events.some(([channel])=>channel==='chat:file'));assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).fileIds,undefined);
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'unknown');
});
test('interrupted host output preserves actual received partial bytes durably and never claims completed',async t=>{
 const f=fixture(t);const run=f.make(async(_req,host)=>{host.emit('chat:chunk','First partial');host.emit('chat:chunk',' segment');host.emit('chat:error',{message:'Provider disconnected',retrySafe:false});});
 await run(f.args);
 const terminal=f.historyStore.read(f.lease,f.args.chatId).messages.at(-1);
 assert.match(terminal.text,/First partial segment/);assert.match(terminal.text,/partial/i);
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'unknown');
 assert.equal(f.privateWorkflows.bind(f.lease).get('workflow-output',f.args.runId+'-partial')?.text,'First partial segment');
});
test('empty done is not a completed receipt, artifact/source-only completion has authoritative fallback',async t=>{
 const f=fixture(t);await f.make(async(_req,host)=>host.emit('chat:done',''))(f.args);
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'unknown');
 const source=fixture(t);await source.make(async(_req,host)=>{host.emit('chat:sources',[{title:'Source',url:'https://fixture.invalid/article'}]);host.emit('chat:done','');})(source.args);
 assert.equal(source.historyStore.read(source.lease,source.args.chatId).messages.at(-1).text,'Retrieved sources.');
 const file=fixture(t),id=randomUUID(),proof={id,sha256:'a'.repeat(64),planDigest:'b'.repeat(64),manifestDigest:'c'.repeat(64)};
 await file.make(async(_req,host)=>{host.emit('chat:file',{id});host.emit('chat:done','');},{verifyArtifact:async()=>({card:{id},proof}),verifyArtifactCurrent:(_lease,actual,p)=>actual===id&&JSON.stringify(p)===JSON.stringify(proof)})(file.args);
 assert.equal(file.historyStore.read(file.lease,file.args.chatId).messages.at(-1).text,'Downloadable file is ready.');
});
test('Stop retains bounded original received prefix without committing a completed answer or revealing late chunks',async t=>{
 const f=fixture(t),entered=delay(),release=delay();
 const content='é'.repeat(6500);
 const run=f.make(async(_req,host)=>{host.emit('chat:chunk',content);entered.resolve();await release.promise;host.emit('chat:chunk','LATE');host.emit('chat:done','NOT CONFIRMED');});
 const task=run(f.args);await entered.promise;f.controller.abort();release.resolve();await task;
 const row=f.historyStore.read(f.lease,f.args.chatId).messages.at(-1),part=f.privateWorkflows.bind(f.lease).get('workflow-output',f.args.runId+'-partial');
 assert.equal(part.text,'é'.repeat(6144));assert.equal(part.truncated,true);assert.equal(Buffer.byteLength(part.text),12288);assert.match(row.text,/saved prefix only/);assert.ok(!row.text.includes('LATE'));assert.ok(!row.text.includes('NOT CONFIRMED'));
 assert.notEqual(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'completed');
});
test('reopen restores exact original partial under new verified same-account epoch, refuses foreign owner, deleted history or corrupt prefix',async t=>{
 const f=fixture(t);const proxy={...f.historyStore,projectTerminal:()=>{throw Error('simulated crash before projection');}};
 const run=f.make(async(_req,host)=>{host.emit('chat:chunk','Saved after actual receipt');host.emit('chat:error',{message:'interrupted'});},{historyStore:proxy});
 await assert.rejects(run(f.args));assert.deepEqual(run.readPartial(f.args),{text:'Saved after actual receipt',truncated:false});
 const b=f.switch('account-B');assert.equal(run.readPartial({...f.args,lease:b}),null);
 const a=f.switch('account-A');assert.deepEqual(run.readPartial({...f.args,lease:a}),{text:'Saved after actual receipt',truncated:false});
 const vault=f.privateWorkflows.bind(a),key=f.args.runId+'-partial',record=vault.get('workflow-output',key);vault.put('workflow-output',key,{...record,text:'Corrupt replacement'});
 assert.equal(run.readPartial({...f.args,lease:a}),null);vault.put('workflow-output',key,record);
 f.historyStore.commit(a,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:1,delete:true});
 assert.equal(run.readPartial({...f.args,lease:a}),null);
});
test('context-derived partial is available only while the original source revisions remain current',async t=>{
 const priorId=randomUUID(),priorRunId=randomUUID(),f=fixture(t,{prompt:'continue',prior:[{id:priorId,role:'user',text:'prior source',run:{id:priorRunId,state:'running',seq:1}}]});
 const proxy={...f.historyStore,projectTerminal:()=>{throw Error('simulated crash');}};
 const run=f.make(async(_req,host)=>{host.emit('chat:chunk','Context-derived prefix');host.emit('chat:error',{message:'interrupted'});},{historyStore:proxy});
 await assert.rejects(run(f.args));assert.deepEqual(run.readPartial(f.args),{text:'Context-derived prefix',truncated:false});
 f.historyStore.commit(f.lease,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:1,messages:[{id:priorId,role:'user',text:'prior source',run:{id:priorRunId,state:'completed',seq:2}}]});
 assert.equal(run.readPartial(f.args),null);
});
test('actual main history page exposes protected running partial read-only and exact terminal text, never commits renderer partial',async t=>{
 const f=fixture(t);const proxy={...f.historyStore,projectTerminal:()=>{throw Error('simulated crash');}};
 const run=f.make(async(_req,host)=>{host.emit('chat:chunk','Main-only saved prefix');host.emit('chat:error',{message:'interrupted'});},{historyStore:proxy});
 await assert.rejects(run(f.args));
 const vm=require('node:vm'),main=fs.readFileSync(require.resolve('../main.js'),'utf8'),handlers={},trusted={};
 const source=main.slice(main.indexOf('  const historyCall='),main.indexOf('  const privateArtifactCall='));
 vm.runInNewContext(source,{ipcMain:{handle:(name,fn)=>handlers[name]=fn},fromMainWindow:e=>e===trusted,engineOwnerSession:f.session,historyStore:f.historyStore,protectedHostWorkflow:run,activeRuns:new Map(),sessionGuard:{current:()=>1},abortRun:()=>{}});
 const page=handlers['history:chat-page'](trusted,f.args.chatId,{offset:0,limit:10},f.lease.epoch);
 assert.equal(page.ok,true);assert.equal(page.value.messages[0].run.partialPreview,'Main-only saved prefix');
 assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages[0].run.partialPreview,undefined);
 assert.equal(handlers['history:chat-page'](trusted,f.args.chatId,{},f.lease.epoch+1).ok,false);
 const forbidden=handlers['history:chat-commit'](trusted,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:1,messages:[{...page.value.messages[0],run:{...page.value.messages[0].run,partialPreview:'forged'}}]},f.lease.epoch);
 assert.equal(forbidden.ok,false);
 f.historyStore.projectTerminal(f.lease,{chatId:f.args.chatId,runId:f.args.runId,userMessageId:f.args.userMessageId,assistantMessageId:f.args.assistantMessageId,seq:99,terminalState:'unknown',text:'Main-only saved prefix\n\nPartial response, not confirmed complete.'});
 const final=handlers['history:chat-page'](trusted,f.args.chatId,{offset:0,limit:1,terminal:{userMessageId:f.args.userMessageId,runId:f.args.runId,assistantMessageId:f.args.assistantMessageId}},f.lease.epoch);
 assert.equal(final.value.terminal.state,'unknown');assert.equal(final.value.terminal.text,'Main-only saved prefix\n\nPartial response, not confirmed complete.');
});
test('typed host persists actual tool activity and metrics in main-owned terminal record',async t=>{
 const f=fixture(t);const run=f.make(async(_req,host)=>{
  host.emit('chat:tool-activity',{id:'tool-1',label:'Read scoped records',phase:'start'});
  host.emit('chat:tool-activity',{id:'tool-1',label:'Read scoped records',phase:'finish',status:'done',durationMs:120,rawPrivate:'not persisted'});
  host.emit('chat:tool-activity',{id:'skill-1',label:'Skill selected: PDF',kind:'skill',phase:'finish',status:'done'});
  host.emit('chat:metrics',{outputTokens:50,elapsedMs:1000,tokensPerSecond:50,secret:'not persisted'});
  host.emit('chat:done','Result');
 });
 await run(f.args);const activity=f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).activity;
 assert.equal(activity?.outcome,'done');assert.deepEqual(activity.steps.map(({label,status})=>[label,status]),[['Read scoped records','done'],['Skill selected: PDF','done']]);assert.ok(!JSON.stringify(activity).includes('rawPrivate'));assert.deepEqual(activity.metrics,{outputTokens:50,elapsedMs:1000,tokensPerSecond:50});
});
test('actual main protected history page repairs only known malformed auto artifact title, no user manual title change',async t=>{
 const f=fixture(t,{prompt:'Create a downloadable 8-10 page PDF titled "Software Testing Study Guide". Write substantive notes.'});
 const vm=require('node:vm'),main=fs.readFileSync(require.resolve('../main.js'),'utf8'),handlers={},trusted={};
 const title='Downloadable 8-10 page PDF titled [quoted';
 const metadata={title,titleState:'fallback',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'};
 f.historyStore.commit(f.lease,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:1,metadata});
 const source=main.slice(main.indexOf('  const historyCall='),main.indexOf('  const privateArtifactCall='));
 vm.runInNewContext(source,{ipcMain:{handle:(name,fn)=>handlers[name]=fn},fromMainWindow:e=>e===trusted,engineOwnerSession:f.session,historyStore:f.historyStore,protectedHostWorkflow:f.make(async()=>{}),chatTitles:require('../chat-title'),activeRuns:new Map(),sessionGuard:{current:()=>1},abortRun:()=>{},require});
 const before=f.historyStore.read(f.lease,f.args.chatId);assert.equal(before.title,title);
 const page=handlers['history:chat-page'](trusted,f.args.chatId,{offset:0,limit:10,revision:before.revision},f.lease.epoch);
 assert.equal(page.ok,true);assert.equal(page.value.title,'Software Testing Study Guide');assert.equal(f.historyStore.read(f.lease,f.args.chatId).title,'Software Testing Study Guide');
 const current=f.historyStore.read(f.lease,f.args.chatId);
 f.historyStore.commit(f.lease,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:current.revision,metadata:{...metadata,title:'My renamed title',titleState:'generated'}});
 const preserved=handlers['history:chat-page'](trusted,f.args.chatId,{offset:0,limit:10},f.lease.epoch);assert.equal(preserved.value.title,'My renamed title');
 f.historyStore.commit(f.lease,{chatId:f.args.chatId,opId:randomUUID(),expectedRevision:preserved.value.revision,metadata:{...metadata,title,titleState:'generated'}});
 assert.equal(handlers['history:chat-page'](trusted,f.args.chatId,{offset:0,limit:10},f.lease.epoch).value.title,title);
});
test('interrupted typed tool activity keeps observed successes and marks unfinished receipts unknown, no unconfirmed metrics',async t=>{
 const f=fixture(t);await f.make(async(_req,host)=>{
  host.emit('chat:tool-activity',{id:'1',label:'Read verified result',phase:'finish',status:'done',durationMs:10});
  host.emit('chat:tool-activity',{id:'2',label:'Pending tool',phase:'start'});
  host.emit('chat:metrics',{outputTokens:10,elapsedMs:1000,tokensPerSecond:10});
  host.emit('chat:error',{message:'Interrupted'});
 })(f.args);
 const activity=f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).activity;
 assert.equal(activity.outcome,'failed');assert.deepEqual(activity.steps.map(x=>x.status),['done','unknown']);assert.equal(activity.metrics,null);
});
test('renderer accepts native authoritative activity only for exact current committed transcript and monotonic revision',()=>{
 const vm=require('node:vm'),renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8'),source=renderer.slice(renderer.indexOf('function applyVoiceActivityReceipt('),renderer.indexOf('function finishVoiceActivity('));
 const turn='1:2',row={id:'voice-row',role:'model',text:'Actual output',voiceCommit:'voice-chat:output:entry',voiceTurn:'voice-chat:'+turn};
 const conversation={id:'chat',revision:3,messages:[{...row}]},writer={revision:3,known:new Map(),tail:Promise.resolve()};
 const activity={v:2,outcome:'done',steps:[{label:'Read scoped result',status:'done',ms:10}],metrics:null,elapsedMs:20};
 const env={voiceBinding:{chatId:'voice-chat',owner:'owner-A',conversationId:'chat'},liveVoiceChatId:'voice-chat',historyOwner:'owner-A',acctSession:{owner:'owner-A'},voiceHistoryOwner:s=>s.owner,activeConversationId:'chat',conversations:[conversation],historyScope:()=> 'owner-A',AimagicActivity:require('../chat-activity'),historyWriter:()=>writer,chatHistory:[]};
 vm.runInNewContext(source,env);
 const event={chatId:'voice-chat',turnId:turn,history:{id:'chat',revision:4,row:{...row,activity}}};
 for(const wrong of [{...event,chatId:'other'},{...event,turnId:'1:3'},{...event,history:{...event.history,revision:2}},{...event,history:{...event.history,row:{...event.history.row,id:'foreign'}}},{...event,history:{...event.history,row:{...event.history.row,text:'Substituted'}}}])env.applyVoiceActivityReceipt(wrong);
 assert.equal(writer.revision,3);assert.equal(conversation.messages[0].activity,undefined);
 env.historyOwner='owner-B';env.applyVoiceActivityReceipt(event);assert.equal(writer.revision,3);
 env.historyOwner='owner-A';env.applyVoiceActivityReceipt(event);assert.equal(writer.revision,4);assert.equal(conversation.revision,4);assert.equal(conversation.messages[0].activity,activity);assert.ok(writer.known.has(row.id));
});
test('failed metadata queue recovers only after trusted terminal revision, then explicit delete CAS succeeds without replaying prior mutation',async t=>{
 const f=fixture(t),vm=require('node:vm'),renderer=fs.readFileSync(require.resolve('../renderer.js'),'utf8');
 const source=renderer.slice(renderer.indexOf('function historyWriter('),renderer.indexOf('function writePrivateVoiceHistory('))+renderer.slice(renderer.indexOf('async function refreshMainProjection('),renderer.indexOf('function stopProgressTimer('));
 const before=f.historyStore.read(f.lease,f.args.chatId);
 const conversation={id:f.args.chatId,title:'Uncommitted rename',titleState:'fallback',createdAt:before.createdAt,updatedAt:before.updatedAt,revision:before.revision,messages:before.messages};
 const historyWriters=new Map(),calls=[],errors=[];let fail=true;
 const env={historyWriters,historyNextOffset:null,historyRevision:null,historyOwner:'owner-A',acctSession:{privateStorageRevision:f.lease.epoch},historyScope:()=> 'owner-A',historyCurrent:(owner,revision)=>owner==='owner-A'&&revision===f.lease.epoch,privateHistoryReadable:true,conversations:[conversation],newHistoryId:randomUUID,TextEncoder,structuredClone,AimagicActivity:require('../chat-activity'),reportHistoryError:message=>errors.push(message),
  window:{api:{historyCommit:async(revision,op)=>{calls.push(op);if(fail){fail=false;return {ok:false};}const result=f.historyStore.commit(f.lease,op);return {ok:true,value:result};},historyPage:async()=>{const page=f.historyStore.read(f.lease,f.args.chatId);return {ok:true,value:{...page,terminal:{id:f.args.assistantMessageId,userMessageId:f.args.userMessageId,runId:f.args.runId,state:'completed',text:'Actual terminal'}}};}}}};
 vm.runInNewContext(source,env);
 await assert.rejects(env.writeHistoryFor(conversation));
 assert.equal(calls.length,1);assert.equal(f.historyStore.read(f.lease,f.args.chatId).title,'Fixture');
 f.historyStore.projectTerminal(f.lease,{chatId:f.args.chatId,runId:f.args.runId,userMessageId:f.args.userMessageId,assistantMessageId:f.args.assistantMessageId,seq:5,terminalState:'completed',text:'Actual terminal'});
 const messages=f.historyStore.read(f.lease,f.args.chatId).messages;
 const run={id:f.args.chatId,owner:'owner-A',entry:messages[0],assistantMessageId:f.args.assistantMessageId,history:messages};
 assert.equal(await env.refreshMainProjection(run),true);
 await env.writeHistoryFor(conversation,[]);
 assert.equal(calls.length,2);assert.equal(calls[1].delete,true);assert.equal(calls[1].expectedRevision,2);assert.equal(f.historyStore.read(f.lease,f.args.chatId),null);assert.ok(errors.length);
});

test('protected host persists only a live owner-verified schedule preview before terminal delivery; forged or expired preview never emitted',async t=>{
 for(const mode of ['valid','forged','expired']){
  const f=fixture(t),preview={id:'preview-fixture-id',digest:'fixture-digest',policyVersion:1,expiresAt:Date.now()+60000,title:'Fixture reminder',instruction:'Remind me',timezone:'Asia/Kolkata',schedule:{type:'once'},scope:{type:'reminder'},nextRunAt:'2026-12-26T10:00:00Z',warnings:[]};
  let allowed=mode!=='forged';
  const run=f.make(async(_req,host)=>{host.emit('chat:task-preview',preview);if(mode==='expired')allowed=false;host.emit('chat:done','Review schedule.');},{verifySchedulePreview:(lease,v)=>allowed&&f.session.isCurrent(lease)&&JSON.stringify(v)===JSON.stringify(preview)});
  await run(f.args);
  const terminal=f.historyStore.terminal(f.lease,f.args);
  const events=f.events.filter(([c])=>c==='chat:task-preview');
  assert.equal(events.length,mode==='valid'?1:0);
  assert.deepEqual(terminal?.schedulePreview,mode==='valid'?preview:undefined);
  assert.equal(terminal?.state,mode==='valid'?'completed':'unknown');
 }
});
test('prebound cancelled workflow records durable stopped with no local/model dispatch',async t=>{
 const f=fixture(t);let dispatch=0;f.controller.abort();
 await f.make(async()=>{dispatch++;})(f.args);
 assert.equal(dispatch,0);
 assert.equal(f.historyStore.terminal(f.lease,f.args)?.state,'stopped');
 assert.deepEqual(f.events,[['chat:done',null]]);
});
test('verified original artifact pause never terminalizes history or emits chat done and original remains addressable',async t=>{
 const f=fixture(t,{prompt:'Create a detailed 8-page PDF'}),{createPreparedChat}=require('../flow-prepared-chat'),{createArtifactResumeHost}=require('../flow-artifact-resume-host');const preparedChat=createPreparedChat({session:f.session,historyStore:f.historyStore,privateWorkflows:f.privateWorkflows});const token=preparedChat.prepare(f.lease,{conversationId:f.args.chatId,historyRunId:f.args.runId,historyUserMessageId:f.args.userMessageId,historyAssistantMessageId:f.args.assistantMessageId,prompt:f.args.prompt});const prepared=preparedChat.consume(f.lease,token);const artifactResumeHost=createArtifactResumeHost({session:f.session,historyStore:f.historyStore,privateWorkflows:f.privateWorkflows,verifyPause:async()=>true});
 const run=f.make(async(_req,host)=>{assert.ok(host.artifactOriginal);const descriptor={...host.artifactOriginal,v:1,kind:'protected_artifact_resume',format:'pdf',checkpointKey:'a'.repeat(64),checkpointRevision:1,checkpointDigest:'b'.repeat(64),generation:1,expiresAt:Date.now()+60000,resumesUsed:0,state:'paused_safe'};assert.equal(await host.pauseArtifact(descriptor),true);},{artifactResumeHost,requirePrepared:true});await run({...f.args,request:prepared.request,preparedDigest:prepared.bindingDigest});const events=f.events;assert.equal(events.at(-1)[0],'chat:artifact-paused');const card=events.at(-1)[1];assert.equal(card.runId,f.args.runId);assert.ok(!events.some(e=>e[0]==='chat:done'||e[0]==='chat:error'));assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.length,1);assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'running');assert.equal(await artifactResumeHost.claim(f.lease,card)!==null,true);assert.equal(await artifactResumeHost.claim(f.lease,card),null);
});
