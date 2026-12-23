const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const a=require('../chat-artifacts');
const {CHAT_LIMITS}=require('../gateway-client');
const prompt='Give downloadable pdf of above explanation.';
const code='\u0060\u0060\u0060java\npublic class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello");\n    }\n}\n// # this is code, not a heading\n\u0060\u0060\u0060';
const explanation='## Core Java\nA JVM executes bytecode.\n\n'+code+'\n\n## Hindi and Unicode\n\u0928\u092e\u0938\u094d\u0924\u0947 \u2192 \u{1F680}\n\n## Collections\n'+Array.from({length:125},(_,i)=>'SECTION-'+String(i).padStart(3,'0')+' '+('Java collections, generics, and JVM bytecode. '.repeat(12))).join('\n\n')+'\n\nFinal marker JAVA-END-123.';
const history=[{role:'user',text:'Explain Java.'},{role:'model',text:explanation},{role:'model',text:'Could not complete the export. Check source access or try again.'}];
const evidence=a.historyArtifactEvidence(history);
test('exact Test2 prompt and prior explanation synonyms route local, while explicit summary and deck remain transformations',()=>{
  for(const p of [prompt,'Give me a downloadable PDF of the above explanation','Export the previous reply as PDF','give downloadable pdf','give downloadable docx']){
    const r=a.routeFiles(p);assert.equal(r.source,'history',p);assert.equal(r.synthesize,undefined,p);
  }
  assert.equal(a.routeFiles('Summarize the previous explanation as PDF').synthesize,true);
  assert.equal(a.routeFiles('give downloadable ppt').synthesize,true);
  assert.equal(a.routeFiles('Make a PDF explaining Java').source,'model');
  assert.equal(evidence.length,1);assert.equal(evidence[0].text,explanation);
});
test('complete long prior answer renders an actual PDF locally with no model, retaining markdown headings and code',async()=>{
  assert.ok(Buffer.byteLength(explanation)>CHAT_LIMITS.text);
  const store=a.makeStore({owner:()=> 'fixture'});
  const result=await a.generateHistoryArtifact({format:'pdf',evidence,prompt,store,stream:async()=>{throw Error('must not call model')}});
  assert.equal(result.localCopy,true);assert.equal(result.fallbackReason,undefined);
  const file=await store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
  const plan=a.historyExportPlan('pdf',evidence);
  const contents=plan.sections.flatMap(s=>[s.heading,...s.paragraphs]).join('\n');
  assert.ok(plan.sections.some(s=>s.heading==='Core Java'));
  assert.ok(plan.sections.some(s=>s.heading==='Hindi and Unicode'));
  assert.ok(contents.includes(code));assert.ok(contents.includes('Final marker JAVA-END-123.'));
  for(let i=0;i<125;i++)assert.ok(contents.includes('SECTION-'+String(i).padStart(3,'0')));
  if(process.env.FLOW_HISTORY_PDF_FIXTURE)await fs.writeFile(process.env.FLOW_HISTORY_PDF_FIXTURE,file.bytes);
});
test('prior answer transform planning failure falls back to intact local copy and labels reason',async()=>{
  let calls=0,created;
  const small=[{heading:'Previous answer',text:'## Java\n'+code+'\nOriginal marker.'}];
  const result=await a.generateHistoryArtifact({format:'pdf',evidence:small,prompt:'Summarize above explanation as PDF',synthesize:true,
    store:{create:async raw=>{created=a.parsePlan(raw,'pdf');return{id:'ok',name:'Conversation-answer.pdf'};}},
    stream:async()=>{calls++;throw Object.assign(Error('backend detail'),{code:'GATEWAY_ERROR'});}});
  assert.equal(calls,1);assert.equal(result.fallbackReason,'FLOW_ARTIFACT_GATEWAY_FAILED');
  assert.equal(result.localCopy,true);assert.match(JSON.stringify(created),/Original marker/);
  const controller=new AbortController();let saves=0;
  assert.equal(await a.generateHistoryArtifact({format:'pdf',evidence:small,prompt,synthesize:true,signal:controller.signal,
    store:{create:async()=>{saves++;}},stream:async()=>{controller.abort();throw Error('aborted')},}),null);
  assert.equal(saves,0);
});
test('each model planner retries exactly once after explicit provider interruption, with JSON response format and no tools',async()=>{
  const plan=JSON.stringify({filename:'Fixture.pdf',title:'Java',sections:[{heading:'Facts',paragraphs:['Bytecode [S1]']}]});
  for(const fn of [a.generateArtifact,a.generateEvidenceArtifact]){
    let calls=0,saves=0;
    const base={format:'pdf',prompt,evidence:[{heading:'Source',text:'Bytecode'}],store:{create:async raw=>{saves++;a.parsePlan(raw,'pdf');return{id:'ok'}}}};
    const result=await fn({...base,stream:async args=>{
      calls++;assert.equal(args.responseFormat,'json');assert.deepEqual(args.tools,[]);
      if(calls===1)throw Object.assign(Error('partial'),{code:'PROVIDER_INTERRUPTED'});
      assert.match(args.systemInstruction,/RECOVERY/);return{text:plan};
    }});
    assert.equal(result.card.id,'ok');assert.equal(calls,2);assert.equal(saves,1);
    for(const [error,expected,n] of [
      [{code:'PROVIDER_INTERRUPTED'},'FLOW_ARTIFACT_GATEWAY_INTERRUPTED',2],
      [{code:'OUTCOME_UNKNOWN'},'FLOW_ARTIFACT_GATEWAY_FAILED',1],
      [{status:401},'FLOW_ARTIFACT_GATEWAY_AUTH',1],
      [{status:429},'FLOW_ARTIFACT_GATEWAY_QUOTA',1]
    ]){
      calls=0;saves=0;
      await assert.rejects(fn({...base,stream:async()=>{calls++;throw Object.assign(Error('fixture'),error)}}),{code:expected});
      assert.equal(calls,n);assert.equal(saves,0);
    }
  }
});
