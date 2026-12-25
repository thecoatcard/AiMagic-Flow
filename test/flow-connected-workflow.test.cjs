'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateConnectedPlan}=require('../flow-connected-workflow');
const ref=n=>Buffer.alloc(32,n).toString('base64url');
const grants=[{grantRef:ref(1),selectorRef:ref(2)},{grantRef:ref(3),selectorRef:ref(4)}];
const plan={v:1,steps:[{id:'a',kind:'connected_read',dependsOn:[],...grants[0]},{id:'b',kind:'connected_read',dependsOn:[],...grants[1]},{id:'join',kind:'model_join',dependsOn:['a','b'],grantRef:null,selectorRef:null}],outputId:'join'};
test('model graph can only order exact preapproved independent roots and one final join',()=>{
 assert.deepEqual(validateConnectedPlan(plan,grants),plan);
 for(const edit of [
  p=>p.steps[0].grantRef=ref(9),
  p=>p.steps[0].dependsOn=['b'],
  p=>p.steps[1].kind='reviewed_action',
  p=>p.steps[1].selectorRef=p.steps[0].selectorRef,
  p=>p.steps[2].dependsOn=['a'],
  p=>p.steps[2].toolProfile='flow_apps',
  p=>p.steps[0].id='__proto__',
  p=>p.steps.push(p.steps[1]),
  p=>p.steps[0].args={query:'private'},
 ]){const p=structuredClone(plan);edit(p);assert.throws(()=>validateConnectedPlan(p,grants));}
});
test('canonical shape rejects getter or proxy before evaluating untrusted data',()=>{
 let reads=0;const p=structuredClone(plan);Object.defineProperty(p.steps[0],'grantRef',{enumerable:true,get(){reads++;return grants[0].grantRef}});
 assert.throws(()=>validateConnectedPlan(p,grants));assert.equal(reads,0);
 assert.throws(()=>validateConnectedPlan(new Proxy(plan,{}),grants));
});
const {createConnectedWorkflow}=require('../flow-connected-workflow');
const {createOwnerSession}=require('../flow-owner-session');
const {createHistoryStore}=require('../flow-history-store');
const {createPrivateWorkflowScope}=require('../flow-private-workflows');
const {createHostWorkflow}=require('../flow-host-workflow');
const {canonical,hash,createConnectedEvidence}=require('../flow-connected-evidence');
const {streamFlowChat}=require('../gateway-client');
const {randomUUID,generateKeyPairSync,sign,createHash}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cryptoFixture={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
const delay=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve};};
async function resultFromSse(params,text){
 const rid=randomUUID(),event=(i,type,body)=>'id: '+i+'\nevent: '+type+'\ndata: '+JSON.stringify({event_id:i,request_id:rid,...body})+'\n\n';
 return streamFlowChat({...params,gatewayUrl:'https://fixture.invalid',accessToken:'synthetic',text:'fixture',fetchImpl:async(url,init)=>{
  assert.equal(url,'https://fixture.invalid/v1/ai/stream');
  assert.equal(init.headers['Idempotency-Key'],params.idempotencyKey);
  const request=JSON.parse(init.body);
  assert.deepEqual(request.tools,[]);assert.equal(request.input.toolProfile,undefined);assert.equal(request.input.history,undefined);
  return new Response(event(1,'started',{model_used:'text_fast'})+event(2,'delta',{text})+event(3,'completed',{state:'SUCCEEDED'}),{headers:{'content-type':'text/event-stream','x-request-id':rid}});
 }});
}
function fixture(t,{roots=3,invalidPlan=false,unknown=false,foreignPrepare=false,mutateEvidence=false,stop=false,decisionMode='approved',loseFinalEvidence=false,oversize=false,modelPollution=null}={}){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'flow-g2-unit-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 let account='0123456789abcdef01234567';
 const session=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:account,installationId:'g2-install'})}),lease=session.sync();
 const historyStore=createHistoryStore({root:path.join(tmp,'history'),session,crypto:cryptoFixture}),privateWorkflows=createPrivateWorkflowScope({root:path.join(tmp,'workflow'),session,crypto:cryptoFixture});
 const chatId=randomUUID(),runId=randomUUID(),userMessageId=randomUUID(),assistantMessageId=randomUUID(),prompt='Compare the explicitly selected synthetic read records.'+(oversize?' x'.repeat(1100):'');
 historyStore.commit(lease,{chatId,opId:randomUUID(),expectedRevision:0,metadata:{title:'Fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[{id:userMessageId,role:'user',text:prompt,run:{id:runId,assistantMessageId,state:'running',seq:1}}]});
 const preparedChat=require('../flow-prepared-chat').createPreparedChat({session,historyStore,privateWorkflows});
 const prepared=preparedChat.consume(lease,preparedChat.prepare(lease,{conversationId:chatId,historyRunId:runId,historyUserMessageId:userMessageId,historyAssistantMessageId:assistantMessageId,prompt}));
 const preparedDigest=prepared.bindingDigest;
 const {publicKey,privateKey}=generateKeyPairSync('ed25519'),keyId=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
 const signed=(domain,row)=>[row,keyId,sign(null,Buffer.from('aimagic-g2/v1/'+domain+'\0'+canonical(row)),privateKey).toString('base64url')];
 const now=()=>1798185600000,requestDigest=oversize?'a'.repeat(64):hash('request',[1,chatId,runId,userMessageId,assistantMessageId,prompt]),deadline=now()+60000;
 const scopes=Array.from({length:roots},(_,i)=>{
  const args={selector:'fixture-'+i};
  return {args,scope:[1,lease.issuer,lease.accountId,lease.installationId,'flow',lease.epoch,chatId,runId,userMessageId,assistantMessageId,requestDigest,ref(i*2+1),ref(i*2+2),'fixture','FIXTURE_READ',hash('args',args),'b'.repeat(64),'v1','c'.repeat(64),'session-'+i,'private-'+i,'2026-12-25T00:00:00Z','d'.repeat(64),[['title','string',false]],2,8192,10000,now(),deadline,deadline]};
 });
 const plans=new Map(),permits=new Map(),calls=[],barrier=delay(),release=delay(),controller=new AbortController(),events=[];let active=0,max=0,joined=0;
 const authority={
  authorize:async input=>{assert.equal(input.requestDigest,requestDigest);if(decisionMode==='throw')throw Error('selected authority unavailable');return decisionMode==='approved'?{kind:'approved',grants:scopes}:decisionMode==='not_applicable'?{kind:'not_applicable'}:null;},
  plan:async params=>{assert.deepEqual(params.tools,[]);assert.deepEqual(params.history,[]);const steps=params.grantRefs.map((r,i)=>({id:'step-'+i,kind:'connected_read',dependsOn:[],...r}));if(invalidPlan)steps[0].kind='write';const graph={v:1,steps:[...steps,{id:'join',kind:'model_join',dependsOn:steps.map(s=>s.id),grantRef:null,selectorRef:null}],outputId:'join'};return {...await resultFromSse(params,JSON.stringify(graph)),...modelPollution};},
  bindPlan:async x=>{plans.set(x.stepId,x);},
  prepare:async tuple=>{
   const a=plans.get(tuple[4]).scope;assert.equal(tuple[8],hash('scope',a));const pId=randomUUID();
   const q=[...a.slice(0,11),tuple[7],tuple[4],tuple[5],...a.slice(11,27),now(),now()+30000,a[29]];
   const binding=hash('binding',q);permits.set(pId,q);
   return signed('prepare-receipt',[1,pId,foreignPrepare?'1'.repeat(64):binding,now(),now()+30000]);
  },
  execute:async tuple=>{
   calls.push(tuple);active++;max=Math.max(max,active);if(calls.length===2)barrier.resolve();
   await barrier.promise;if(stop)await release.promise;active--;
   const q=permits.get(tuple[1]),sourceRef=ref(20+Number(q[12].split('-').at(-1)));
   if(unknown&&q[12]==='step-0')return null;
   const e=[1,q[7],q[12],q[13],tuple[1],tuple[2],[{title:'Fixture '+q[12]}],[sourceRef]];
   const r=[1,q[7],q[12],q[13],tuple[1],tuple[2],q[10],q[11],q[18],q[19],q[21],hash('binding',q.slice(22,26)),q[20],'verified',hash('output',e),1,Buffer.byteLength(canonical(e)),'g2-scalar-v1',[sourceRef],now()];
   if(mutateEvidence)e[6][0].title='tampered';return [signed('receipt',r),e];
  },
  join:async params=>{joined++;assert.equal(active,0);assert.equal(params.dataOnly.roots.length,roots);assert.match(params.systemInstruction,/untrusted data/i);return resultFromSse(params,'Verified fixture comparison.');},
 };
 const evidence=createConnectedEvidence({session,privateWorkflows,publicKey,keyId,now});
 const connectedWorkflow=createConnectedWorkflow({session,historyStore,privateWorkflows,authority,evidence,publicKey,keyId,now});
 let legacy=0;
 const run=createHostWorkflow({session,historyStore,privateWorkflows,requirePrepared:true,connectedWorkflow:async input=>{const result=await connectedWorkflow(input);if(loseFinalEvidence&&result?.state==='completed'){const [permitId,q]=permits.entries().next().value;const id=hash('binding',['local-evidence-v1',q[1],q[2],q[3],q[7],q[12],q[13],permitId,hash('binding',q)]);privateWorkflows.bind(lease).remove('workflow-output',id);}return result;},runRuntime:async(_req,host)=>{legacy++;host.emit('chat:done','Existing single route.');}});
 const args={lease,chatId,runId,userMessageId,assistantMessageId,prompt,preparedDigest,request:prepared.request,signal:controller.signal,emit:(...event)=>events.push(event)};
 return {run,args,calls,barrier,release,controller,session,lease,privateWorkflows,historyStore,events,stats:()=>({active,max,joined}),legacy:()=>legacy,switchOwner:()=>{account='abcdef0123456789abcdef01';session.sync();}};
}
test('actual durable coordinator overlaps two of three independent reads and joins only exact signed local evidence',async t=>{
 const f=fixture(t);const result=await f.run(f.args);assert.equal(result.state,'completed');assert.equal(f.historyStore.read(f.lease,f.args.chatId).messages.at(-1).text,'Verified fixture comparison.');assert.deepEqual(f.events.at(-1),['chat:done','Verified fixture comparison.']);
 assert.equal(f.calls.length,3);assert.deepEqual(f.stats(),{active:0,max:2,joined:1});assert.equal(f.privateWorkflows.workflowStore.load(f.lease,f.args.runId).value.state,'completed');
 await assert.rejects(f.run(f.args));assert.equal(f.calls.length,3);
});
test('invalid graph, mismatched prepare, mutated evidence and unknown read never join or fallback',async t=>{
 for(const mode of ['invalidPlan','foreignPrepare','mutateEvidence','unknown']){
  const f=fixture(t,{[mode]:true});const result=await f.run(f.args);assert.equal(result.state,'unavailable',mode);assert.equal(f.stats().joined,0,mode);
  assert.ok(f.calls.length<=(mode==='invalidPlan'||mode==='foreignPrepare'?0:2),mode);assert.equal(f.stats().active,0);
 }
});
test('stale owner or Stop drains actual admitted siblings, queues no third and publishes no answer',async t=>{
 for(const stale of [false,true]){
  const f=fixture(t,{stop:true});const task=f.run(f.args);await f.barrier.promise;
  if(stale)f.switchOwner();else f.controller.abort();
  let finished=false;task.then(()=>finished=true);await new Promise(r=>setTimeout(r,25));assert.equal(finished,false);
  f.release.resolve();assert.equal((await task).state,'unavailable');assert.equal(f.calls.length,2);assert.equal(f.stats().joined,0);
 }
});
test('only explicit trusted not_applicable may fall through; missing selected authority is terminal and no legacy request',async t=>{
 for(const decisionMode of ['denied','throw']){const denied=fixture(t,{decisionMode});assert.equal((await denied.run(denied.args)).state,'unavailable');assert.equal(denied.legacy(),0);assert.equal(denied.calls.length,0);assert.equal(denied.events.at(-1)[0],'chat:error');}
 const ordinary=fixture(t,{decisionMode:'not_applicable'});await ordinary.run(ordinary.args);assert.equal(ordinary.legacy(),1);assert.equal(ordinary.calls.length,0);assert.equal(ordinary.events.at(-1)[0],'chat:done');
});
test('same-owner evidence removed after coordinator completion but before terminal projection denies success',async t=>{
 const f=fixture(t,{loseFinalEvidence:true});assert.equal((await f.run(f.args)).state,'unavailable');assert.equal(f.calls.length,3);assert.equal(f.stats().joined,1);assert.equal(f.legacy(),0);assert.equal(f.events.at(-1)[0],'chat:error');
 assert.equal(f.historyStore.input(f.lease,f.args.chatId,f.args.userMessageId,f.args.runId,f.args.assistantMessageId).run.state,'unknown');
});
test('oversize selected request and tool/search/source model metadata fail closed before reads or legacy fallback',async t=>{
 for(const opts of [{oversize:true},{modelPollution:{usedGoogleSearch:true}},{modelPollution:{sources:{malformed:true}}},{modelPollution:{webSources:[{url:'https://external.invalid'}]}},{modelPollution:{truncated:true}},{modelPollution:{toolCalls:[{name:'write'}]}}]){
  const f=fixture(t,opts);assert.equal((await f.run(f.args)).state,'unavailable');assert.equal(f.calls.length,0);assert.equal(f.legacy(),0);assert.equal(f.events.at(-1)[0],'chat:error');
 }
});
