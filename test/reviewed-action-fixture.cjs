'use strict';

// Test-only independent review transport for legacy caller/fence regression
// fixtures. This does not assert that production supports these tool slugs.
// The actual client tests enforce the narrow supported Gmail catalogue and
// independently verified browser proof. No old HTTP write route is invoked.
function syntheticReviewedClient({execute,supports=()=>true}={}){
  const launches=new WeakMap(),tickets=new WeakMap();
  return {
    reserve(input){if(!supports(input.tool)||!input.guard?.()||input.signal?.aborted)return null;const launch={};launches.set(launch,{...input,args:structuredClone(input.args)});return launch;},
    async begin(launch,decision){
      const input=launches.get(launch);launches.delete(launch);
      if(!input||decision?.decision!=='approved'||decision.automatic===true||!input.guard?.())return {status:'not_run',reason:'cancelled'};
      // The fake server's independent positive review receipt is modeled here,
      // never by a model-provided boolean or an old generic provider call.
      const ticket={};tickets.set(ticket,input);return {status:'reviewed',ticket};
    },
    async execute(ticket){
      const input=tickets.get(ticket);tickets.delete(ticket);
      if(!input||!input.guard?.())return {status:'not_run',reason:'cancelled'};
      try{
        const response=await execute(input);
        if(response?.status==='server-not-dispatched')return {status:'not_run',reason:response.reason,message:response.message};
        if(response?.status==='server-unknown')return {status:'unknown'};
        if(response?.successful!==false&&response?.resultType==='completed'||response?.successful===true&&!Object.hasOwn(response,'resultType'))return {status:'done',reason:'server_receipt_confirmed'};
        return {status:'unknown'};
      }catch{return {status:'unknown'};}
    },
    async cancel(ticket){tickets.delete(ticket);},
  };
}
module.exports={syntheticReviewedClient};
