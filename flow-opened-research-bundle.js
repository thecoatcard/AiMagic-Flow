'use strict';
const {createHash}=require('node:crypto');
const FORMATS=new Set(['pdf','docx','pptx','txt','json','xlsx']);
const HEX=/^[a-f0-9]{64}$/;
const unavailable=()=>({status:'unavailable',cards:[],message:'The verified source packet or requested native files could not be fully confirmed. No complete bundle was published.'});
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Host-only packet orchestration. One collection, one native render per
// requested format, no model, no fallback/retry and no partial false success.
async function runOpenedResearchBundle({session,search,formats,prompt,store,signal,guard,render}={}){
 const current=()=>{try{return !signal?.aborted&&guard()===true;}catch{return false;}};
 if(!current()||!session?.collect||!session?.verifyPacket||typeof search!=='function'||!store?.read||!store?.receipt||
  !Array.isArray(formats)||!formats.length||formats.length>6||new Set(formats).size!==formats.length||formats.some(f=>!FORMATS.has(f)))return unavailable();
 const recordFormat=render||require('./chat-verified-research-artifacts').renderVerifiedResearchArtifact;
 try{
  const collected=await session.collect({search,signal});
  if(!current()||collected?.status!=='ok'||!collected.packet)return unavailable();
  const packet=collected.packet,proof=session.verifyPacket(packet),coverage=packet.coverage;
  if(!proof||typeof proof.packetDigest!=='string'||!HEX.test(proof.packetDigest)||!coverage||!Number.isSafeInteger(coverage.requested)||
    coverage.requested<1||!Number.isSafeInteger(coverage.verified)||coverage.verified<1||coverage.missing!==coverage.requested-coverage.verified||
    coverage.missing<0||(coverage.missing>0&&packet.scope?.allowPartial!==true)||!equal(coverage,collected.coverage))return unavailable();
  const packetCurrent=()=>current()&&equal(session.verifyPacket(packet),proof);
  const wantedStatus=coverage.missing?'partial':'complete',results=[];
  for(const format of formats){
   if(!packetCurrent())return unavailable();
   const result=await recordFormat({session,packet,format,prompt,store,signal});
   if(!packetCurrent()||result?.format!==format||result.packetDigest!==proof.packetDigest||!equal(result.coverage,coverage)||result.status!==wantedStatus||
     !result.card?.id||result.card.format!==format||result.receipt?.artifactId!==result.card.id||result.receipt.cardRef!==result.card.id||result.receipt.format!==format||
     !HEX.test(result.receipt.sha256??'')||!HEX.test(result.receipt.planDigest??'')||!HEX.test(result.receipt.manifestDigest??'')||
     results.some(r=>r.card.id===result.card.id))return unavailable();
   const actual=await store.read(result.card.id);
   if(!packetCurrent()||!Buffer.isBuffer(actual?.bytes)||actual.card?.id!==result.card.id||actual.bytes.length!==result.receipt.bytes||
      createHash('sha256').update(actual.bytes).digest('hex')!==result.receipt.sha256||!equal(store.receipt(result.card.id,result.receipt),result.receipt))return unavailable();
   results.push({card:result.card,receipt:result.receipt});
  }
  // The immediately-before-projection fence uses the durable store again,
  // not cached source or byte claims, and stays synchronous.
  const verifyFinal=()=>{try{return packetCurrent()&&results.length===formats.length&&results.every(r=>equal(store.receipt(r.card.id,r.receipt),r.receipt))&&packetCurrent();}catch{return false;}};
  if(!verifyFinal())return unavailable();
  return {status:wantedStatus,cards:results.map(r=>r.card),packetDigest:proof.packetDigest,coverage,verifyFinal,
   message:wantedStatus==='partial'?'Created the requested formats using only '+coverage.verified+' of '+coverage.requested+' verified sources. Coverage is incomplete.':'Created all requested formats from the same '+coverage.verified+' verified source'+(coverage.verified===1?'':'s')+'.'};
 }catch{return unavailable();}
}
module.exports={runOpenedResearchBundle};
