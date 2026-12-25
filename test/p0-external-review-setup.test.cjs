'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTrustedReviewSetupUX,TRUSTED_EXTERNAL_REVIEW_SETUP_PIN}=require('../flow-external-review-setup');
const pin={v:1,realm:'local-fixture',issuer:'https://api.fixture.invalid',reviewOrigin:'https://review.fixture.invalid',rpId:'review.fixture.invalid',projectId:'fixture-project',authorityIssuer:'https://authority.fixture.invalid',authorityAudience:'fixture-audience',authorityKeySha256:'a'.repeat(64)};
const lease={issuer:pin.issuer,accountId:'a'.repeat(24),installationId:'fixture-install',epoch:1,signal:new AbortController().signal};
const now=1700000000000,source={kind:'connection',sourceRef:'fixture-attempt',sourceRevision:1};
function fixture(over={}){
 let current=lease,requests=0,opens=[],guard=true;
 const capability={...pin,accountId:lease.accountId,installationId:lease.installationId,product:'flow',setupAvailable:true,expiresAtMs:now+30000};
 const ux=createTrustedReviewSetupUX({pin,session:{capture:()=>current,isCurrent:l=>l===current,effect:async(g,f)=>g()?f():false},requestCapability:async()=>capability,requestContinuation:async()=>{requests++;return {v:1,state:'setup_required',intentRef:Buffer.alloc(32,3).toString('base64url'),expiresAtMs:now+60000};},openExternal:async url=>{opens.push(url);},now:()=>now,...over});
 return {ux,opens,get requests(){return requests;},switch(v){current=v;},args:{lease,ownerRevision:1,source,guard:()=>guard},revoke(){guard=false;}};
}
test('default unavailable; explicit exact setup opens only fixed pinned URL with opaque reference',async()=>{
 assert.equal(TRUSTED_EXTERNAL_REVIEW_SETUP_PIN,null);
 const disabled=fixture({pin:null});assert.equal((await disabled.ux.open(disabled.args)).state,'unavailable');assert.equal(disabled.requests,0);
 const f=fixture();assert.deepEqual(await f.ux.status(lease),{available:true});
 assert.equal((await f.ux.open(f.args)).state,'opened');assert.equal(f.requests,1);assert.equal(f.opens.length,1);
 const u=new URL(f.opens[0]);assert.equal(u.origin,pin.reviewOrigin);assert.match(u.pathname,/^\/v2\/composio\/review-setup\/[A-Za-z0-9_-]{43}$/);assert.equal(u.search,'');assert.equal(u.hash,'');assert.doesNotMatch(f.opens[0],/fixture-install|fixture-attempt|aaaaaaaaaaaaaaaaaaaaaaaa/);
 assert.equal((await f.ux.open(f.args)).state,'unavailable');assert.equal(f.requests,1);
});
test('forged or stale setup receipt and owner switch never opens or repeats',async()=>{
 const forged=fixture({requestContinuation:async()=>({v:1,state:'setup_required',intentRef:'https://evil.invalid',expiresAtMs:now+60000})});
 assert.equal((await forged.ux.open(forged.args)).state,'unavailable');assert.equal(forged.opens.length,0);
 let release;const stale=fixture({requestContinuation:()=>new Promise(r=>release=r)});
 const work=stale.ux.open(stale.args);while(!release)await new Promise(r=>setImmediate(r));
 stale.switch({...lease,epoch:2,accountId:'b'.repeat(24)});stale.switch({...lease,epoch:3});
 release({v:1,state:'setup_required',intentRef:Buffer.alloc(32,3).toString('base64url'),expiresAtMs:now+60000});
 assert.equal((await work).state,'unavailable');assert.equal(stale.opens.length,0);
 const fail=fixture({openExternal:async()=>{throw Error('uncertain');}});
 assert.equal((await fail.ux.open(fail.args)).state,'unknown');assert.equal((await fail.ux.open(fail.args)).state,'unavailable');assert.equal(fail.requests,1);
});

test('real owner-session effect drains native opening before replacement lease activates; no stale proof',async()=>{
 const {createOwnerSession}=require('../flow-owner-session');
 let identity={issuer:pin.issuer,accountId:lease.accountId,installationId:lease.installationId};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync();
 let release,opening=0,requests=0;
 const ux=createTrustedReviewSetupUX({pin,session,now:()=>now,
  requestCapability:async l=>({...pin,accountId:l.accountId,installationId:l.installationId,product:'flow',setupAvailable:true,expiresAtMs:now+30000}),
  requestContinuation:async()=>{requests++;return {v:1,state:'setup_required',intentRef:Buffer.alloc(32,4).toString('base64url'),expiresAtMs:now+60000};},
  openExternal:()=>{opening++;return new Promise(r=>release=r);}
 });
 const pending=ux.open({lease:a,ownerRevision:a.epoch,source,guard:()=>true});
 while(!release)await new Promise(r=>setImmediate(r));
 identity={issuer:pin.issuer,accountId:'b'.repeat(24),installationId:'fixture-b'};
 assert.equal(session.sync(),null);assert.equal(session.transitioning(),true);
 release(true);assert.equal((await pending).state,'unknown');await session.drain();
 const b=session.sync();assert.ok(b);assert.equal(b.accountId,'b'.repeat(24));
 assert.equal((await ux.open({lease:a,ownerRevision:a.epoch,source,guard:()=>true})).state,'unavailable');
 assert.equal(opening,1);assert.equal(requests,1);
});
test('non-fixture pin, malformed capability and stale explicit source never launch',async()=>{
 const real=fixture({pin:{...pin,reviewOrigin:'https://review.example.com',rpId:'review.example.com'}});
 assert.equal((await real.ux.open(real.args)).state,'unavailable');assert.equal(real.requests,0);
 const fake=fixture({requestCapability:async()=>({...pin,accountId:lease.accountId,installationId:lease.installationId,product:'flow',setupAvailable:true,expiresAtMs:now+30000,reviewUrl:'https://evil.invalid'})});
 assert.equal((await fake.ux.open(fake.args)).state,'unavailable');assert.equal(fake.requests,0);
 const stale=fixture();stale.revoke();assert.equal((await stale.ux.open(stale.args)).state,'unavailable');assert.equal(stale.requests,0);
 const bad=fixture();assert.equal((await bad.ux.open({...bad.args,ownerRevision:0})).state,'unavailable');assert.equal(bad.requests,0);
});
