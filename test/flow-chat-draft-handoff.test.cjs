'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID,createHash}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session');
const {createDraftHandoffBroker,draftInputDigest}=require('../flow-chat-draft-handoff');
function fixture(){
 let owner={issuer:'https://fixture.invalid',accountId:'owner-a',installationId:'install-a'},clock=100000,visible=true,empty=true,busy=false,delivery=true;
 const session=createOwnerSession({identity:()=>owner}),lease=session.sync(),sourceRef=randomUUID(),revision=2;
 let source={v:1,sourceIdentity:[1,'quick_ask',sourceRef,1,1,revision],sourceRevision:revision,disposition:'original_no_effect',text:'Literal captured human draft: café',needsReselect:false,proof:'never_dispatched'};
 const probes=[],drafts=[];
 const broker=createDraftHandoffBroker({session,now:()=>clock,readSource:()=>source,isSourceCurrent:()=>visible,canTransfer:(_lease,context)=>visible&&!busy&&(context.phase==='issue'||empty),sendProbe:p=>{probes.push(p);return true;},sendDraft:p=>{drafts.push(p);return delivery;}});
 return{session,lease,broker,probes,drafts,sourceRef,revision,get source(){return source;},setSource:v=>source=v,setClock:v=>clock=v,setVisible:v=>visible=v,setEmpty:v=>empty=v,setBusy:v=>busy=v,setDelivery:v=>delivery=v,switchOwner:v=>{owner=v;return session.sync();}};
}
function issue(f,mode='continue'){return f.broker.issue(f.lease,{sourceRef:f.sourceRef,sourceRevision:f.revision,mode});}
function ready(f,extra={}){return {v:1,token:f.probes.at(-1)?.token,ownerRevision:f.lease.epoch,targetRevision:5,empty:true,...extra};}
test('one-use main-only token transfers exact finalized human text to a fresh empty target without prepare or send',()=>{
 const f=fixture();assert.equal(issue(f),true);assert.equal(f.probes.length,1);assert.equal(Object.keys(f.probes[0]).sort().join(','),'mode,ownerRevision,token,v');assert.match(f.probes[0].token,/^[A-Za-z0-9_-]{43}$/);assert.doesNotMatch(JSON.stringify(f.probes[0]),/Literal captured/);
 assert.equal(f.broker.acceptTarget(f.lease,ready(f)),true);assert.equal(f.drafts.length,1);assert.equal(f.drafts[0].text,f.source.text);assert.equal(f.drafts[0].needsReselect,false);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(issue(f),false);assert.equal(f.drafts.length,1);
 const expected=createHash('sha256').update('aimagic-g3/v1/draft-input\0','ascii').update(JSON.stringify([1,f.source.sourceIdentity,f.source.text]),'utf8').digest('hex');assert.equal(draftInputDigest(f.source.sourceIdentity,f.source.text),expected);
});
test('stale, busy, nonempty, expired, wrong lease and source mutation consume or revoke without a draft',()=>{
 for(const mutation of [f=>f.setClock(130000),f=>f.setVisible(false),f=>f.setEmpty(false),f=>f.setBusy(true),f=>f.setSource({...f.source,text:'different'}),f=>f.switchOwner({issuer:'https://fixture.invalid',accountId:'owner-b',installationId:'install-b'})]){
  const f=fixture();assert.equal(issue(f),true);mutation(f);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(f.drafts.length,0);
 }
});

