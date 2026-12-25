'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {heartbeatDelay}=require('../scheduled-tasks-device');
const {createWarmupLoop}=require('../flow-health-warmup');
test('heartbeat steady intervals spread 25.5–34.5s, unavailable stays 5m, receipt expiry bounds transient retry',()=>{
 assert.equal(heartbeatDelay({heartbeatMs:30000,random:()=>0}),25500);
 assert.equal(heartbeatDelay({heartbeatMs:30000,random:()=>1}),34500);
 assert.equal(heartbeatDelay({heartbeatMs:30000,unavailable:true,random:()=>0}),300000);
 assert.equal(heartbeatDelay({heartbeatMs:30000,failed:true,expiresAt:90000,now:70000,requestTimeoutMs:12000,random:()=>1}),6000);
 assert.equal(heartbeatDelay({heartbeatMs:30000,failed:true,expiresAt:90000,now:92000,requestTimeoutMs:12000,random:()=>1}),30000);
});
test('health warmup same captured session is singleflight; retire exact old request and no stale restart',async()=>{
 let current=true,requests=[],timers=new Set();
 const loop=createWarmupLoop({run:({signal})=>new Promise(resolve=>requests.push({signal,resolve})),isCurrent:()=>current,schedule:fn=>{const t={fn,unref(){}};timers.add(t);return t;},unschedule:t=>timers.delete(t)});
 const a={generation:1,baseUrl:'https://fixture.invalid'};
 loop.start(a);loop.start({...a});await Promise.resolve();assert.equal(requests.length,1);
 loop.stop();assert.equal(requests[0].signal.aborted,true);
 loop.start({generation:2,baseUrl:'https://fixture.invalid'});await Promise.resolve();assert.equal(requests.length,2);
 requests[0].resolve(true);await new Promise(setImmediate);assert.equal(timers.size,0);
 requests[1].resolve(true);await new Promise(setImmediate);assert.equal(timers.size,1);
 current=false;for(const t of [...timers]){timers.delete(t);t.fn();}await Promise.resolve();assert.equal(requests.length,2);
 loop.stop();assert.equal(timers.size,0);
});
