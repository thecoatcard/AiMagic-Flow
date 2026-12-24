'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const a=require('../chat-artifacts'),{vault}=require('../flow-vault'),{createScopedCheckpointStore}=require('../artifact-orchestrator');
const prompts={
 pdf:'Create a 10-page PDF covering weather basics, climate models, coastal risks, adaptation planning.',
 pptx:'Create exactly 45 slides in a PowerPoint presentation.\n### Module 1: Weather basics\n- Weather patterns\n- Climate hazards'
};
function response(format,p){
  const task=JSON.parse(p.text.split('\n')[0]);
  if(format==='pptx'){
    const [first,last]=task.slideRange;
    return{text:JSON.stringify({filename:'Weather.pptx',title:'Weather and climate',theme:'forest',slides:Array.from({length:last-first+1},(_,i)=>({title:'Weather '+(first+i),body:(task.group+' '+task.assignedTopics.filter((_,j)=>j%(last-first+1)===i).join(' ')+' explanation '+(first+i)).slice(0,220),notes:''}))})};
  }
  const topics=task.assignedTopics;
  return{text:JSON.stringify({filename:'Weather.pdf',title:'Weather and climate',sections:topics.map(topic=>{
    const body=Array.from({length:Math.ceil(task.approximateWordTarget/topics.length/14)},(_,i)=>topic+' case '+i+' considers the observed conditions, relevant variables, analysis method, expected outcome and limitation.').join(' ');
    const words=body.split(' ');
    return {heading:topic,paragraphs:Array.from({length:Math.ceil(words.length/130)},(_,i)=>words.slice(i*130,(i+1)*130).join(' '))};
  })})};
}
const storageError=e=>e.code==='FLOW_ARTIFACT_STORAGE_FAILED';
function fakeVault(t,{clock=Date.now}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-artifact-commit-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let account='owner-a';
  const owner=()=>account,crypto={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:v=>v.toString('utf8')};
  const v=vault({root,owner,crypto,now:clock});
  const adapter={get:async k=>v.get('artifact-checkpoint',k),put:async(k,value)=>v.put('artifact-checkpoint',k,value),remove:async k=>v.remove('artifact-checkpoint',k)};
  const records=prefix=>fs.readdirSync(root,{recursive:true}).filter(file=>path.basename(file).startsWith(prefix)&&file.endsWith('.bin'));
  return {root,owner,v,adapter,records,setAccount:value=>{account=value;}};
}
test('real flow-vault accepts scoped checkpoint expiry aliases, isolates owners and expires only valid records',async t=>{
  let clock=Date.now();
  const {adapter,records,setAccount}=fakeVault(t,{clock:()=>clock});
  const cp=createScopedCheckpointStore(adapter,{accountKey:'owner-a',promptHash:'p',runId:'r',ttlMs:1000,now:()=>clock,strictRead:true});
  await cp.saveTask('one',{sections:[{heading:'Validated',paragraphs:['Content']}]});
  assert.equal(records('artifact-checkpoint-').length,1);
  const record=await cp.read();assert.equal(record.expires,record.expiresAt);assert.equal(record.expires,clock+1000);
  setAccount('owner-b');assert.equal(await cp.read(),null);setAccount('owner-a');
  assert.equal((await cp.read()).completed.one.sections[0].heading,'Validated');
  await assert.rejects(adapter.put(cp.key,{...record,expiresAt:record.expiresAt+1}),/Invalid artifact checkpoint/);
  assert.equal((await cp.read()).expiresAt,record.expiresAt);
  await adapter.put(cp.key,record);
  clock+=1001;assert.equal(await cp.read(),null);assert.equal(records('artifact-checkpoint-').length,0);
});
for(const format of ['pdf','pptx']){
 test(format+' real vault: crash after file commit retains marker and restart cannot duplicate the file',async t=>{
    a.clearLongCheckpoints();
    const {adapter,records,owner,v,root}=fakeVault(t);
    const scope='owner-a/chat',opts={format,prompt:prompts[format],resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter};
    const real=a.makeStore({owner,vault:v});let writes=0,calls=0;
    await assert.rejects(a.generateArtifact({...opts,stream:async p=>{calls++;return response(format,p);},store:{create:async(raw,ext,opts)=>{
      assert.equal(records('artifact-checkpoint-').length,1,'pre-publication marker must be durable');
      const markerFile=records('artifact-checkpoint-')[0];
      const envelope=JSON.parse(fs.readFileSync(path.join(root,markerFile),'utf8')).value;
      const marker=format==='pdf'?envelope.completed.state:envelope.value;
      assert.equal(marker.paused.kind,'publish');
      assert.equal(marker.sections,undefined);assert.equal(marker.slides,undefined);
      const card=await real.create(raw,ext,opts);
      assert.equal(card.id,marker.fileId);assert.equal(card.expiresAt,marker.expires);
      writes++;throw Object.assign(Error('synthetic crash after durable file commit'),{code:'FLOW_ARTIFACT_STORAGE_FAILED'});
    }}}),storageError);
    assert.ok(calls>1);assert.equal(writes,1);assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,1);
    a.clearLongCheckpoints();
    await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('no model replay'),store:{create:async()=>assert.fail('no duplicate file')}}),e=>(e.documentRecovery||e.deckRecovery)==='publication-uncertain');
    assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,1);
 });
 test(format+' real vault: known renderer failure restores complete safe plan and retries without model calls',async t=>{
    a.clearLongCheckpoints();
    const {adapter,records,owner,v}=fakeVault(t),scope='owner-a/render';
    const opts={format,prompt:prompts[format],resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter};
    const failing=a.makeStore({owner,vault:v,render:async()=>{throw Error('known render failure');}});
    await assert.rejects(a.generateArtifact({...opts,stream:async p=>response(format,p),store:failing}),e=>(e.documentRecovery||e.deckRecovery)==='render');
    assert.equal(records('file-').length,0);assert.equal(records('artifact-checkpoint-').length,1);
    a.clearLongCheckpoints();
    const real=a.makeStore({owner,vault:v});
    const result=await a.generateArtifact({...opts,stream:async()=>assert.fail('validated plan should not replay'),store:real});
    assert.ok(result.card.id);assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,0);
 });
 test(format+' read/write failure blocks dispatch and retains the previous durable marker',async()=>{
    a.clearLongCheckpoints();
    const disk=new Map();let failRead=false,failWrite=false;
    const checkpointStore={get:async k=>{if(failRead)throw Error('read failed');return disk.get(k);},put:async(k,v)=>{if(failWrite)throw Error('write failed');disk.set(k,structuredClone(v));},remove:async k=>disk.delete(k)};
    const scope='owner-a/read-write',opts={format,prompt:prompts[format],resumeScope:scope,currentScope:()=>scope,checkpointStore,store:{create:async()=>assert.fail('no publish')}};
    failRead=true;
    await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('read failure forbids provider dispatch')}),storageError);
    failRead=false;failWrite=true;
    await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('write failure forbids provider dispatch')}),storageError);
    failWrite=false;let calls=0;
    await assert.rejects(a.generateArtifact({...opts,stream:async p=>{if(++calls>1)throw Object.assign(Error('known interruption'),{code:'PROVIDER_INTERRUPTED'});return response(format,p);}}));
    assert.equal(disk.size,1);
    const snapshot=structuredClone([...disk.entries()]);
    a.clearLongCheckpoints();failWrite=true;
    await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('failed marker update forbids provider dispatch')}),storageError);
    assert.deepEqual([...disk.entries()],snapshot,'previous durable checkpoint must survive write failure');
    a.clearLongCheckpoints();failWrite=false;failRead=true;
    await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('read failure forbids provider dispatch')}),storageError);
    assert.deepEqual([...disk.entries()],snapshot);
 });
 test(format+' real vault corruption is blocked, not equivalent to a missing checkpoint',async t=>{
   a.clearLongCheckpoints();const {adapter,records,root}=fakeVault(t),scope='owner-a/corrupt';
   const opts={format,prompt:prompts[format],resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter,store:{create:async()=>assert.fail('no publish')}};
   await assert.rejects(a.generateArtifact({...opts,stream:async()=>{throw Object.assign(Error('unknown outcome'),{code:'OUTCOME_UNKNOWN'});}}));
   const [record]=records('artifact-checkpoint-');assert.ok(record);fs.writeFileSync(path.join(root,record),'not a valid encrypted envelope');
   a.clearLongCheckpoints();
   await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('corrupt marker must fail closed')}),storageError);
   assert.equal(records('artifact-checkpoint-').length,1);
 });
 test(format+' unstructured outline requires durable marker before first provider request',async()=>{
   a.clearLongCheckpoints();const scope='owner-a/outline';
   const prompt=format==='pdf'?'Create a 10-page PDF about coastal climate adaptation.':'Create exactly 45 slides about coastal climate adaptation.';
   const opts={format,prompt,resumeScope:scope,currentScope:()=>scope,checkpointStore:{get:async()=>null,put:async()=>{throw Error('checkpoint write failed');},remove:async()=>{}},store:{create:async()=>assert.fail('no publish')}};
   await assert.rejects(a.generateArtifact({...opts,stream:async()=>assert.fail('outline cannot dispatch without durable marker')}),storageError);
 });
}

