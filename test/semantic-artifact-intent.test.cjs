'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {artifactIntentCandidate,parseSemanticIntent,semanticRoute,classifySemanticArtifact}=require('../chat-artifact-semantic-intent');
const indirect='The final deliverable should be a downloadable 8-slide PowerPoint about database indexes. Use diagrams and a readable dark theme.';
const classification={primaryIntent:'create_artifact',artifactType:'pptx',requestedDeliverables:['pptx'],contentRequirements:['Database indexes'],designRequirements:['Dark theme','Editable diagrams'],externalSourceRequirements:'none',estimatedTaskComplexity:'small',requiredTools:['local_artifact'],confidence:'high'};
test('ambiguous indirect deliverable gets a typed semantic plan with no tools and full original user input',async()=>{
 const candidate=artifactIntentCandidate(indirect);assert.ok(candidate.strong);
 let calls=0;const result=await classifySemanticArtifact({prompt:indirect,stream:async p=>{calls++;assert.equal(p.text,indirect);assert.equal(p.responseFormat,'json');assert.deepEqual(p.tools,[]);assert.deepEqual(p.history,[]);assert.equal(p.continuationRetry,true);return {text:JSON.stringify(classification)};},auth:{gatewayUrl:'fixture'}});
 assert.equal(calls,1);assert.deepEqual(result.route.formats,['pptx']);assert.equal(result.route.source,'model');assert.deepEqual(result.route.intent,classification);assert.deepEqual(result.route.deliverables,[{kind:'pptx',role:'primary'}]);
});
test('ordinary education, explicit no-artifact request, and quote-only artifact examples skip semantic creation',()=>{
 assert.equal(artifactIntentCandidate('Explain Streams from files.'),null);
 assert.equal(artifactIntentCandidate('Do not create a downloadable PPTX. Explain the format.'),null);
 assert.equal(artifactIntentCandidate('Explain this example:\n> Create a downloadable PPTX.'),null);
 assert.equal(artifactIntentCandidate('Give me a PDF generator script, code only.'),null);
});
test('model cannot mint an unrequested format, omit required schema fields, invent connector actions or mark a private source as a local file',()=>{
 const candidate=artifactIntentCandidate(indirect);
 for(const invalid of [{...classification,artifactType:'xlsx',requestedDeliverables:['xlsx']},{...classification,requiredTools:['GMAIL_SEND_EMAIL']},{...classification,requiredTools:[]},{...classification,extra:true},null])assert.equal(parseSemanticIntent(JSON.stringify(invalid),candidate),null);
 const privatePlan={...classification,externalSourceRequirements:'private'};assert.ok(semanticRoute(privatePlan,indirect,candidate).error);
 const deceptive=indirect+' using my uploaded files';assert.ok(semanticRoute(classification,deceptive,artifactIntentCandidate(deceptive)).error);
 const explicit='I need a downloadable PowerPoint. Retrieve the official guide at https://spring.io/guides/gs/rest-service.';
 const source=semanticRoute(classification,explicit,artifactIntentCandidate(explicit));assert.equal(source.source,'web');assert.deepEqual(source.research.explicitUrls,['https://spring.io/guides/gs/rest-service/']);
});
test('classifier failure or ambiguous result never silently produces chat notes for a clearly requested file',async()=>{
 for(const stream of [async()=>({text:'not json'}),async()=>{throw Error('timeout')},async()=>({text:JSON.stringify({...classification,confidence:'low'})})]){
  const result=await classifySemanticArtifact({prompt:indirect,stream,auth:{}});assert.ok(result.route.error);assert.deepEqual(result.route.formats,[]);
 }
 const ask='How can I create a PPTX with JavaScript?';const chat={...classification,primaryIntent:'write_code',artifactType:'none',requestedDeliverables:[],requiredTools:['none']};
 const result=await classifySemanticArtifact({prompt:ask,stream:async()=>({text:JSON.stringify(chat)}),auth:{}});assert.equal(result.route,null);
});
