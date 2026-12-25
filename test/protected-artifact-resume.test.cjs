'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const files=require('../chat-artifacts');
const {streamFlowChat}=require('../gateway-client');
async function complete(params,raw){
  const id=randomUUID(),frame=(seq,event,body)=>'id: '+seq+'\nevent: '+event+'\ndata: '+JSON.stringify({event_id:seq,request_id:id,...body})+'\n\n';
  return streamFlowChat({...params,gatewayUrl:'https://fixture.invalid',accessToken:'fixture-only',fetchImpl:async(_url,request)=>{
    assert.equal(request.headers['Idempotency-Key'],params.idempotencyKey);const payload=JSON.parse(request.body);assert.equal(payload.model,'text_fast');assert.deepEqual(payload.tools,[]);assert.equal(payload.input.history,undefined);assert.equal(payload.input.toolProfile,undefined);assert.equal(payload.input.files,undefined);assert.equal(payload.input.images,undefined);
    return new Response([frame(1,'started',{}),frame(2,'delta',{text:raw}),frame(3,'completed',{state:'SUCCEEDED'})].join(''),{headers:{'content-type':'text/event-stream','x-request-id':id}});
  }});
}
const prompt='Create a downloadable 8-10 page PDF covering weather basics, climate models, coastal risks and adaptation planning.';
const digest='a'.repeat(64);
function fixture(){
  const original={owner:{issuer:'https://fixture.invalid',accountId:'owner-1',installationId:randomUUID()},chatId:randomUUID(),runId:randomUUID(),userMessageId:randomUUID(),assistantMessageId:randomUUID(),preparedBindingDigest:digest};
  const disk=new Map(),vaultRecords=new Map();
  let allow=true,admitted=0,checks=0,pause=null,current=true;
  const store=files.makeStore({owner:()=>original.owner.accountId,vault:{get:(kind,id)=>vaultRecords.get(`${kind}:${id}`),put:(kind,id,value)=>vaultRecords.set(`${kind}:${id}`,structuredClone(value)),remove:(kind,id)=>vaultRecords.delete(`${kind}:${id}`)}});
  const checkpointAuthority={load:key=>structuredClone(disk.get(key)||null),compareAndSet:(key,expected,value)=>{const rev=disk.get(key)?.revision||0;assert.equal(rev,expected);disk.set(key,{revision:rev+1,value:structuredClone(value)});return{revision:rev+1};},getPublication:(id,expected)=>{const proof=store.bundleProof(id);if(!proof||proof.requirementsDigest!==expected.requirementsDigest||proof.planDigest!==expected.planDigest)return null;const receipt=store.receipt(id,{...proof});return receipt&&{card:proof.card,receipt};}};
  const protectedResume={original,guard:()=>current,checkpointAuthority,admitBeforeDispatch:()=>++checks===2?allow:true,onSafePause:descriptor=>{pause=descriptor;}};
  function response(params){
    admitted++;
    const task=JSON.parse(params.text.split('\n')[0]);
    const sections=task.assignedTopics.map((topic,j)=>({heading:topic,paragraphs:[
      `Study ${topic} as a measurable system. Identify the dimensions that change over time, distinguish the physical process from the reported indicator, and formulate a question that could be evaluated with observations. An explicit scope prevents a regional finding from being confused with a universal pattern.`,
      `For ${topic}, choose the observation interval before collecting data. A daily average highlights sustained conditions but can hide unusually short events. Retaining observations at their original intervals allows an analyst to compare both timescales and identify whether aggregation introduced an apparent trend.`,
      `When evaluating ${topic}, document the instrument, collection location and measurement units. Instruments can disagree because they measure at different heights or sample different areas. An independent check using a nearby source can distinguish instrumentation differences from changes in the actual environment.`,
      `A baseline for ${topic} describes expected conditions over a defined reference period. Select a period that covers seasonal variation and state any gaps. Comparing a new measurement to this baseline is useful only when the measurement methods and seasonal conditions are comparable.`,
      `The uncertainty around ${topic} has more than one source. Measurement uncertainty reflects the limitations of instruments, while sampling uncertainty reflects which observations were taken. Report these separately so that a decision maker understands whether more precise equipment or wider coverage would help.`,
      `Consider how the spatial scale of ${topic} affects interpretation. Measurements near a particular feature may differ from the values reported for an entire region. A map of coverage with a clear legend helps expose sampling gaps rather than implying that all locations behave identically.`,
      `Check the assumptions behind a forecast of ${topic}. A model may assume a stable relationship between variables that is useful in ordinary conditions but unreliable during extreme events. Comparing predicted outcomes with independent observations provides a practical way to assess the model.`,
      `When two measurements relevant to ${topic} vary together, investigate plausible mechanisms before declaring a cause. A shared seasonal effect can produce a correlation even if neither variable directly controls the other. Use additional evidence and explain which competing interpretations remain possible.`,
      `To compare scenarios for ${topic}, define inputs and outputs consistently. Change a clearly specified assumption while keeping the other scenario settings stable. Record the differing assumptions alongside the resulting estimates so that readers can reproduce the reasoning without relying on an unexplained ranking.`,
      `For a long historical series on ${topic}, inspect missing observations and changes in collection methods. A discontinuity can reflect a replaced instrument or an altered administrative boundary rather than an environmental change. Preserve metadata and flag segments where a comparison is not supported.`,
      `A practical interpretation of ${topic} should connect a result to an actual decision. Identify which actor uses the result, when a decision must be made, and the cost of responding too late. This makes it possible to discuss the consequences of uncertainty without overstating precision.`,
      `Visualize ${topic} using axes with explicit units and an appropriate scale. Show the underlying data range rather than presenting a single attractive average. If an interval is estimated, label it as an estimate and distinguish it from the direct observations in both the legend and caption.`,
      `Investigate outliers in ${topic} rather than automatically removing them. A value outside the usual range may identify a recording error, but it may also represent the event that matters most. Write a transparent inclusion rule and retain the original data so the choice can be checked.`,
      `In studying ${topic}, distinguish a short-term response from a long-term cumulative consequence. A moderate change repeated over a season may be more important than an intense but isolated event. Compare these patterns using a consistent reporting period and explain why the chosen summary metric fits.`,
      `For planning around ${topic}, an uncertainty range is often more informative than one precise number. Consider lower and upper plausible scenarios and identify which actions are useful in both. When decisions depend on a threshold, explain how a result near that threshold would be reviewed.`,
      `Review a claim about ${topic} by looking for its underlying evidence. Ask whether the observations support the geographic area, period and mechanism mentioned in the claim. Note where the evidence is indirect and avoid converting an illustrative example into a claim about an actual event.`,
      `Summarize ${topic} by separating what has been observed, what has been modeled, and what is assumed for the exercise. A useful review identifies an unresolved question and the next observation needed to answer it. This gives a learner a concrete way to extend the analysis responsibly.`
    ]}));
    if(task.originalRequest?.includes('comparison table')&&task.currentPart===task.totalParts){
      const section=sections.at(-1);section.blocks=section.paragraphs.map(text=>({kind:'prose',text}));delete section.paragraphs;
      section.blocks.push({kind:'table',headers:['Observation','Use'],rows:[['Daily average','Compare sustained conditions'],['Peak value','Identify a short event']]},{kind:'code',language:'Python',text:'values = [12, 18, 21]\nprint(sum(values) / len(values))'});
    }
    return complete(params,JSON.stringify({filename:'Weather.pdf',title:'Weather and climate',theme:'forest',sections}));
  }
  const opts={format:'pdf',prompt,guidance:'Design readable study notes.',artifactConcurrency:1,stream:async params=>response(params),store,protectedResume};
  return{original,disk,opts,store,setAllow:v=>allow=v,setCurrent:v=>current=v,get admitted(){return admitted;},get pause(){return pause;}};
}

