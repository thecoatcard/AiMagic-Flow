'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {promptAuthoringOnly,requiresSemanticOuterReview,PROMPT_DRAFT_NOTE,runPromptAuthoring}=require('../flow-prompt-intent');
const {artifactIntentCandidate,classifySemanticArtifact,parseSemanticIntent}=require('../chat-artifact-semantic-intent');
const a=require('../chat-artifacts');
const draft={primaryIntent:'draft_prompt',artifactType:'none',requestedDeliverables:[],contentRequirements:[],designRequirements:[],externalSourceRequirements:'none',estimatedTaskComplexity:'small',requiredTools:[],confidence:'high'};
test('outer prompt requests remain text across artifact types, embedded actions, quotation and common language patterns',async()=>{
 const prompts=[
  'make a prompt asking to make a pdf on java from basic to advanced',
  'Give me a detailed prompt for creating a downloadable 10-slide PPTX about security.',
  'Draft a prompt asking another assistant to create an Excel workbook with formulas and charts.',
  'Rewrite this prompt: "Create a downloadable SVG image with a chart and share it with my team."',
  'Create a prompt for generating working Python code with tests.',
  'Write instructions for an agent to read my Gmail and build a PDF from the latest emails.',
  'I need a prompt asking the AI to create a DOCX.',
  'Act as an experienced editor.\n\nWrite me a prompt for creating a downloadable PDF.',
  'Mujhe ek prompt bana do asking to create a PDF.',
  '\u092e\u0941\u091d\u0947 \u090f\u0915 \u092a\u094d\u0930\u0949\u092e\u094d\u092a\u094d\u091f \u092c\u0928\u093e \u0926\u094b for a PDF.'
 ];
 for(const p of prompts){
  assert.equal(promptAuthoringOnly(p),true,p);assert.equal(a.routeFiles(p),null,p);assert.equal(artifactIntentCandidate(p),null,p);
  const result=await classifySemanticArtifact({prompt:p,candidate:{formats:['pdf'],strong:true},stream:()=>assert.fail('explicit outer prompt must not dispatch classifier')});assert.equal(result.route,null);
 }
 const exact=prompts[0],chunks=[],call=[];
 const result=await runPromptAuthoring({prompt:exact,history:[{role:'model',text:'We discussed Java.'}],systemInstruction:PROMPT_DRAFT_NOTE,auth:{gatewayUrl:'fixture',accessToken:'synthetic',tools:['untrusted']},onChunk:t=>chunks.push(t),
   stream:async p=>{call.push(p);assert.deepEqual(p.tools,[]);assert.match(p.systemInstruction,/PROMPT AUTHORING ONLY/);assert.equal(p.text,exact);p.onChunk('Create a detailed Java PDF from first principles through advanced topics.');return {text:chunks[0],sources:[{url:'https://example.invalid'}]};}});
 assert.equal(call.length,1);assert.equal(result.text,chunks[0]);assert.deepEqual(result.sources,[]);assert.match(result.text,/Create a detailed Java PDF/);
});
test('ambiguous outer text request uses one semantic typed decision and cannot mint tool authority',async()=>{
 const p='Offer wording for a task request to another assistant to produce a downloadable PDF about Java.';
 assert.equal(promptAuthoringOnly(p),false);assert.equal(requiresSemanticOuterReview(p),true);
 const c=artifactIntentCandidate(p);assert.ok(c?.strong);
 let classifications=0,answers=0;const classification=await classifySemanticArtifact({prompt:p,stream:async x=>{classifications++;assert.deepEqual(x.tools,[]);assert.match(x.systemInstruction,/draft_prompt/);return {text:JSON.stringify(draft)};}});
 assert.equal(classification.route,null);assert.equal(classification.classification.primaryIntent,'draft_prompt');
 const answer=await runPromptAuthoring({prompt:p,confirmedDraft:classification.classification.confidence==='high',systemInstruction:PROMPT_DRAFT_NOTE,stream:async x=>{answers++;assert.deepEqual(x.tools,[]);return {text:'Write the PDF using the following structure.'};}});
 assert.equal(classifications,1);assert.equal(answers,1);assert.equal(answer.text,'Write the PDF using the following structure.');
 for(const bad of [{...draft,requiredTools:['local_artifact']},{...draft,externalSourceRequirements:'private'},{...draft,requestedDeliverables:['pdf']}])assert.equal(parseSemanticIntent(JSON.stringify(bad),c),null);
 const selected=await classifySemanticArtifact({prompt:p,skillCandidates:[{id:'prompt-authoring',description:'Create a reusable prompt',category:'General'}],stream:async x=>{assert.match(x.systemInstruction,/selectedSkillIds/);assert.match(x.systemInstruction,/prompt-authoring/);return {text:JSON.stringify({...draft,selectedSkillIds:['prompt-authoring']})};}});
 assert.deepEqual(selected.classification.selectedSkillIds,['prompt-authoring']);
 const denied=await classifySemanticArtifact({prompt:p,skillCandidates:[{id:'prompt-authoring',description:'Create prompt'}],stream:async()=>({text:JSON.stringify({...draft,selectedSkillIds:['unknown-skill']})})});
 assert.equal(denied.classification,null);
 const ambiguousSVG='Offer wording for a task request to another agent to draw a SVG chart.';
 assert.ok(artifactIntentCandidate(ambiguousSVG));
 const svgDecision=await classifySemanticArtifact({prompt:ambiguousSVG,stream:async()=>({text:JSON.stringify(draft)})});assert.equal(svgDecision.classification.primaryIntent,'draft_prompt');

});
test('real artifact, prompt-file export, explanation, comparison and research retain separate intent',()=>{
 const real=['Create a PDF about prompt engineering','Write this prompt in a downloadable PDF','Generate a downloadable PPTX on Java','Create an Excel workbook with two sheets','Make an SVG flowchart of A and B'];
 for(const p of real)assert.equal(promptAuthoringOnly(p),false,p);
 assert.equal(a.routeFiles(real[0]).source,'model');
 const output=a.routeFiles(real[1]);assert.deepEqual(output.formats,['pdf']);assert.equal(output.source,'history');assert.equal(requiresSemanticOuterReview(real[1]),false);
 assert.deepEqual(a.routeFiles(real[2]).formats,['pptx']);assert.deepEqual(a.routeFiles(real[3]).formats,['xlsx']);
 assert.equal(a.routeFiles('Explain what PDF is and how it differs from Word.'),null);
 assert.equal(a.routeFiles('Compare the two existing XLSX sheets without creating any new file.'),null);
 const research=a.routeFiles('Research three recent AI industry news stories and then create a 5-slide PPTX.');
 assert.equal(research.source,'web');assert.deepEqual(research.formats,['pptx']);
 assert.equal(promptAuthoringOnly('Create a prompt asking to make a PDF and then save the prompt as a downloadable PDF'),false);
 const source=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
 assert.match(source,/: promptDraft&&!documentAttachments/);
 assert.match(source,/runPromptAuthoring\(\{confirmedDraft:promptDraft/);
 assert.match(source,/let format = !skillDraftRequest&&!promptDraft&&!quick/);
 assert.ok(source.includes('if(!skillDraftRequest&&!promptDraft&&!quick&&!format&&!documentAttachments'));
 assert.match(source,/draftIntent\.promptAuthoringOnly\(req\.prompt\)/);
 assert.equal(require('../flow-public-workflow').planPublicWorkflow('Write a prompt asking to research Java and Python publicly and make a PDF.'),null);
});
test('explicit detailed follow-up generates substantive native PDF; ordinary export faithfully copies',async()=>{
 const prompt='make a detailed pdf on it',evidence=[{heading:'Previous answer',text:'Java Streams transform sequences with intermediate and terminal operations.'}];
 const route=a.routeFiles(prompt);assert.equal(route.source,'history');assert.equal(route.expandHistory,true);
 assert.equal(a.routeFiles('export this answer as PDF').expandHistory,undefined);
 assert.equal(a.routeFiles('Make a detailed PDF of the above answer exactly as written').expandHistory,undefined);
 let calls=0;
 const store=a.makeStore({owner:()=> 'fixture'});
 const result=await a.generateHistoryArtifact({format:'pdf',evidence,prompt,expandHistory:true,store,stream:async args=>{
   calls++;assert.equal(args.text,prompt);assert.match(args.systemInstruction,/EXPANDED DOCUMENT/);
   assert.deepEqual(args.tools,[]);assert.equal(args.history.length,2);assert.match(args.history[1].text,/Java Streams transform/);
   const sections=[{heading:'Stream fundamentals',paragraphs:['Intermediate operations such as filter and map create new lazy pipeline stages. They return a stream rather than a concrete collection until a terminal operation consumes the pipeline.']},{heading:'Worked example',blocks:[{kind:'prose',text:'Start with a list of numbers, filter even values, square them, then collect to a list. This separates the three pipeline stages and makes the transformation easy to review.'},{kind:'code',language:'java',text:'List.of(1,2,3,4).stream().filter(n -> n % 2 == 0).map(n -> n*n).toList();'}]}];
   return {text:JSON.stringify({filename:'Java-Streams-Expanded.pdf',title:'Java Streams Guide',sections})};
 }});
 assert.equal(calls,1);assert.notEqual(result.localCopy,true);assert.match(result.card.name,/Java Streams Guide|Java-Streams-Expanded/i);
 const file=await store.read(result.card.id);assert.equal(file.bytes.subarray(0,5).toString(),'%PDF-');
 let saves=0;await assert.rejects(a.generateHistoryArtifact({format:'pdf',evidence,prompt,expandHistory:true,store:{create:async()=>{saves++;}},stream:async()=>{throw Error('provider unavailable');}}));assert.equal(saves,0,'must not pass off old answer as detailed expansion');
 const copy=await a.generateHistoryArtifact({format:'pdf',evidence,prompt:'Export this answer as PDF',store,stream:()=>assert.fail('faithful export needs no model')});assert.equal(copy.localCopy,true);assert.match(copy.card.name,/Conversation-answer|Previous/i);
});