test('explicit draft-only source proof is required; model, unknown, unavailable, extra payload and invalid text are rejected',()=>{
 for(const mutate of [s=>({...s,proof:'model_said_done'}),s=>({...s,proof:'unknown'}),s=>({...s,disposition:'unavailable'}),s=>({...s,result:'private answer'}),s=>({...s,attachments:[]}),s=>({...s,text:'a'.repeat(8193)}),s=>({...s,text:'\ud800'}),s=>({...s,text:'\u0000'}),s=>({...s,text:'   '}),s=>({...s,sourceRevision:3}),s=>({...s,sourceIdentity:[...s.sourceIdentity.slice(0,5),3]})]){
  const f=fixture();f.setSource(mutate(f.source));assert.equal(issue(f),false);assert.deepEqual(f.probes,[]);assert.deepEqual(f.drafts,[]);
 }
 const f=fixture();assert.equal(f.broker.issue(f.lease,{sourceRef:f.sourceRef,sourceRevision:f.revision,mode:'continue',text:'renderer nominated text'}),false);assert.deepEqual(f.probes,[]);
});
test('one exact 8KiB UTF8 finalized draft is accepted and never truncated; oversize multi-byte input rejects',()=>{
 const f=fixture();const text='é'.repeat(4096);f.setSource({...f.source,text});assert.equal(issue(f),true);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),true);assert.equal(f.drafts[0].text,text);assert.equal(Buffer.byteLength(f.drafts[0].text,'utf8'),8192);
 const over=fixture();over.setSource({...over.source,text:'é'.repeat(4097)});assert.equal(issue(over),false);assert.equal(over.probes.length,0);
});
test('untrusted getters, proxies, sparse and extra-field target/source descriptors are not evaluated',()=>{
 let traps=0;const f=fixture();const req={get sourceRef(){traps++;return f.sourceRef;},sourceRevision:f.revision,mode:'continue'};
 assert.equal(f.broker.issue(f.lease,req),false);
 const p=new Proxy({sourceRef:f.sourceRef,sourceRevision:f.revision,mode:'continue'},{get(){traps++;throw Error('trap');}});assert.equal(f.broker.issue(f.lease,p),false);
 const bad=fixture();const arr=bad.source.sourceIdentity.slice();delete arr[4];bad.setSource({...bad.source,sourceIdentity:arr});assert.equal(issue(bad),false);
 assert.equal(issue(f),true);const response=ready(f);const guessed={...response,token:'A'.repeat(43)};assert.equal(f.broker.acceptTarget(f.lease,guessed),false);
 Object.defineProperty(response,'targetRevision',{get(){traps++;return 5;},enumerable:true});assert.equal(f.broker.acceptTarget(f.lease,response),false);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);
 assert.equal(traps,0);assert.equal(f.drafts.length,0);
});
test('explicit revoke normal End, cancel, focus or new capture prevents a replay; fresh capture may issue',()=>{
 for(const reason of ['normal-end','cancel','focus-loss','new-capture','close','reload','tombstone']){
  const f=fixture();assert.equal(issue(f),true);f.broker.revoke(reason);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(issue(f),false);assert.equal(f.drafts.length,0);
  const next=randomUUID(),revision=f.revision+1;f.setSource({...f.source,sourceIdentity:[1,'quick_ask',next,1,2,revision],sourceRevision:revision,text:'Fresh finalized input.'});
  assert.equal(f.broker.issue(f.lease,{sourceRef:next,sourceRevision:revision,mode:'continue'}),true);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),true);assert.equal(f.drafts[0].text,'Fresh finalized input.');
 }
});
test('failed delivery, nonempty matching target, busy issue, owner rotation, and duplicate tokens never retry a capture',()=>{
 for(const kind of ['deliver','nonempty','busy','clock-rollback']){
  const f=fixture();if(kind==='busy')f.setBusy(true);
  const issued=issue(f);if(kind==='busy'){assert.equal(issued,false);f.setBusy(false);assert.equal(issue(f),false);continue;}
  assert.equal(issued,true);if(kind==='deliver')f.setDelivery(false);if(kind==='nonempty')f.setEmpty(false);if(kind==='clock-rollback')f.setClock(99999);
  assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);f.setDelivery(true);f.setEmpty(true);f.setClock(100000);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(issue(f),false);
 }
 const f=fixture();assert.equal(issue(f),true);const old=ready(f);f.switchOwner({issuer:'https://fixture.invalid',accountId:'owner-b',installationId:'install-b'});assert.equal(f.broker.acceptTarget(f.lease,old),false);const a2=f.switchOwner({issuer:'https://fixture.invalid',accountId:'owner-a',installationId:'install-a'});assert.equal(f.broker.acceptTarget(a2,old),false);assert.equal(f.drafts.length,0);
});
test('Voice initially offers only explicit blank reselect; proven original must be exact deliberate End-and-Continue',()=>{
 const f=fixture(),call='voice-'+randomUUID(),revision=3;const blank={v:1,sourceIdentity:[1,'voice_reselect',call,9,revision,'settled_file_discussion'],sourceRevision:revision,disposition:'blank_reselect',text:'',needsReselect:true,proof:'blank_reselect'};f.setSource(blank);
 assert.equal(f.broker.issue(f.lease,{sourceRef:call,sourceRevision:revision,mode:'continue'}),false);assert.equal(f.broker.issue(f.lease,{sourceRef:call,sourceRevision:revision,mode:'reselect'}),true);assert.equal(f.broker.acceptTarget(f.lease,ready(f)),true);assert.equal(f.drafts[0].text,'');assert.equal(f.drafts[0].needsReselect,true);assert.doesNotMatch(JSON.stringify(f.drafts[0]),/voice-|file|conversation/);
 const g=fixture(),id='voice-'+randomUUID(),source={v:1,sourceIdentity:[1,'voice',id,1,'1:2','3',randomUUID(),'voice-'+'a'.repeat(64),revision],sourceRevision:revision,disposition:'original_no_effect',text:'Original human input only.',needsReselect:false,proof:'never_dispatched'};g.setSource(source);
 assert.equal(g.broker.issue(g.lease,{sourceRef:id,sourceRevision:revision,mode:'continue'}),false);assert.equal(g.broker.issue(g.lease,{sourceRef:id,sourceRevision:revision,mode:'end-and-continue'}),true);assert.equal(g.broker.acceptTarget(g.lease,ready(g)),true);assert.equal(g.drafts[0].text,source.text);
});

