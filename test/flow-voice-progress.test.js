'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveVoice } = require('../flow-live-voice');
const { progressPhrase, FOLLOWUP_RESEARCH_NOTE, synthesizeProgress } = require('../flow-progress-policy');
const drain = async () => { for (let i=0;i<8;i++) await new Promise(r=>setImmediate(r)); };

function fixture() {
  let now = 0, pending = 1, hooks, seq = 0, release;
  const timers = new Map(), events = [], playback = [], synthesis = [];
  const voice = createLiveVoice({
    connect: async (h) => { hooks=h; return { close(){}, sendAudio(){}, sendAudioEnd(){}, ping(){}, sendToolResult(){}, sendText(){} }; },
    delegate: { begin(){}, endAll(){pending=0}, pendingCount:()=>pending, awaitingReview:()=>0, cancelReviews(){}, cancelCall(){}, call:()=>new Promise(r=>{release=r}) },
    audio: { start:async()=>({ok:true}),stop:async()=>{},play:(bytes)=>playback.push(['play',Buffer.from(bytes)]),flush:()=>playback.push(['flush']),setMuted(){} },
    synthesizeProgress: (phrase,signal)=>new Promise(resolve=>synthesis.push({phrase,signal,resolve})),
    emit:(event)=>events.push(event), newChatId:()=> 'voice-test',
    now:()=>now, progressDelayMs:10, progressIntervalMs:100,
    setTimeout:(fn,delay)=>{ const id=++seq; timers.set(id,{fn,at:now+delay}); return id; },
    clearTimeout:id=>timers.delete(id),
  });
  return {
    voice, events, playback, synthesis, get hooks(){return hooks;},
    complete(){pending=0;release?.({outcome:'answered'});},
    advance(ms){now+=ms;for(const [id,t] of [...timers]){if(t.at<=now){timers.delete(id);t.fn()}}},
  };
}

test('fixed actual progress becomes offline PCM without generating a model/user turn; no overlap with gateway audio',async()=>{
  const h=fixture(); await h.voice.start();
  h.voice.reportProgress('voice-test','Searching the web');
  h.advance(10); await drain();
  assert.equal(h.synthesis.length,1);
  assert.equal(h.synthesis[0].phrase,'I am searching the web.');
  h.synthesis[0].resolve(Buffer.from([1,2,3,4])); await drain();
  assert.deepEqual(h.playback,[['play',Buffer.from([1,2,3,4])]]);
  assert.equal(h.voice.snapshot().state,'speaking');
  h.hooks.onAudio(Buffer.from([9,10]));
  assert.deepEqual(h.playback.slice(-2),[['flush'],['play',Buffer.from([9,10])]]);
  h.voice.onPlaybackIdle();
  await h.voice.end();
});

test('barge-in, end and tool cancellation abandon pending speech and never play a stale synthesis',async()=>{
  const h=fixture(); await h.voice.start();
  h.voice.reportProgress('voice-test','Preparing a connected-app action'); h.advance(10); await drain();
  const first=h.synthesis[0];
  h.hooks.onTranscript({role:'input',text:'Wait',final:true});
  assert.equal(first.signal.aborted,true);
  first.resolve(Buffer.from([1,2])); await drain();
  assert.equal(h.playback.filter(e=>e[0]==='play').length,0);
  h.advance(24000); await drain(); const second=h.synthesis[1]; assert.ok(second);
  h.hooks.onToolCancel({call_ids:['one']}); assert.equal(second.signal.aborted,true);
  second.resolve(Buffer.from([1,2])); await drain();
  h.voice.reportProgress('voice-test','Writing the response');h.advance(100);await drain();
  const third=h.synthesis[2];assert.ok(third);
  await h.voice.end();
  assert.equal(third.signal.aborted,true);
  third.resolve(Buffer.from([1,2]));await drain();
  assert.equal(h.playback.filter(e=>e[0]==='play').length,0);
});

test('muting the microphone preserves spoken updates, no unknown or private progress phrase can be spoken',async()=>{
  const h=fixture(); await h.voice.start();
  assert.equal(h.voice.setMuted(true),true);
  h.voice.reportProgress('voice-test','Email body: private secret');
  h.voice.reportProgress('other-chat','Searching the web');
  h.advance(500);await drain();
  assert.equal(h.synthesis.length,0);
  h.voice.reportProgress('voice-test','Waiting for your approval');
  h.advance(10);await drain();
  assert.equal(h.synthesis[0].phrase,'I am waiting for your approval in Flow.');
  assert.equal(h.voice.snapshot().muted,true);
  await h.voice.end();
});

test('live input interim is replaced by confirmed text, output captions accumulate, stale frames are ignored',async()=>{
  const h=fixture(); await h.voice.start();
  const frames=()=>h.events.filter(e=>e.type==='transcript');
  h.hooks.onTranscript({role:'input',text:'Check',final:false});
  h.hooks.onTranscript({role:'input',text:'Check Gmail',final:true,finished:true});
  assert.equal(frames().length,2);assert.equal(frames()[0].id,frames()[1].id);assert.equal(frames()[1].text,'Check Gmail');
  h.hooks.onTranscript({role:'output',text:'I found ',final:true});
  h.hooks.onTranscript({role:'output',text:'two results.',final:true});
  assert.equal(frames().at(-1).text,'I found two results.');
  assert.equal(frames()[2].id,frames()[3].id);
  h.hooks.onTurnComplete();
  h.hooks.onTranscript({role:'input',text:'What about today?',final:true});
  assert.notEqual(frames().at(-1).id,frames()[1].id);
  await h.voice.end();const count=frames().length;
  h.hooks.onTranscript({role:'output',text:'stale',final:true});assert.equal(frames().length,count);
});

test('follow-up guidance is scoped, read-only and explicitly preserves approval; speech phrases cannot contain tool data',async()=>{
  assert.match(FOLLOWUP_RESEARCH_NOTE,/additional read-only lookups/);
  assert.match(FOLLOWUP_RESEARCH_NOTE,/never inspect private apps/);
  assert.match(FOLLOWUP_RESEARCH_NOTE,/Never make additional writes/);
  assert.equal(progressPhrase('Received 4 web search results'),'I have web search results.');
  assert.equal(progressPhrase('Received 2 web search results: secret token'),'');
  assert.equal(await synthesizeProgress('secret text'),null);
});
test('identical spoken progress is rate limited and stops after two announcements',async()=>{
  const h=fixture();await h.voice.start();
  h.voice.reportProgress('voice-test','Waiting for your approval');h.advance(10);await drain();
  h.synthesis[0].resolve(Buffer.from([1,2]));await drain();h.voice.onPlaybackIdle();
  h.advance(8000);await drain();assert.equal(h.synthesis.length,1);
  h.advance(16000);await drain();assert.equal(h.synthesis.length,2);
  h.synthesis[1].resolve(Buffer.from([1,2]));await drain();h.voice.onPlaybackIdle();
  h.advance(100000);await drain();assert.equal(h.synthesis.length,2);
  await h.voice.end();
});
