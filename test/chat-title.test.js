const test=require('node:test');const assert=require('node:assert/strict');
const {context,fallback,substantive,validate,explicitArtifactTitle,recoverSavedTitle,createGenerator}=require('../chat-title');const {generateFlow,FLOW_OPERATIONS}=require('../gateway-client');
test('short redacted title context and strict descriptive title output',()=>{
 assert.equal(fallback('As a frontend design expert, please create a beautiful modern portfolio website with responsive navigation'),'Beautiful modern portfolio website');
 const data=context('Read email for alice@example.com from https://example.com/token?x=123456; explain CSS.');assert.doesNotMatch(data,/alice|example.com|123456/);assert.equal(context('My password is xyz'),'');assert.doesNotMatch(context('Summarize this email:\n\n'+('Private actual body content. '.repeat(6))),/Private actual body/);assert.doesNotMatch(context('Summarize \"Private quote\"'),/Private quote/);assert.equal(fallback('My password is xyz'),'Private request');
 assert.equal(substantive('Hello!'),false);assert.equal(substantive('Explain Java'),true);assert.equal(fallback('Hello!'),'New conversation');assert.equal(fallback('Explain Java and System Design'),'Java and System Design');
 assert.equal(validate('Responsive Storefront Design','Design a responsive storefront'),'Responsive Storefront Design');for(const bad of ["John's Storefront",'Quantum Mechanics','<script>','Title: Foo','Two\nlines','alice@example.com','Fix release 99','A'.repeat(57),'a b c d e f g h i'])assert.equal(validate(bad,'Design a storefront'),'',bad);
});
test('named and unnamed artifact titles remain semantic without leaking quoted contents or page-count wrappers',()=>{
 const guide='Create a downloadable 8-10 page PDF titled \u201cSoftware Testing Study Guide\u201d. Write substantive notes, and include examples.';
 const original='Downloadable 8-10 page PDF titled [quoted';
 assert.equal(explicitArtifactTitle(guide),'Software Testing Study Guide');
 assert.equal(fallback(guide),'Software Testing Study Guide');
 assert.doesNotMatch(context(guide),/Software Testing Study Guide/);
 assert.equal(recoverSavedTitle(original,'fallback',guide),'Software Testing Study Guide');
 assert.equal(recoverSavedTitle(original,'requested',guide),'Software Testing Study Guide');
 assert.equal(recoverSavedTitle('My manual title','fallback',guide),'My manual title');
 assert.equal(recoverSavedTitle('My [quoted text] title','fallback',guide),'My [quoted text] title');
 assert.equal(recoverSavedTitle('Generated title','generated',()=>{throw Error('must not scan history')}),'Generated title');
 assert.equal(recoverSavedTitle(original,'generated',guide),original);
 assert.equal(fallback('Create a downloadable PDF of detailed Java study notes, covering core Java, OOP and collections.'),'Detailed Java study notes');
 assert.equal(fallback('Create a 5-slide editable PPTX on Java basics'),'Java basics');
 assert.equal(fallback('Create an editable PPTX with 5 slides about Java basics'),'Java basics');
 assert.equal(fallback('Create a PDF titled "alice@example.invalid"'),'PDF document');
 assert.equal(fallback('Create a PDF titled "API key"'),'Private request');
 assert.equal(fallback("Create a PDF titled 'Private Study Notes'"),'Private Study Notes');
 assert.doesNotMatch(context("Create a PDF titled 'Private Study Notes'"),/Private Study Notes/);
 assert.equal(fallback('Create a PDF titled `Local Document Heading`'),'Local Document Heading');
 assert.doesNotMatch(context('Create a PDF titled `Local Document Heading`'),/Local Document Heading/);
 assert.equal(explicitArtifactTitle('Summarize a document titled "Private Quote"'),'');
 assert.doesNotMatch(fallback('Summarize "Private Quote"'),/\[quoted|Private Quote/);
 assert.equal(validate('Downloadable 8-10 Page PDF',context(guide)),'');
 assert.equal(validate('Create a PPTX',context('Create a PPTX for Java Basics')),'');
 assert.equal(validate('Java Basics Slides',context('Create a PPTX for Java Basics')),'Java Basics Slides');
});
test('single bounded generator rejects stale scopes, cancellation and repeated concurrent work',async()=>{
 let scope=1,resolve,calls=[];const g=createGenerator({getScope:()=>scope,generate:p=>{calls.push(p);return new Promise(r=>resolve=r)},timeoutMs:100});
 let one=g.request('Create a storefront for alice@example.com');await Promise.resolve();assert.equal(calls.length,1);assert.deepEqual(calls[0].tools,[]);assert.doesNotMatch(calls[0].text,/alice/);assert.equal(await g.request('Other request'),null);scope=2;resolve({text:'Storefront Design'});assert.equal(await one,null);
 one=g.request('Create a storefront');await Promise.resolve();g.cancel();assert.equal(await one,null);resolve({text:'Late Title'});
 one=g.request('Create a storefront');await Promise.resolve();resolve({text:'Storefront Design'});assert.equal(await one,'Storefront Design');assert.equal(await g.request('my access token ABC'),null);assert.equal(calls.length,3);
});
test('title timeout returns fallback without a repeated provider call',async()=>{
 let calls=0;const g=createGenerator({getScope:()=>1,timeoutMs:10,generate:()=>{calls++;return new Promise(()=>{})}});const wait=setTimeout(()=>{},50);assert.equal(await g.request('Create a design'),null);clearTimeout(wait);assert.equal(calls,1);
});
test('existing short gateway generate can disable transport retries',async()=>{
 let calls=0;await assert.rejects(generateFlow({gatewayUrl:'https://fixture.invalid',accessToken:'fixture',operation:FLOW_OPERATIONS.SOLVE,text:'A title',tools:[],retry:false,idempotencyKey:'title-test-12345678',fetchImpl:async(_url,req)=>{calls++;const body=JSON.parse(req.body);assert.equal(body.operation,'flow_solve');assert.equal(body.model,'text_fast');assert.deepEqual(body.tools,[]);return new Response(JSON.stringify({error:'Unavailable',code:'TEST_UNAVAILABLE'}),{status:503,headers:{'content-type':'application/json'}})}}));assert.equal(calls,1);
});
test('low-priority title canceled before dispatch on foreground request or account change',async()=>{
 let scope=1,calls=0;const g=createGenerator({getScope:()=>scope,idleDelayMs:25,generate:async()=>{calls++;return {text:'Java Roadmap'}}});
 const keep=setTimeout(()=>{},150);
 let one=g.request('Create a Java Roadmap');g.cancel();assert.equal(await one,null);await new Promise(r=>setTimeout(r,35));assert.equal(calls,0);
 one=g.request('Create a Java Roadmap');scope=2;assert.equal(await one,null);assert.equal(calls,0);
 one=g.request('Create a Java Roadmap');assert.equal(await one,'Java Roadmap');assert.equal(calls,1);
 clearTimeout(keep);
});


test('only proven pre-dispatch deferral is differentiated for the renderer; dispatched failure is terminal',async()=>{
 let available=false,scope=1,calls=0,fail=false,resolveProvider;
 const g=createGenerator({getScope:()=>scope,isAvailable:()=>available,idleDelayMs:10,generate:()=>{calls++;if(fail)throw Error('provider failure');return new Promise(resolve=>resolveProvider=resolve);}});
 const keep=setTimeout(()=>{},100);
 assert.deepEqual(await g.request('Create a Java roadmap',{reportDeferral:true}),{status:'deferred'});assert.equal(calls,0);
 available=true;
 const one=g.request('Create a Java roadmap',{reportDeferral:true});g.cancel();assert.deepEqual(await one,{status:'deferred'});assert.equal(calls,0);
 const stale=g.request('Create a Java roadmap',{reportDeferral:true});scope++;assert.equal(await stale,null);assert.equal(calls,0);
 fail=true;assert.equal(await g.request('Create a Java roadmap',{reportDeferral:true}),null);assert.equal(calls,1);
 fail=false;const started=g.request('Create a Java roadmap',{reportDeferral:true});while(!resolveProvider)await new Promise(r=>setTimeout(r,2));g.cancel();assert.equal(await started,null);assert.equal(calls,2);resolveProvider({text:'Java Roadmap'});
 clearTimeout(keep);
});

test('retrieval and research titles identify the deliverable and reject leading fragments',()=>{
 const mail='Look for my five most recent job application confirmation emails in Gmail. Compare them with the Job Application Tracker spreadsheet and create a downloadable PDF summary.';
 const news='Research three recent, genuinely relevant AI industry stories and create a five-slide PPTX';
 assert.equal(fallback(mail),'Job application comparison');
 assert.equal(fallback(news),'AI industry briefing');
 assert.equal(validate('Research three recent, genuinely relevant AI',news),'');
 assert.equal(validate('Look for my five most recent',mail),'');
 assert.equal(fallback('Find the latest sales reports and summarize them'),'Sales reports summary');
});
test('title retry requires a proven typed pre-admission receipt, not an HTTP proxy status',async()=>{
 let requestId,preAdmissionStarting=false;
 const g=createGenerator({getScope:()=>1,generate:async()=>{throw Object.assign(Error(),{status:503,requestId,preAdmissionStarting});}});
 assert.equal(await g.request('Explain concurrency',{reportDeferral:true}),null);
 preAdmissionStarting=true;assert.deepEqual(await g.request('Explain concurrency',{reportDeferral:true}),{status:'deferred'});
 requestId='allocated';assert.equal(await g.request('Explain concurrency',{reportDeferral:true}),null);
});
