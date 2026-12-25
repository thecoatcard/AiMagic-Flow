'use strict';
// Synthetic logical clock and transport. No sockets or user/provider data.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..'),source=fs.readFileSync(path.join(root,'scheduled-tasks-device.js'),'utf8'),localRequire=createRequire(path.join(root,'scheduled-tasks-device.js'));
const quantiles=values=>{const a=values.slice().sort((x,y)=>x-y);return {n:a.length,p50:a[Math.ceil(a.length*.5)-1]??0,p95:a[Math.ceil(a.length*.95)-1]??0,p99:a[Math.ceil(a.length*.99)-1]??0,max:a.at(-1)??0}};
async function scenario(count,{seed=7219,duration=300000,outage=false}={}){
 let now=0,serial=0,queue=new Map(),calls=0,success=0,cancelled=0,pending=0,maxPending=0,dbWrites=0,dbReads=0,notices=0,updates=0;
 const buckets=new Map(),latencies=[],lastBeat=new Map(),maxGaps=[],devices=[];
 let jitterSeed=91731;const jitter=()=>{jitterSeed=(Math.imul(jitterSeed,1664525)+1013904223)>>>0;return jitterSeed/4294967296;};
 const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const timer=(fn,ms=0)=>{const id={key:++serial,unref(){}};queue.set(id.key,{id,time:now+Math.max(0,Number(ms)||0),fn});return id;};
 const clear=id=>{if(id)queue.delete(id.key);};
 const sandbox={module:{exports:{}},require:localRequire,console,AbortController,AbortSignal,structuredClone,URL,Date,setTimeout:timer,clearTimeout:clear};
 vm.runInNewContext(source,sandbox,{filename:'scheduled-tasks-device.js'});
 const {createScheduledTasks}=sandbox.module.exports;
 const first=process.hrtime.bigint(),cpu=process.cpuUsage(),mem=process.memoryUsage();
 for(let i=0;i<count;i++){
  const lease=Object.freeze({accountId:'fixture-'+i,installationId:'install-'+i,issuer:'https://fixture.invalid',epoch:1,signal:new AbortController().signal});
  const session={generation:1,account:lease.accountId,installationId:lease.installationId,baseUrl:lease.issuer,accessToken:'fixture'};
  const controller=createScheduledTasks({getSession:()=>session,getOwnerLease:()=>lease,isOwnerCurrent:l=>l===lease,isCurrent:g=>g===1,isDeviceEnabled:()=>true,getWindow:()=>null,now:()=>now,random:jitter,notify:()=>notices++,onUpdated:()=>updates++,delay:ms=>new Promise(r=>timer(r,ms)),
   fetchImpl:async(url,req)=>{assert.equal(url,'https://fixture.invalid/v1/flow/tasks/device/heartbeat');assert.equal(req.method,'POST');assert.equal(req.redirect,'error');calls++;pending++;maxPending=Math.max(maxPending,pending);const began=now;const second=Math.floor(now/1000);buckets.set(second,(buckets.get(second)||0)+1);const ms=10+Math.floor(rng()*61);const completed=await new Promise(r=>{const t=timer(()=>{req.signal?.removeEventListener('abort',abort);r(true);},ms);const abort=()=>{clear(t);r(false);};req.signal?.addEventListener('abort',abort,{once:true});});pending--;if(!completed){cancelled++;throw Error('Synthetic request cancelled at horizon');}latencies.push(now-began);if(outage&&began>=60000&&began<90000)return {ok:false,status:503,json:async()=>({ok:false})};success++;dbWrites++;dbReads++;const prior=lastBeat.get(i);if(prior!==undefined)maxGaps.push(now-prior);lastBeat.set(i,now);return {ok:true,status:200,json:async()=>({ok:true,expiresAt:new Date(now+90000).toISOString(),pending:[]})};}});
  devices.push(controller);controller.sync();
 }
 // Execute one logical timer timestamp at a time, then settle microtasks.
 while(queue.size){const next=Math.min(...[...queue.values()].map(x=>x.time));if(next>duration)break;now=next;const due=[...queue.values()].filter(x=>x.time===now);for(const item of due){if(queue.delete(item.id.key))item.fn();}for(let turn=0;turn<16;turn++)await Promise.resolve();}
 for(const d of devices)d.stop();
 for(let turn=0;turn<16;turn++)await Promise.resolve();
 return {devices:count,outage,logicalDurationMs:duration,calls,success,failed:calls-success-cancelled,cancelledAtHorizon:cancelled,simulatedDbWrites:dbWrites,simulatedDbReads:dbReads,maxInflight:maxPending,startupSecond:buckets.get(0)||0,steadyPerSecond:quantiles(Array.from({length:Math.ceil(duration/1000)},(_,i)=>buckets.get(i+1)||0)),perSecond:quantiles(Array.from({length:Math.ceil(duration/1000)+1},(_,i)=>buckets.get(i)||0)),transportLatencyMs:quantiles(latencies),confirmedHeartbeatGapMs:quantiles(maxGaps),notifyCalls:notices,updateCalls:updates,wallMs:Number(process.hrtime.bigint()-first)/1e6,cpuMicros:process.cpuUsage(cpu),heapDeltaBytes:process.memoryUsage().heapUsed-mem.heapUsed,rssDeltaBytes:process.memoryUsage().rss-mem.rss,remainingTimers:queue.size,remainingTransport:pending};
}
(async()=>{const results=[];for(const n of [100,1000])for(const outage of [false,true])results.push(await scenario(n,{outage}));console.log(JSON.stringify({schema:1,seed:7219,scenario:'logical fake timer; DB counts simulated as known heartbeat upsert/find; not production capacity',results},null,2));})().catch(e=>{console.error(e);process.exitCode=1;});