test('real owner-scoped vault preserves independent worker receipts and native PDF publication after restart',async t=>{
  a.clearLongCheckpoints();
  const {adapter,records,owner,v,setAccount}=fakeVault(t);
  const scope=()=>owner()+'/wave',ID='11111111-1111-4111-8111-111111111111';
  const prompt='Create a 20-page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall patterns, ocean currents, storm systems, flood risk.';
  const options=()=>({format:'pdf',prompt,artifactConcurrency:2,resumeScope:scope(),currentScope:scope,checkpointStore:adapter,skipPageTargetCheck:true,store:a.makeStore({owner,vault:v})});
  const calls=[];
  await assert.rejects(a.generateArtifact({...options(),stream:async p=>{
    const part=JSON.parse(p.text.split('\n')[0]).currentPart;calls.push(part);
    if(part===2){await new Promise(r=>setTimeout(r,15));throw Object.assign(Error('private diagnostic'),{code:'OUTCOME_UNKNOWN',requestId:ID,state:'DISPATCHING'});}
    return response('pdf',p);
  }}),e=>e.documentRecovery==='ambiguous');
  assert.deepEqual(calls,[1,2,3]);assert.equal(records('artifact-checkpoint-').length,1);assert.equal(records('file-').length,0);
  setAccount('owner-b');a.clearLongCheckpoints();
  await assert.rejects(a.generateArtifact({...options(),resumeOnly:true,stream:async()=>assert.fail('no foreign scope replay')}),e=>e.code==='FLOW_ARTIFACT_RESUME_UNAVAILABLE');
  setAccount('owner-a');a.clearLongCheckpoints();calls.length=0;
  const opts=options();
  const result=await a.generateArtifact({...opts,resumeOnly:true,
    lookupRequestStatus:async()=>({request_id:ID,operation:'flow_chat',state:'FAILED'}),stream:async p=>{
      calls.push(JSON.parse(p.text.split('\n')[0]).currentPart);return response('pdf',p);
    }});
  assert.deepEqual(calls,[2,4]);assert.equal(records('artifact-checkpoint-').length,0);assert.equal(records('file-').length,1);
  const file=await opts.store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');assert.equal(file.card.bytes,file.bytes.length);
  setAccount('owner-b');assert.equal(await opts.store.read(result.card.id),null);
});

