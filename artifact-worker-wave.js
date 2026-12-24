'use strict';
const {runArtifactPlan}=require('./artifact-orchestrator');
const stable=value=>JSON.stringify(value);
const key=part=>stable(part);
// Only independently scoped, validated results are kept. No model diagnostics
// or raw messages are persisted in the wave. The caller owns all scope guards.
function validArtifactWave(records,queue,validate,pauseValid){
  if(records===undefined)return true;
  if(!Array.isArray(records)||records.length>2||records.length>queue.length)return false;
  return records.every((record,index)=>{
    if(!record||typeof record!=='object'||Array.isArray(record)||key(record.part)!==key(queue[index]))return false;
    const keys=Object.keys(record);
    if(record.state==='validated')return keys.every(k=>['part','state','card'].includes(k))&&!!record.card&&validate(record.card,record.part,index);
    if(record.state==='paused')return keys.every(k=>['part','state','pause'].includes(k))&&pauseValid(record.pause);
    if(record.state==='retry')return keys.every(k=>['part','state'].includes(k));
    return false;
  });
}
function createArtifactWave({initial=[],queue,persist,scopeCurrent,signal,limit=1,enabled=()=>true,execute,describeError,unknownPause,checkPause,storageError,cancelError,recoveryError}){
  const records=structuredClone(initial),errors=new Map(),usage=new Map();
  let tail=Promise.resolve(),storageFailed=false;
  const active=()=>records.length>0;
  const current=()=>!signal?.aborted&&scopeCurrent();
  async function save(){
    if(!current())throw cancelError();
    if(storageFailed||!await persist()){storageFailed=true;throw storageError();}
  }
  function serialize(fn){
    const job=tail.then(fn);
    tail=job.catch(()=>{});
    return job;
  }
  async function executeOne(record,index){
    let result,error;
    try{result=await execute(record.part,index);if(!result)throw cancelError();}
    catch(cause){error=cause;}
    await serialize(async()=>{
      if(!current())throw cancelError();
      if(error){
        errors.set(key(record.part),error);
        const pause=describeError(error);
        Object.assign(record,pause?{state:'paused',pause}:{state:'retry'});
        delete record.card;if(!pause)delete record.pause;
      }else{
        record.state='validated';record.card=result.card;delete record.pause;usage.set(key(record.part),result.usage||null);
      }
      await save();
    });
    return {settled:true};
  }
  async function get(part){
    if(!current())throw cancelError();
    if(!records.length){
      if(limit!==2||!enabled()||queue.length<2)return null;
      records.push(...queue.slice(0,2).map(part=>({part:structuredClone(part),state:'paused',pause:unknownPause()})));
      // One atomic durable marker precedes both model dispatches.
      await save();
      const graph={tasks:records.map((record,index)=>({id:'worker-'+index,kind:'synthesis',scope:record.part,dependsOn:[]}))};
      // Independent graph: both workers run concurrently; a failure is
      // persisted as a recovery record rather than discarding its sibling.
      await runArtifactPlan({plan:graph,maxTasks:2,maxConcurrency:2,maxDepth:1,maxRetries:0,maxRepairs:0,maxSplits:0,
        signal,isScopeCurrent:current,
        executeTask:task=>executeOne(records[task.id==='worker-0'?0:1],task.id==='worker-0'?0:1),
        validateTask:(_task,out)=>out?.settled===true,assemble:out=>out,publish:out=>out});
    }
    const record=records[0];
    if(!record||key(record.part)!==key(part))throw storageError();
    const prior=errors.get(key(part));
    if(prior)throw prior;
    if(record.state==='validated')return {card:record.card,usage:usage.get(key(part))||null};
    if(record.state==='paused'){
      const reason=await checkPause(record.pause);
      if(!current())throw cancelError();
      if(reason!=='safe')throw recoveryError(reason);
    }
    // A resumed safe failure is dispatched independently; no other worker is
    // started while the original wave still has pending recovery state.
    record.state='paused';record.pause=unknownPause();await save();
    await executeOne(record,0);
    if(errors.has(key(part)))throw errors.get(key(part));
    if(record.state!=='validated')throw storageError();
    return {card:record.card,usage:usage.get(key(part))||null};
  }
  function consume(part){
    if(!active())return;
    const record=records[0];
    if(record.state!=='validated'||key(record.part)!==key(part))throw storageError();
    records.shift();usage.delete(key(part));errors.delete(key(part));
  }
  // A combined-prefix duplicate is not a validated result for publication.
  // Keep every other worker output and mark only this group's result unsafe.
  async function invalidate(part){
    const record=records[0];
    if(!record||record.state!=='validated'||key(record.part)!==key(part))throw storageError();
    record.state='retry';delete record.card;usage.delete(key(part));
    await save();
  }
  return {active,get,consume,invalidate,state:()=>records,validated:()=>records.filter(r=>r.state==='validated').length};
}
function artifactConcurrencyFromCapabilities(discovery){
  const profiles=Array.isArray(discovery?.operations)?discovery.operations.filter(op=>op?.operation==='flow_chat'&&op.kind==='stream'&&op.enabled===true&&Array.isArray(op.models)&&op.models.includes('text_fast')):[];
  const bound=profiles[0]?.limits?.max_concurrent_requests;
  return profiles.length===1&&Number.isSafeInteger(bound)&&bound>=2?2:1;
}
module.exports={createArtifactWave,validArtifactWave,artifactConcurrencyFromCapabilities};
