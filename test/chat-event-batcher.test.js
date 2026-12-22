'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatEventBatcher } = require('../chat-event-batcher');

function fixture() {
  let now=0,id=0;
  const pending=new Map(), events=[];
  const batcher=createChatEventBatcher({
    emit:(channel,value)=>events.push({channel,value}),
    schedule:(fn,delay)=>{pending.set(++id,{fn,at:now+delay});return id;},
    unschedule:id=>pending.delete(id),
  });
  function at(time) {
    for (;;) {
      const next=[...pending.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
      if (!next || next[1].at > time) break;
      now=next[1].at;pending.delete(next[0]);next[1].fn();
    }
    now=time;
  }
  return { batcher, pending, events, at };
}
const chunk = value => ({channel:'chat:chunk',value});
test('first token is immediate; buffered chunks are ordered and flush before non-text events', () => {
  const h=fixture();
  h.batcher.send('chat:chunk','A');
  assert.deepEqual(h.events,[chunk('A')]);
  h.batcher.send('chat:chunk','B');h.batcher.send('chat:chunk','C');
  assert.deepEqual(h.events,[chunk('A')]);
  h.batcher.send('chat:activity',{message:'Waiting for approval'});
  assert.deepEqual(h.events,[chunk('A'),chunk('BC'),{channel:'chat:activity',value:{message:'Waiting for approval'}}]);
  assert.equal(h.pending.size,0);
  h.batcher.send('chat:chunk','D');
  h.batcher.flush(); // called just before the separate approval-channel event
  h.events.push({channel:'approval:event', value:'review fixture'});
  h.batcher.send('chat:chunk','E');
  h.batcher.send('chat:done',null); // Stop still preserves the received partial text.
  assert.deepEqual(h.events.slice(-4),[chunk('D'),{channel:'approval:event',value:'review fixture'},chunk('E'),{channel:'chat:done',value:null}]);
  h.at(100); assert.equal(h.pending.size,0);
});
test('closing discards pending stale text; terminal error flushes pending exact content', () => {
  const h=fixture();
  h.batcher.send('chat:chunk','A');h.batcher.send('chat:chunk','OLD');
  const late=[...h.pending.values()][0].fn;
  h.batcher.close();late();
  h.batcher.send('chat:chunk','LATE');
  assert.deepEqual(h.events,[chunk('A')]);
  const e=fixture();
  e.batcher.send('chat:chunk','Start');e.batcher.send('chat:chunk',' suffix');
  e.batcher.send('chat:error','Fixture failed');e.at(100);
  assert.deepEqual(e.events,[chunk('Start'),chunk(' suffix'),{channel:'chat:error',value:'Fixture failed'}]);
});
test('a fast burst flushes at size cap, and empty/non-string chunks are ignored', () => {
  const h=fixture();
  h.batcher.send('chat:chunk','');h.batcher.send('chat:chunk',123);
  h.batcher.send('chat:chunk','A');h.batcher.send('chat:chunk','B'.repeat(4096));
  assert.deepEqual(h.events,[chunk('A'),chunk('B'.repeat(4096))]);
  assert.equal(h.pending.size,0);
});
test('synthetic 129 chunks at 10ms intervals coalesce to 65 exact-text IPC events', () => {
  const h=fixture();
  const parts=Array.from({length:129},(_,i)=>String(i)+';');
  for(let i=0;i<parts.length;i++){h.at(i*10);h.batcher.send('chat:chunk',parts[i]);}
  h.batcher.send('chat:done','complete');h.at(2000);
  const chunks=h.events.filter(e=>e.channel==='chat:chunk');
  assert.equal(chunks.length,65);
  assert.equal(chunks.map(c=>c.value).join(''),parts.join(''));
});