test('Test15 full-key publication marker remains authoritative after Test16 upgrade; no model or second file write',async t=>{
  a.clearLongCheckpoints();
  const {adapter,records,owner,v}=fakeVault(t),scope='owner-a/upgrade',format='pdf',prompt=prompts.pdf;
  const key=require('node:crypto').createHash('sha256').update(JSON.stringify([scope,prompt,format,''])).digest('hex');
  const cp=createScopedCheckpointStore(adapter,{accountKey:scope,promptHash:key,runId:key,version:1,ttlMs:24*60*60*1000,strictRead:true});
  const createdAt=Date.now(),fileId=require('node:crypto').randomUUID();
  const real=a.makeStore({owner,vault:v});
  const publication={id:fileId,createdAt};
  await cp.saveTask('state',{kind:'document-publication',completed:2,createdAt,expires:createdAt+24*60*60*1000,fileId,paused:{kind:'publish',requestId:null,state:null}});
  const card=await real.create(JSON.stringify({filename:'Published.pdf',title:'Published',sections:[{heading:'Prior publication',paragraphs:['Existing validated content.']}]}),'pdf',{publication});
  assert.equal(card.id,fileId);assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,1);
  await assert.rejects(a.generateArtifact({format,prompt,resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter,stream:async()=>assert.fail('no upgrade model replay'),store:{create:async()=>assert.fail('no duplicate file')} }),e=>e.documentRecovery==='publication-uncertain');
  assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,1);assert.ok(await cp.read());
});
test('failed pre-publish page verification retains validated plan with no file and no later model replay',async t=>{
  a.clearLongCheckpoints();
  const {adapter,records,owner,v}=fakeVault(t),scope='owner-a/page-verify';
  const opts={format:'pdf',prompt:prompts.pdf,resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter};
  let writes=0,modelCalls=0;
  await assert.rejects(a.generateArtifact({...opts,stream:async p=>{modelCalls++;return response('pdf',p);},
    runStage:async(label,fn)=>{if(label==='Verify PDF page target before saving')throw Error('page measurement unavailable');return fn();},
    store:{create:async()=>{writes++;assert.fail('Do not publish after failed verification');}}
  }),e=>e.code==='FLOW_ARTIFACT_RENDER_FAILED'&&e.documentRecovery==='render');
  assert.ok(modelCalls>1);assert.equal(writes,0);assert.equal(records('file-').length,0);assert.equal(records('artifact-checkpoint-').length,1);
  a.clearLongCheckpoints();
  // Repeated verifier error proves the actual fully validated checkpoint is
  // reused; never regenerate completed sections to recover a local error.
  await assert.rejects(a.generateArtifact({...opts,resumeOnly:true,stream:async()=>assert.fail('no model replay'),
    runStage:async(label,fn)=>{if(label==='Verify PDF page target before saving')throw Error('page verifier unavailable again');return fn();},store:{create:async()=>assert.fail('no file write')}
  }),e=>e.code==='FLOW_ARTIFACT_RENDER_FAILED'&&e.documentRecovery==='render');
  assert.equal(records('file-').length,0);assert.equal(records('artifact-checkpoint-').length,1);
});
test('native store refuses actual out-of-range bytes and unreadable PDF page count before writing any file',async t=>{
  const {owner,v,records}=fakeVault(t),raw=JSON.stringify({filename:'Target.pdf',title:'Target',sections:[{heading:'Target',paragraphs:['One page worth of material.']}]});
  const real=a.makeStore({owner,vault:v});
  await assert.rejects(real.create(raw,'pdf',{targetPages:[10,12]}),e=>e.code==='FLOW_ARTIFACT_PAGE_TARGET'&&e.actualPages===1);
  assert.equal(records('file-').length,0);
  const unverifiable=a.makeStore({owner,vault:v,render:async()=>Buffer.from('%PDF-unknown dictionary')});
  await assert.rejects(unverifiable.create(raw,'pdf',{targetPages:[1,1]}),e=>e.code==='FLOW_ARTIFACT_RENDER_FAILED');
  assert.equal(records('file-').length,0);
  const valid=await real.create(raw,'pdf',{targetPages:[1,1]});
  assert.equal(valid.pageCount,1);assert.equal(records('file-').length,1);
  const saved=await real.read(valid.id);assert.ok(saved.bytes.subarray(0,5).equals(Buffer.from('%PDF-')));
});