test('protected original run pauses only before next adapter invocation and resumes exact validated group once',async()=>{
  const f=fixture();f.setAllow(false);
  const paused=await files.generateArtifact(f.opts);
  assert.equal(paused.pausedSafe.state,'paused_safe');
  assert.equal(f.admitted,1);assert.equal(f.pause.runId,f.original.runId);
  assert.equal(f.pause.groups.filter(group=>group.state==='validated').length,1);
  assert.equal(f.pause.groups.find(group=>group.state==='never_admitted').admissionProof,'host_adapter_not_invoked');
  files.clearLongCheckpoints();
  f.setAllow(true);
  const input={...f.opts,protectedResume:{...f.opts.protectedResume,descriptor:f.pause}};
  assert.equal((await files.inspectProtectedArtifactResume({...f.opts,...f.opts.protectedResume,descriptor:f.pause})).state,'paused_safe');
  const result=await files.resumeProtectedArtifact(input);
  assert.equal(f.admitted,2);assert.ok(result.card?.id);assert.equal(result.card.format,'pdf');
  assert.ok(result.card.pageCount>=8&&result.card.pageCount<=10);
  assert.equal(await files.inspectProtectedArtifactResume({...f.opts,...f.opts.protectedResume,descriptor:f.pause}),null);
});

