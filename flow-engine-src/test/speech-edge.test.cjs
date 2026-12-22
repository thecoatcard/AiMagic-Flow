'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {load}=require('../test-support/load.cjs');
const {splitForSpeech}=load('src/desktop/speech.ts');
test('punctuation-only and leading punctuation responses do not become empty or lose text',()=>{
 assert.deepEqual(splitForSpeech('...?!'),['...?!']);
 assert.deepEqual(splitForSpeech('...Hello!'),['...Hello!']);
});
test('long non-ASCII text is bounded, avoids splitting a surrogate pair and preserves data',()=>{
 const line='a'.repeat(1199)+'😀'+'b'.repeat(2300);
 const chunks=splitForSpeech(line);
 assert.ok(chunks.length>1&&chunks.every(x=>x.length<=1200));
 assert.equal(chunks.join(''),line);
 assert.ok(chunks.every(x=>!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(x)));
});


test('scoped speech cancellation reports exactly one completion and does not stop another view', {skip:process.platform!=='win32'},async()=>{
 const {speak,stopSpeaking,setSynthesizer}=load('src/desktop/speech.ts'),events=[],requests=[];
 setSynthesizer((text,signal)=>new Promise(resolve=>requests.push({text,signal,resolve})));
 assert.equal(speak('first reply',()=>events.push('first'),'answer-window'),true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.length,1);
 assert.equal(speak('second reply',()=>events.push('second'),'shared'),true);
 assert.equal(requests[0].signal.aborted,true);
 assert.deepEqual(events,['first']);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.length,2);
 stopSpeaking('answer-window');
 assert.equal(requests[1].signal.aborted,false);
 stopSpeaking();
 assert.equal(requests[1].signal.aborted,true);assert.deepEqual(events,['first','second']);
 requests.forEach(r=>r.resolve(Buffer.alloc(4)));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(events,['first','second']);
});
test('cancel before first synthesis dispatch avoids even starting a gateway call',{skip:process.platform!=='win32'},async()=>{
 const {speak,stopSpeaking,setSynthesizer}=load('src/desktop/speech.ts');let requests=0,ended=0;
 setSynthesizer(()=>{requests++;return Promise.resolve(Buffer.alloc(4));});
 speak('cancel me',()=>ended++,'shared');stopSpeaking('shared');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests,0);assert.equal(ended,1);
});

test('backend TTS failure reports unavailable once and never synthesizes locally',{skip:process.platform!=='win32'},async()=>{
 const {speak,stopSpeaking,setSynthesizer}=load('src/desktop/speech.ts'),events=[];
 setSynthesizer(async()=>{throw new Error('fixture backend outage');});
 assert.equal(speak('Read on backend',error=>events.push(error),'shared'),true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(events,['unavailable']);
 stopSpeaking();assert.deepEqual(events,['unavailable']);
 setSynthesizer(null);assert.equal(speak('No backend',()=>events.push('unexpected')),false);
 assert.deepEqual(events,['unavailable']);
});