test('synchronous native target recheck races cannot deliver stale source or a superseded token',()=>{
 for(const mode of ['revoke-in-guard','source-replaced-in-guard','wrong-revision','probe-failure','reentrant-ready']){
  const session=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:'owner-a',installationId:'install-a'})}),lease=session.sync();
  const capture=randomUUID();let source={v:1,sourceIdentity:[1,'quick_ask',capture,1,1,1],sourceRevision:1,disposition:'original_no_effect',text:'Final human text.',needsReselect:false,proof:'never_dispatched'};
  let broker,token,drafts=0;
  broker=createDraftHandoffBroker({session,now:()=>1000,readSource:()=>source,isSourceCurrent:()=>true,canTransfer:(_lease,check)=>{
    if(check.phase==='consume'){
      if(mode==='revoke-in-guard')broker.revoke('native navigation');
      if(mode==='source-replaced-in-guard')source={...source,text:'different source'};
      if(mode==='wrong-revision')return check.targetRevision===7;
    }
    return true;
  },sendProbe:probe=>{token=probe.token;if(mode==='probe-failure')return false;if(mode==='reentrant-ready')assert.equal(broker.acceptTarget(lease,{v:1,token,ownerRevision:lease.epoch,targetRevision:5,empty:true}),false);return true;},sendDraft:()=>{drafts++;return true;}});
  const req={sourceRef:capture,sourceRevision:1,mode:'continue'},issued=broker.issue(lease,req);
  if(mode==='probe-failure'||mode==='reentrant-ready')assert.equal(issued,false);else assert.equal(issued,true);
  assert.equal(broker.acceptTarget(lease,{v:1,token,ownerRevision:lease.epoch,targetRevision:5,empty:true}),false);assert.equal(drafts,0);
  assert.equal(broker.issue(lease,req),false);
 }
});