test('protected provider interruption, generic failed state and owner mismatch cannot replay',async()=>{
  const f=fixture();let calls=0;
  const opts={...f.opts,stream:async()=>{calls++;throw Object.assign(Error('provider interrupted'),{code:'PROVIDER_INTERRUPTED',state:'FAILED'});}};
  await assert.rejects(files.generateArtifact(opts));assert.equal(calls,1);assert.equal(f.pause,null);
  await assert.rejects(files.generateArtifact(opts));assert.equal(calls,1);
  f.setCurrent(false);
  await assert.rejects(files.generateArtifact(opts));assert.equal(calls,1);
});

test('original checkpoint rejects wrong binding, changed guidance, stale revision, group tamper and expiry without dispatch',async()=>{
 const f=fixture();f.setAllow(false);await files.generateArtifact(f.opts);const d=f.pause,api={...f.opts,...f.opts.protectedResume,descriptor:d};
 const inspect=opts=>files.inspectProtectedArtifactResume(opts);
 assert.ok(await inspect(api));
 for(const opts of [
   {...api,prompt:api.prompt+' Change scope.'},
   {...api,guidance:api.guidance+' Change style.'},
   {...api,descriptor:{...d,checkpointRevision:d.checkpointRevision+1}},
   {...api,descriptor:{...d,runId:randomUUID()}},
   {...api,protectedResume:{...f.opts.protectedResume,original:{...f.original,owner:{...f.original.owner,accountId:'second-owner'}}}},
   {...api,protectedResume:{...f.opts.protectedResume,original:{...f.original,owner:{...f.original.owner,installationId:randomUUID()}}}},
 ])assert.equal(await inspect(opts),null);
 const entry=f.disk.get(d.checkpointKey), saved=structuredClone(entry);
 entry.value.groups[0].validatedDigest='b'.repeat(64);assert.equal(await inspect(api),null);
 f.disk.set(d.checkpointKey,structuredClone(saved));f.disk.get(d.checkpointKey).value.expiresAt=Date.now()-1;assert.equal(await inspect(api),null);
 f.disk.set(d.checkpointKey,structuredClone(saved));f.setCurrent(false);assert.equal(await inspect(api),null);assert.equal(f.admitted,1);
});

test('exact original pause CAS admits only one concurrent resume and publishes once',async()=>{
 const f=fixture();f.setAllow(false);await files.generateArtifact(f.opts);f.setAllow(true);
 const input={...f.opts,protectedResume:{...f.opts.protectedResume,descriptor:f.pause}};
 const outcomes=await Promise.allSettled([files.resumeProtectedArtifact(input),files.resumeProtectedArtifact(input)]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.admitted,2);
 const result=outcomes.find(x=>x.status==='fulfilled').value;assert.equal(result.receipt.artifactId,result.card.id);assert.match(result.receipt.sha256,/^[a-f0-9]{64}$/);
});

test('two explicit resume claims exhaust recovery without any additional model dispatch',async()=>{
 const f=fixture();f.setAllow(false);await files.generateArtifact(f.opts);
 let result=await files.resumeProtectedArtifact({...f.opts,protectedResume:{...f.opts.protectedResume,descriptor:f.pause,admitBeforeDispatch:async()=>false}});
 assert.equal(result.pausedSafe.resumesUsed,1);assert.equal(f.admitted,1);
 await assert.rejects(files.resumeProtectedArtifact({...f.opts,protectedResume:{...f.opts.protectedResume,descriptor:result.pausedSafe,admitBeforeDispatch:async()=>false}}));
 assert.equal(f.admitted,1);assert.equal(await files.inspectProtectedArtifactResume({...f.opts,...f.opts.protectedResume,descriptor:result.pausedSafe}),null);
});

