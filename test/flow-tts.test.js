'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReadAloud}=require('../flow-read-aloud');
const {progressPhrase,synthesizeProgress,wavToPcm}=require('../flow-progress-policy');
function wav(payload){
 const b=Buffer.alloc(44+payload.length);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
 b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);
 b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(payload.length,40);payload.copy(b,44);return b;
}
test('natural progress TTS uses fixed phrases, strips WAV header and never falls back when successful',async()=>{
 const pcm=Buffer.from([0,1,0,2]);let calls=0,fallback=0;
 const phrase=progressPhrase('Searching the web');
 const result=await synthesizeProgress(phrase,null,{gateway:async(text,signal)=>{calls++;assert.equal(text,phrase);assert.ok(signal instanceof AbortSignal);return wav(pcm);},local:async()=>{fallback++;}});
 assert.deepEqual(result,pcm);assert.equal(calls,1);assert.equal(fallback,0);
 assert.equal(await synthesizeProgress('PRIVATE content',null,{gateway:async()=>{calls++;}}),null);assert.equal(calls,1);
});
test('rejects malformed audio and never uses local speech even when the backend fails',async()=>{
 const clip=wav(Buffer.from([1,2]));clip.writeUInt32LE(16000,24);assert.equal(wavToPcm(clip),null);assert.equal(wavToPcm(Buffer.alloc(65)),null);
 const phrase=progressPhrase('Searching the web'),fallback=Buffer.from([2,3]);let calls=0;
 assert.equal(await synthesizeProgress(phrase,null,{gateway:async()=>clip,local:async()=>{calls++;return fallback;}}),null);
 const ctl=new AbortController();
 assert.equal(await synthesizeProgress(phrase,ctl.signal,{gateway:async()=>{ctl.abort();return wav(fallback)},local:async()=>{calls++;}}),null);
 assert.equal(calls,0);
});
test('main and Quick Ask share one playback owner; stale completion and wrong owner stop cannot interrupt current read',()=>{
 const callbacks=[],ended=[],calls=[];let live=false;
 const engine={speakQuickAskAnswer:(text,cb)=>{calls.push(text);callbacks.push(cb);return true;},stopQuickAskSpeech:()=>calls.push('stop')};
 const read=createReadAloud({getEngine:()=>engine,liveActive:()=>live});
 assert.equal(read.start('chat','First reply',()=>ended.push('chat')),true);
 assert.equal(read.start('quick-ask','Second reply',()=>ended.push('qa')),true);
 assert.deepEqual(calls,['First reply','stop','Second reply']);assert.deepEqual(ended,['chat']);
 callbacks[0]();assert.deepEqual(ended,['chat']);assert.equal(read.stop('chat'),false);
 callbacks[1]();assert.deepEqual(ended,['chat','qa']);
 live=true;assert.equal(read.start('chat','During call'),false);assert.equal(calls.length,3);
 live=false;assert.equal(read.start('chat','Before voice',()=>ended.push('third')),true);read.stop();callbacks[2]();assert.deepEqual(ended,['chat','qa','third']);
});

test('backend speech failure reaches the active view but stale callbacks are ignored',()=>{
 const callbacks=[],ended=[];
 const read=createReadAloud({getEngine:()=>({speakQuickAskAnswer:(_t,done)=>{callbacks.push(done);return true;},stopQuickAskSpeech(){}})});
 read.start('chat','First',error=>ended.push(['first',error]));
 read.start('quick-ask','Second',error=>ended.push(['second',error]));
 callbacks[0]('unavailable');callbacks[1]('unavailable');callbacks[1]('unavailable');
 assert.deepEqual(ended,[['first',undefined],['second','unavailable']]);
});