test('final independent page mismatch after passing precheck restores validated plan and retries exactly once without model',async t=>{
  a.clearLongCheckpoints();
  const {adapter,records,owner,v}=fakeVault(t),scope='owner-a/final-page-mismatch';
  const opts={format:'pdf',prompt:prompts.pdf,resumeScope:scope,currentScope:()=>scope,checkpointStore:adapter};
  const onePage=await a.renderBuffer(a.parsePlan(JSON.stringify({filename:'One.pdf',title:'Short',sections:[{heading:'Short',paragraphs:['Short fixture only.']}]}),'pdf'),'pdf');
  let renders=0;
  const wrong=a.makeStore({owner,vault:v,render:async()=>{renders++;return onePage;}});
  await assert.rejects(a.generateArtifact({...opts,stream:async p=>response('pdf',p),store:wrong}),
    e=>e.code==='FLOW_ARTIFACT_PAGE_TARGET'&&e.documentRecovery==='page-target'&&e.actualPages===1);
  assert.equal(renders,1);assert.equal(records('file-').length,0);assert.equal(records('artifact-checkpoint-').length,1);
  a.clearLongCheckpoints();
  const real=a.makeStore({owner,vault:v});
  const result=await a.generateArtifact({...opts,resumeOnly:true,stream:async()=>assert.fail('must reuse all validated sections'),store:real});
  assert.equal(result.card.pageCount,10);assert.equal(records('file-').length,1);assert.equal(records('artifact-checkpoint-').length,0);
});