test('uncertain publication after exact native write reconciles only original receipt and never renders again',async()=>{
 const f=fixture(),authority=f.opts.protectedResume.checkpointAuthority,real=authority.getPublication;
 let calls=0,creates=0;authority.getPublication=(...args)=>{if(++calls===1)throw Error('simulated interruption after write');return real(...args);};
 const store={...f.store,create:async(...args)=>{creates++;return f.store.create(...args);}};
 const opts={...f.opts,store};await assert.rejects(files.generateArtifact(opts));assert.equal(creates,1);
 const saved=[...f.disk.values()][0].value;assert.equal(saved.state,'publication_pending');assert.ok(saved.publication.planDigest);
 const recovered=await files.reconcileProtectedArtifactPublication(opts);assert.equal(recovered.card.id,saved.publication.id);assert.equal(recovered.receipt.artifactId,saved.publication.id);assert.equal(creates,1);
 const reread=await files.reconcileProtectedArtifactPublication(opts);assert.equal(reread.receipt.sha256,recovered.receipt.sha256);assert.equal(creates,1);assert.equal(f.admitted,2);
});

test('malformed completed model output and unverified capability refusal never become a replayable checkpoint',async()=>{
 for(const failure of ['malformed','refused','guard']){
  const f=fixture();let calls=0;
  const auth={...f.opts.protectedResume,admitBeforeDispatch:async()=>{if(failure==='guard'){f.setCurrent(false);return false;}return failure!=='refused';}};
  await assert.rejects(files.generateArtifact({...f.opts,protectedResume:auth,stream:async params=>{calls++;return{text:'{"malformed":true}'};}}));
  assert.equal(calls,failure==='malformed'?1:0);assert.equal(f.pause,null);
 }
});

test('protected native 15-20 page PDF preserves all distinct assigned sections',async()=>{
 const f=fixture();const result=await files.generateArtifact({...f.opts,prompt:'Create a downloadable 15-20 page PDF covering weather basics, climate models, coastal risks, adaptation planning, rainfall monitoring, heat management, regional forecasting and hazard communication.'});
 assert.equal(result.card.format,'pdf');assert.ok(result.card.pageCount>=15&&result.card.pageCount<=20);assert.equal(result.receipt.artifactId,result.card.id);assert.equal(f.admitted,4);
});

test('protected 100-slide native deck resumes only missing groups and provides exact preview and receipt',async()=>{
 const f=fixture();let preflight=0,admitted=0,owns=false;const seen=new Set();
 const headings=['Weather observation','Rainfall monitoring','Coastal hazards','Heat planning','Forecast evaluation','Climate models','Urban adaptation','Data validation','Emergency communication','Decision review'];
 const examples=['Read the measurement units before comparing values.','Check the source interval and identify missing observations.','Separate the observed result from the estimated value.','Compare a scenario to an explicit common baseline.','Record which assumptions change the expected outcome.','Review a plausible alternative explanation before concluding.','Evaluate the impact of measurement uncertainty on decisions.','Trace each displayed value to the underlying observation.','Compare lower and upper bounds before choosing an action.','Describe the limitation and identify the next evidence needed.'];
 const auth={...f.opts.protectedResume,admitBeforeDispatch:async()=>++preflight===3?owns:true};
 const opts={...f.opts,format:'pptx',prompt:'Create exactly 100 slides in an editable PowerPoint on environmental analysis with meaningful examples and a forest theme.',protectedResume:auth,stream:async params=>{
   admitted++;assert.equal(params.continuationRetry,false);const task=JSON.parse(params.text.split('\n')[0]);
   if(task.groups)return complete(params,JSON.stringify({title:'Environmental analysis',parts:headings.map(heading=>({heading,detail:'Practical interpretation and method.'}))}));
   assert.ok(!seen.has(task.taskId));seen.add(task.taskId);
   const [start,end]=task.slideRange;
   return complete(params,JSON.stringify({filename:'Environmental.pptx',title:'Environmental analysis',theme:'forest',slides:Array.from({length:end-start+1},(_,i)=>({title:`${task.group}: ${i+1}`,body:`${task.group}. ${examples[i]}`,notes:`Example technique: ${examples[(i+1)%examples.length]}`}))}));
 }};
 const pause=await files.generateArtifact(opts);assert.equal(pause.pausedSafe.groups.filter(g=>g.state==='validated').length,1);assert.equal(admitted,2);owns=true;
 const result=await files.resumeProtectedArtifact({...opts,protectedResume:{...auth,descriptor:pause.pausedSafe}});
 assert.equal(result.card.slideCount,100);assert.equal(admitted,11);assert.equal(seen.size,10);assert.equal(result.receipt.artifactId,result.card.id);assert.ok(f.store.preview(result.card.id,99));assert.equal(f.store.preview(result.card.id,100),null);
});

