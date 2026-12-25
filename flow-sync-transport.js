'use strict';
const c=require('./flow-sync-core');
const MAX=256*1024;
const unavailable=()=>Object.assign(Error('Synthetic synchronization transport is unavailable or unconfirmed.'),{code:'FLOW_SYNC_TRANSPORT'});
function createSyncFixtureTransport({enabled=false,origin,authorization,fetchImpl=globalThis.fetch}={}){
 if(enabled!==true)return Object.freeze({available:false,send:async()=>{throw unavailable();}});
 if(typeof origin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)||new URL(origin).origin!==origin||typeof authorization!=='function'||typeof fetchImpl!=='function')throw unavailable();
 async function send(wire,{current,signal}={}){
  if(typeof current!=='function'||!current()||signal?.aborted)throw unavailable();wire=c.canonical(wire);const r=wire[0];if(!c.array(wire,3)||!c.array(r,12)||r[1]!=='POST'||typeof r[2]!=='string'||!/^\/v1\/sync-fixture\/(?:pair\/(?:start|prove|confirm|finish)|status|push|pull|receipt|control)$/.test(r[2]))throw unavailable();
  const token=await authorization();if(!current()||signal?.aborted||typeof token!=='string'||!/^[A-Za-z0-9._~-]{1,2048}$/.test(token))throw unavailable();const body=JSON.stringify(wire);if(Buffer.byteLength(body)>MAX)throw unavailable();
  const stop=AbortSignal.any([AbortSignal.timeout(10000),...(signal?[signal]:[])]);let response;try{response=await fetchImpl(origin+r[2],{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:'Bearer '+token},body,signal:stop});}catch{throw unavailable();}
  if(!current()||stop.aborted||!response?.ok)throw unavailable();const reader=response.body?.getReader();if(!reader)throw unavailable();const chunks=[];let n=0;try{while(true){const result=await reader.read();if(!current()||stop.aborted)throw unavailable();if(result.done)break;n+=result.value.byteLength;if(n>MAX)throw unavailable();chunks.push(Buffer.from(result.value));}const raw=Buffer.concat(chunks),text=raw.toString('utf8');if(!Buffer.from(text,'utf8').equals(raw))throw unavailable();return c.canonical(JSON.parse(text));}catch{throw unavailable();}finally{try{await reader.cancel();}catch{}}
 }
 return Object.freeze({available:true,send});
}
module.exports={createSyncFixtureTransport};
