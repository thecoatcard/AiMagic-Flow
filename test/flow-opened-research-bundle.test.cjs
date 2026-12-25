'use strict';
const test=require('node:test'),a=require('node:assert/strict'),{createHash}=require('node:crypto');
const {runOpenedResearchBundle}=require('../flow-opened-research-bundle');
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture({partial=false,failFormat=null,mutate=false,allowPartial=false}={}){
 let calls=0,verified=true;const renders=[],records=new Map(),packet=Object.freeze({schema:'public-research-packet-v1',scope:Object.freeze({allowPartial}),coverage:Object.freeze({requested:2,verified:partial?1:2,missing:partial?1:0,reason:partial?'insufficient':null})}),proof=Object.freeze({packetDigest:'a'.repeat(64),scopeDigest:'b'.repeat(64)});
 const session={collect:async()=>{calls++;return {status:'ok',packet,coverage:packet.coverage};},verifyPacket:p=>p===packet&&verified?proof:null};
 const store={read:async id=>records.get(id)||null,receipt:(id,expected)=>{const r=records.get(id);return r&&r.receipt.sha256===expected.sha256?r.receipt:null;}};
 const render=async({packet:p,format})=>{a.equal(p,packet);renders.push(format);if(format===failFormat)throw Error('Native failed');const id='file-'+format,bytes=Buffer.from('native-'+format),receipt={artifactId:id,format,sha256:hash(bytes),bytes:bytes.length,manifestDigest:'c'.repeat(64),planDigest:'d'.repeat(64),cardRef:id},card={id,format,name:format};records.set(id,{card,bytes,receipt});if(mutate&&renders.length===2)records.delete('file-pdf');return {card,receipt,packetDigest:proof.packetDigest,coverage:packet.coverage,status:partial?'partial':'complete',format};};
 return {session,store,render,renders,calls:()=>calls,revoke:()=>verified=false};
}
test('one branded packet reused across all native formats with actual final bytes and receipt readback',async()=>{const f=fixture();const r=await runOpenedResearchBundle({...f,prompt:'Research public fixture',formats:['pdf','pptx'],search:async()=>[],guard:()=>true});a.equal(r.status,'complete');a.equal(r.cards.length,2);a.equal(f.calls(),1);a.deepEqual(f.renders,['pdf','pptx']);});
test('missing coverage without explicit partial, failed native or vanished exact receipt never claims a complete bundle',async()=>{
 for(const opts of [{partial:true},{failFormat:'pptx'},{mutate:true}]){const f=fixture(opts);const r=await runOpenedResearchBundle({...f,prompt:'Research public fixture',formats:['pdf','pptx'],search:async()=>[],guard:()=>true});a.equal(r.status,'unavailable');a.equal(r.cards.length,0);a.equal(f.calls(),1);}
 const f=fixture({partial:true,allowPartial:true});const r=await runOpenedResearchBundle({...f,prompt:'Research public fixture',formats:['pdf','pptx'],search:async()=>[],guard:()=>true});a.equal(r.status,'partial');a.equal(r.cards.length,2);
});