test('generic quality gate catches placeholder, duplicate prose and repeated slides while preserving code and tables',()=>{
 const {contentQuality}=require('../artifact-content-quality');
 const prose='This is a substantial sentence with enough meaningful individual words to test exact duplicate detection.';
 assert.equal(contentQuality({sections:[{heading:'Study',blocks:[{kind:'prose',text:'Insert content here.'}]}]},'pdf').reason,'placeholder');
 assert.equal(contentQuality({sections:[{heading:'Study',paragraphs:Array.from({length:5},(_,i)=>`${i+1} ${prose}`)}]},'pdf').reason,'repeated_prose');
 assert.equal(contentQuality({sections:[{heading:'Study',blocks:[{kind:'code',text:'TODO'},{kind:'table',headers:['A'],rows:[['TBD']]},{kind:'prose',text:'A real explanation of the checked example.'}]}]},'pdf').ok,true);
 assert.equal(contentQuality({slides:Array.from({length:5},(_,i)=>({title:`Topic ${i}`,body:`${i+1} ${prose}`,bullets:[]}))},'pptx').ok,false);
});

test('actual protected native PDF renders requested comparison table and ending code; missing structures reject publication',async()=>{
 const f=fixture();const result=await files.generateArtifact({...f.opts,prompt:prompt+' Include a comparison table and finish with a short code block.'});
 assert.ok(result.card.pageCount>=8&&result.card.pageCount<=10);assert.equal(result.receipt.artifactId,result.card.id);
 const {hasRequiredStructures}=require('../artifact-content-quality');
 const plan={sections:[{heading:'Method',blocks:[{kind:'prose',text:'Useful explanation.'}]}]};
 assert.equal(hasRequiredStructures(plan,'pdf','Include a comparison table and finish with a short code block.'),false);
 assert.equal(hasRequiredStructures(plan,'pdf','Explain comparison tables. Do not include a code block.'),true);
 assert.equal(hasRequiredStructures({sections:[{heading:'Method',blocks:[{kind:'table',headers:['A'],rows:[['B']]},{kind:'code',text:'print(1)'}]}]},'pdf','Include a comparison table and finish with a short code block.'),true);
});

test('unknown delivery after a validated group never exposes safe resume, regardless of FAILED status',async()=>{
 const f=fixture();const stream=f.opts.stream;let calls=0;
 await assert.rejects(files.generateArtifact({...f.opts,stream:async params=>{if(++calls===2)throw Object.assign(Error('unknown'),{code:'OUTCOME_UNKNOWN',requestId:randomUUID(),state:'FAILED'});return stream(params);}}));
 assert.equal(calls,2);assert.equal(f.pause,null);const r=[...f.disk.values()][0].value;assert.equal(r.state,'blocked');assert.equal(r.groups.filter(x=>x.state==='validated').length,1);
 await assert.rejects(files.generateArtifact(f.opts));assert.equal(f.admitted,1);
});

