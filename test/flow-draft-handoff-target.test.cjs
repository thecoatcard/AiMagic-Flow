'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const {createDraftHandoffTarget}=require('../flow-draft-handoff-target');
const token='A'.repeat(43),draftId='11111111-1111-4111-8111-111111111111';
const probe={v:1,token,ownerRevision:7,mode:'continue'};
const draft={v:1,draftId,ownerRevision:7,targetRevision:3,text:'Original human question',needsReselect:false};
function fixture(){let current={empty:true,ownerRevision:7,targetRevision:3},acks=[],applied=[];const target=createDraftHandoffTarget({read:()=>current,ack:async v=>{acks.push(v);return true;},apply:v=>{applied.push(v);return true;}});return {target,acks,applied,change:v=>current={...current,...v}};}
test('exact one-use probe/draft transfers only text into the current empty target',async()=>{const f=fixture();a.equal(await f.target.probe(probe),true);a.deepEqual(f.acks,[{v:1,token,ownerRevision:7,targetRevision:3,empty:true}]);a.equal(f.target.draft(draft),true);a.equal(f.target.draft(draft),false);a.deepEqual(f.applied,[{text:draft.text,needsReselect:false}]);});
test('occupied, stale, edited, forged, extra metadata and duplicate probe cannot overwrite',async()=>{
 for(const change of [{empty:false},{ownerRevision:8},{targetRevision:4}]){
  const f=fixture();await f.target.probe(probe);f.change(change);a.equal(f.target.draft(draft),false);a.equal(f.applied.length,0);
 }
 const f=fixture();f.change({empty:false});a.equal(await f.target.probe(probe),false);a.equal(f.acks.length,0);
 const g=fixture();a.equal(await g.target.probe({...probe,text:'forged'}),false);await g.target.probe(probe);a.equal(await g.target.probe(probe),false);a.equal(g.target.draft({...draft,file:'leak'}),false);a.equal(g.target.draft(draft),false);
});
test('blank reselect accepts no dialogue or metadata and revocation consumes pending target',async()=>{const f=fixture();await f.target.probe({...probe,mode:'reselect'});a.equal(f.target.draft({...draft,text:'',needsReselect:true}),true);a.deepEqual(f.applied,[{text:'',needsReselect:true}]);const g=fixture();await g.target.probe(probe);g.target.revoke();a.equal(g.target.draft(draft),false);});
test('a later token must reserve a distinct target revision, stale earlier delivery cannot land',async()=>{const f=fixture();await f.target.probe(probe);f.target.revoke();const next='B'.repeat(42)+'A';a.equal(await f.target.probe({...probe,token:next}),false);f.change({targetRevision:4});a.equal(await f.target.probe({...probe,token:next}),true);a.equal(f.target.draft(draft),false);a.equal(f.applied.length,0);});
