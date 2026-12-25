'use strict';
function createWarmupLoop({run,isCurrent,intervalMs=300000,schedule=setTimeout,unschedule=clearTimeout}){
 let active=null;
 const valid=r=>active===r&&!r.controller.signal.aborted&&isCurrent(r.scope)===true;
 function stop(){const r=active;active=null;if(!r)return;r.controller.abort();if(r.timer!==null)unschedule(r.timer);r.timer=null;}
 function tick(r){if(!valid(r)||r.inflight)return;r.inflight=true;
   Promise.resolve().then(()=>valid(r)?run({scope:r.scope,signal:r.controller.signal}):false).catch(()=>false).then(()=>{
    r.inflight=false;if(!valid(r))return;r.timer=schedule(()=>{r.timer=null;tick(r);},intervalMs);r.timer?.unref?.();
   });
 }
 function start(scope){if(!scope||typeof scope.baseUrl!=='string'||!scope.baseUrl||!Number.isSafeInteger(scope.generation))return false;
   if(active&&active.scope.generation===scope.generation&&active.scope.baseUrl===scope.baseUrl&&valid(active))return true;
   stop();const r={scope:Object.freeze({...scope}),controller:new AbortController(),timer:null,inflight:false};active=r;
   if(!valid(r)){stop();return false;}tick(r);return true;
 }
 return Object.freeze({start,stop});
}
module.exports={createWarmupLoop};