test('owner loss immediately after persisted dispatch intent invokes no adapter and cannot be resumed',async()=>{
 const f=fixture(),auth=f.opts.protectedResume,authority=auth.checkpointAuthority,cas=authority.compareAndSet;
 authority.compareAndSet=(key,rev,value)=>{const result=cas(key,rev,value);if(value.dispatchState==='intent')f.setCurrent(false);return result;};
 await assert.rejects(files.generateArtifact(f.opts));assert.equal(f.admitted,0);assert.equal(f.pause,null);
 f.setCurrent(true);await assert.rejects(files.generateArtifact(f.opts));assert.equal(f.admitted,0);
});

test('missing demanded native diagram fails before reserving or rendering a file',async()=>{
 const f=fixture();let saves=0;
 const store={...f.opts.store,create:async(...args)=>{saves++;return f.opts.store.create(...args);}};
 await assert.rejects(files.generateArtifact({...f.opts,store,prompt:prompt+' Include a native diagram.'}),e=>e.protectedArtifactBlocked===true&&e.documentReason==='contentQuality'&&!e.publicationPending);
 assert.equal(saves,0);assert.equal([...f.disk.values()][0].value.publication,null);
});

test('actual tool-free gateway attempt UUID and digest are durable before its first HTTP admission; no key reuse',async()=>{
 const f=fixture(),stream=f.opts.stream,keys=[];
 const result=await files.generateArtifact({...f.opts,stream:async params=>{
   const intent=[...f.disk.values()][0].value;
   assert.match(params.idempotencyKey,/^[a-f0-9-]{36}$/);assert.equal(intent.state,'resuming');assert.equal(intent.dispatchState,'intent');assert.equal(intent.attempt.attemptId,params.idempotencyKey);assert.equal(intent.attempt.idempotencyKey,params.idempotencyKey);
   assert.equal(intent.attempt.payloadDigest,require('node:crypto').createHash('sha256').update(JSON.stringify([params.text,params.systemInstruction,params.model])).digest('hex'));
   assert.equal(params.model,'text_fast');assert.deepEqual(params.tools,[]);assert.deepEqual(params.history,[]);assert.equal(params.toolProfile,undefined);assert.equal(params.continuationRetry,false);assert.equal(params.noAmbiguousRetry,true);assert.equal(params.freshRetry,false);
   assert.ok(!keys.includes(params.idempotencyKey));keys.push(params.idempotencyKey);return stream(params);
 }});
 assert.equal(keys.length,2);assert.ok(result.card.id);
});

test('a superficially complete model response with missing or mismatched trusted completion cannot validate or pause',async()=>{
 for(const mode of ['missing','wrong-key','wrong-request','tool']){
  const f=fixture(),stream=f.opts.stream;let calls=0;
  await assert.rejects(files.generateArtifact({...f.opts,stream:async p=>{calls++;const out=await stream(p);
    if(mode==='missing')delete out.verifiedCompletion;
    if(mode==='wrong-key')out.verifiedCompletion={...out.verifiedCompletion,idempotencyKey:randomUUID()};
    if(mode==='wrong-request')out.requestId=randomUUID();
    if(mode==='tool')out.toolCalls=[{name:'unexpected'}];
    return out;
  }}));
  assert.equal(calls,1);assert.equal(f.pause,null);const r=[...f.disk.values()][0].value;assert.equal(r.state,'blocked');assert.equal(r.groups.filter(x=>x.state==='validated').length,0);
 }
});

test('validated original group receipt must bind the admitted UUID, output digest and exact assignment',async()=>{
 const f=fixture();f.setAllow(false);await files.generateArtifact(f.opts);
 const d=f.pause,rec=f.disk.get(d.checkpointKey),group=d.groups[0],receipt=rec.value.receipts[group.groupId];
 assert.match(group.receiptRef,/^[a-f0-9]{64}$/);assert.equal(receipt.attemptId,receipt.idempotencyKey);assert.equal(receipt.groupId,group.groupId);assert.match(receipt.outputDigest,/^[a-f0-9]{64}$/);assert.match(receipt.requestId,/^[a-f0-9-]{36}$/);
 assert.ok(await files.inspectProtectedArtifactResume({...f.opts,...f.opts.protectedResume,descriptor:d}));
 receipt.requestId=randomUUID();assert.equal(await files.inspectProtectedArtifactResume({...f.opts,...f.opts.protectedResume,descriptor:d}),null);assert.equal(f.admitted,1);
});