test('opaque readiness token from a different broker or stale owner cannot authorize text delivery',()=>{
 const a=fixture(),b=fixture();assert.equal(issue(a),true);assert.equal(issue(b),true);
 assert.equal(a.broker.acceptTarget(a.lease,ready(b)),false);assert.equal(b.broker.acceptTarget(b.lease,ready(a)),false);
 assert.equal(a.broker.acceptTarget(b.lease,ready(a)),false);assert.equal(a.broker.acceptTarget(a.lease,ready(a)),false);assert.equal(a.drafts.length,0);
 assert.equal(b.broker.acceptTarget(b.lease,ready(b)),true);assert.equal(b.drafts.length,1);
});

test('changing a panel, layout, or source revision cannot renew the same finalized capture token',()=>{
 const f=fixture();assert.equal(issue(f),true);f.broker.revoke('layout change');
 const revision=f.revision+1;f.setSource({...f.source,sourceIdentity:[1,'quick_ask',f.sourceRef,2,2,revision],sourceRevision:revision});
 assert.equal(f.broker.issue(f.lease,{sourceRef:f.sourceRef,sourceRevision:revision,mode:'continue'}),false);assert.equal(f.drafts.length,0);assert.equal(f.probes.length,1);
});

test('inherited toJSON hooks cannot collide exact draft digests or renew a stable capture',()=>{
 const f=fixture(),identity=f.source.sourceIdentity;
 const arrayHook=Object.getOwnPropertyDescriptor(Array.prototype,'toJSON'),objectHook=Object.getOwnPropertyDescriptor(Object.prototype,'toJSON');let invoked=0;
 try{
  Object.defineProperty(Array.prototype,'toJSON',{value(){invoked++;return [];},configurable:true});
  assert.throws(()=>draftInputDigest(identity,'alpha'));assert.throws(()=>draftInputDigest(identity,'beta'));assert.equal(issue(f),false);assert.equal(invoked,0);
  delete Array.prototype.toJSON;
  Object.defineProperty(Object.prototype,'toJSON',{get(){invoked++;return ()=>[];},configurable:true});
  assert.throws(()=>draftInputDigest(identity,'alpha'));assert.equal(issue(f),false);assert.equal(invoked,0);
 }finally{if(arrayHook)Object.defineProperty(Array.prototype,'toJSON',arrayHook);else delete Array.prototype.toJSON;if(objectHook)Object.defineProperty(Object.prototype,'toJSON',objectHook);else delete Object.prototype.toJSON;}
 assert.notEqual(draftInputDigest(identity,'alpha'),draftInputDigest(identity,'beta'));
 assert.equal(issue(f),true);f.broker.revoke('focus');const revision=f.revision+1;f.setSource({...f.source,sourceIdentity:[1,'quick_ask',f.sourceRef,2,2,revision],sourceRevision:revision});
 assert.equal(f.broker.issue(f.lease,{sourceRef:f.sourceRef,sourceRevision:revision,mode:'continue'}),false);assert.equal(f.drafts.length,0);
});

test('a prototype hook added after original issuance cannot authorize a changed source reread',()=>{
 const f=fixture();assert.equal(issue(f),true);let invoked=0;const hook=Object.getOwnPropertyDescriptor(Array.prototype,'toJSON');
 try{
  Object.defineProperty(Array.prototype,'toJSON',{value(){invoked++;return [];},configurable:true});
  f.setSource({...f.source,text:'beta changed after original capture'});
  assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(invoked,0);assert.equal(f.drafts.length,0);
 }finally{if(hook)Object.defineProperty(Array.prototype,'toJSON',hook);else delete Array.prototype.toJSON;}
 assert.equal(f.broker.acceptTarget(f.lease,ready(f)),false);assert.equal(issue(f),false);
});
