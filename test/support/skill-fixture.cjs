'use strict';
// Explicit synthetic fixture only. Production registry never derives owner
// identity from email/account labels or grants capabilities from strings.
const crypto=require('node:crypto');
const {createOwnerSession}=require('../../flow-owner-session');
const {createSkills:secureSkills,createSkillReceiptTracker}=require('../../flow-skills');
const {knownRoles}=require('../../flow-skill-manifest');
function createSkills({getAccount,isSignedIn,store,roles=knownRoles}){
 const key=id=>crypto.createHash('sha256').update('fixture:'+id).digest('hex');
 const session=createOwnerSession({identity:()=>isSignedIn()&&getAccount()?{issuer:'https://fixture.invalid',accountId:key(String(getAccount())),installationId:'fixture'}:null});
 const registry=secureSkills({session,store:{read:lease=>store.read(lease.accountId),write:(lease,value)=>store.write(lease.accountId,value)},capabilities:lease=>({version:1,ownerRevision:lease.epoch,policyVersion:'synthetic-fixture',roles:[...roles]})});
 return new Proxy(registry,{get(target,name){const fn=target[name];if(typeof fn!=='function')return fn;return (...args)=>{session.sync();if(name==='list'&&args.length===0)args.push(session.revision());if(name==='set'&&args.length===1)args.push(session.revision());return fn(...args);};}});
}
module.exports={createSkills,createSkillReceiptTracker};

