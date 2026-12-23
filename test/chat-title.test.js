const test=require('node:test');const assert=require('node:assert/strict');
const {context,fallback,substantive,validate,createGenerator}=require('../chat-title');const {generateFlow,FLOW_OPERATIONS}=require('../gateway-client');
test('short redacted title context and strict descriptive title output',()=>{
 assert.equal(fallback('As a frontend design expert, please create a beautiful modern portfolio website with responsive navigation'),'Beautiful modern portfolio website');
 const data=context('Read email for alice@example.com from https://example.com/token?x=123456; explain CSS.');assert.doesNotMatch(data,/alice|example.com|123456/);assert.equal(context('My password is xyz'),'');assert.doesNotMatch(context('Summarize this email:\n\n'+('Private actual body content. '.repeat(6))),/Private actual body/);assert.doesNotMatch(context('Summarize \"Private quote\"'),/Private quote/);assert.equal(fallback('My password is xyz'),'Private request');
 assert.equal(substantive('Hello!'),false);assert.equal(substantive('Explain Java'),true);assert.equal(fallback('Hello!'),'New conversation');assert.equal(fallback('Explain Java and System Design'),'Java and System Design');
 assert.equal(validate('Responsive Storefront Design','Design a responsive storefront'),'Responsive Storefront Design');for(const bad of ["John's Storefront",'Quantum Mechanics','<script>','Title: Foo','Two\nlines','alice@example.com','Fix release 99','A'.repeat(57),'a b c d e f g h i'])assert.equal(validate(bad,'Design a storefront'),'',bad);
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
