'use strict';
// Pure/read-only local evidence. A successful proof is NOT a packaging,
// startup, provider or deployment permission. No protected production
// authority is enrolled in this source. The real entrypoint remains closed.
const crypto=require('node:crypto'),path=require('node:path');
const {types}=require('node:util');
const {canonical,domainBytes,digest}=require('./release-owner-preview-wire');
const {readRuntimeInventory,inventoryDigest}=require('./release-owner-preview-inventory');
const ID=Object.freeze({appId:'com.aimagicflow.desktop.test17',productName:'AiMagic Flow Test17',exeName:'AiMagic Flow Test17.exe',nsisGuid:'d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17',profileNamespace:'AiMagicFlow-Test17'});
const INSTALLER='AiMagic-Flow-Setup-1.0.30-x64-Test17.exe',UNINSTALLER='Uninstall AiMagic Flow Test17.exe',HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),hex=x=>typeof x==='string'&&HEX.test(x),uuid=x=>typeof x==='string'&&UUID.test(x),positive=x=>Number.isSafeInteger(x)&&x>0;
const time=(x)=>Number.isSafeInteger(x)&&x>=0;
const DENY=()=>{throw Error('Owner-local preview evidence not verified');};
function exactKeys(x,names){
 if(!x||typeof x!=='object'||types.isProxy(x)||![Object.prototype,null].includes(Object.getPrototypeOf(x))||Reflect.ownKeys(x).length!==names.length)DENY();
 const out=Object.create(null);for(const k of names){const d=Object.getOwnPropertyDescriptor(x,k);if(!d?.enumerable||!Object.hasOwn(d,'value'))DENY();out[k]=d.value;}return out;
}
function origin(x){
 if(typeof x!=='string'||x.length>256)return false;
 try{const u=new URL(x);return u.protocol==='https:'&&u.origin===x&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash&&/^[a-z0-9.-]+$/.test(u.hostname)&&!u.hostname.endsWith('.');}catch{return false;}
}
function realPathShape(x){
 if(typeof x!=='string'||x.length>512||!path.isAbsolute(x)||path.resolve(x)!==x||path.parse(x).root===x)return false;
 if(process.platform==='win32'&&!/^[A-Z]:\\/.test(x))return false;
 return x.slice(path.parse(x).root.length).split(path.sep).every(s=>s&&s!=='.'&&s!=='..'&&s.length<=255&&!/[<>:"\\|?*\x00-\x1f]/.test(s)&&!s.startsWith(' ')&&!/[ .]$/.test(s)&&! /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s));
}
function base(x,kind,n,clock,epoch){
 return Array.isArray(x)&&x.length===n&&x[0]===1&&x[1]===kind&&x[2]==='owner-local-unsigned'&&positive(x[3])&&x[3]===epoch&&time(x[4])&&time(x[5])&&x[4]<=clock&&clock<x[5]&&x[5]>x[4]&&x[5]-x[4]<=86400000;
}
function intentShape(x,clock,epoch){
 return base(x,'build-intent',22,clock,epoch)&&x.slice(6,8).every(v=>typeof v==='string'&&COMMIT.test(v))&&x.slice(8,14).every(hex)&&x[14]===ID.appId&&x[15]===ID.productName&&x[16]===ID.exeName&&x[17]===ID.nsisGuid&&x[18]===ID.profileNamespace&&origin(x[19])&&x[20]===x[19]&&hex(x[21]);
}
function promotionShape(x,clock,epoch){
 return base(x,'promotion',14,clock,epoch)&&x.slice(6,9).every(hex)&&positive(x[9])&&x[9]<=2*1024*1024*1024&&hex(x[10])&&x[11]===null&&hex(x[12])&&x[13]==='unsigned-local-no-update';
}
function installedShape(x,clock,epoch){
 return base(x,'installed',12,clock,epoch)&&hex(x[6])&&uuid(x[7])&&realPathShape(x[8])&&x[9]===ID.profileNamespace&&x[10]===ID.appId&&hex(x[11]);
}
// The caller must be a separately trusted external verifier. This evidence
// library cannot attest ACLs or monotonic protected state by accepting an
// arbitrary object's boolean, and is deliberately not a runtime resolver.
function authority(policy){
 if(!policy||types.isProxy(policy)||policy.revoked!==false||!positive(policy.epochFloor)||typeof policy.now!=='function'||!hex(policy.anchorFingerprint)||!hex(policy.approvedIntentDigest))DENY();
 const key=policy.publicKey;if(!(key instanceof crypto.KeyObject)||key.type!=='public'||key.asymmetricKeyType!=='ed25519')DENY();
 const der=key.export({format:'der',type:'spki'});
 if(crypto.createHash('sha256').update(der).digest('hex')!==policy.anchorFingerprint)DENY();
 const clock=policy.now();if(!time(clock))DENY();
 const expected=canonical(policy.expectedIntent);if(!intentShape(expected,clock,policy.epochFloor)||digest('build-intent',expected)!==policy.approvedIntentDigest)DENY();
 return {key,clock,epoch:policy.epochFloor,expected,approvedIntentDigest:policy.approvedIntentDigest};
}
function signed(kind,wire,state,shape){
 const snap=canonical(wire);if(!Array.isArray(snap)||snap.length!==2)DENY();
 const [x,s]=snap;if(!shape(x,state.clock,state.epoch)||typeof s!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(s))DENY();
 const sig=Buffer.from(s,'base64url');if(sig.length!==64||sig.toString('base64url')!==s||!crypto.verify(null,domainBytes(kind,x),state.key,sig))DENY();
 return x;
}
function intentProof(wire,state){
 const i=signed('build-intent',wire,state,intentShape);if(!equal(i,state.expected)||digest('build-intent',i)!==state.approvedIntentDigest)DENY();return i;
}
function promotionProof(wire,intent,state,policy){
 const p=signed('promotion',wire,state,promotionShape);
 if(p[6]!==digest('build-intent',intent)||p[4]<intent[4]||p[5]>intent[5]||!hex(policy.approvedPromotionDigest)||digest('promotion',p)!==policy.approvedPromotionDigest)DENY();
 return p;
}
function installedProof(wire,p,state,policy){
 const g=signed('installed',wire,state,installedShape);
 if(g[6]!==digest('promotion',p)||g[4]<p[4]||g[5]>p[5]||!hex(policy.approvedInstalledDigest)||digest('installed',g)!==policy.approvedInstalledDigest||g[7]!==policy.installInstanceId||g[8]!==policy.installPath)DENY();
 return g;
}
function verifyBuildIntent(wire,policy){
 try{const state=authority(policy),i=intentProof(wire,state);return Object.freeze({kind:'owner-local-build-intent-evidence',activation:false,epoch:i[3],intentDigest:digest('build-intent',i)});}catch{return null;}
}
function readApprovedRuntime(root,p){
 if(!realPathShape(root))DENY();
 const rows=readRuntimeInventory(root);if(rows.some(x=>x[0]===UNINSTALLER)||inventoryDigest(rows)!==p[7]||rows.find(x=>x[0]===ID.exeName)?.[2]!==p[12])DENY();
 return rows;
}
function verifyDetachedPromotion(proofs,policy,paths){
 try{
  const state=authority(policy),w=exactKeys(proofs,['intent','promotion','installed']),where=exactKeys(paths,['releaseRoot','runtimeRoot']),i=intentProof(w.intent,state),p=promotionProof(w.promotion,i,state,policy);
  if(!realPathShape(where.releaseRoot)||!realPathShape(where.runtimeRoot)||where.releaseRoot!==policy.releaseRoot||where.runtimeRoot!==policy.stagedRuntimeRoot)DENY();
  readApprovedRuntime(where.runtimeRoot,p);
  const rows=readRuntimeInventory(where.releaseRoot),installer=rows.find(x=>x[0]===INSTALLER),map=rows.find(x=>x[0]===INSTALLER+'.blockmap');
  if(rows.length!==2||installer?.[1]!==p[9]||installer?.[2]!==p[8]||map?.[2]!==p[10]||!map?.[1])DENY();
  // Synthetic byte fixtures are not actual NSIS/blockmap format, platform
  // signature, backend readiness or externally authorized install proof.
  return Object.freeze({kind:'owner-local-detached-evidence',activation:false,windowsAuthenticode:'unsigned',epoch:p[3],promotionDigest:digest('promotion',p)});
 }catch{return null;}
}
function verifyInstalledRuntime(proofs,policy){
 try{
  const state=authority(policy),w=exactKeys(proofs,['intent','promotion','installed']),i=intentProof(w.intent,state),p=promotionProof(w.promotion,i,state,policy),g=installedProof(w.installed,p,state,policy);
  // NSIS adds exactly this product-specific uninstaller after extracting the
  // staged runtime. The separately signed installed proof binds *all* bytes,
  // including that file. No generic executable exclusion or extra is allowed.
  const installedRows=readRuntimeInventory(g[8]),uninstaller=installedRows.find(x=>x[0]===UNINSTALLER);
  if(!uninstaller?.[1]||inventoryDigest(installedRows)!==g[11])DENY();
  const stagedRows=installedRows.filter(x=>x[0]!==UNINSTALLER);
  if(inventoryDigest(stagedRows)!==p[7]||stagedRows.find(x=>x[0]===ID.exeName)?.[2]!==p[12])DENY();
  return Object.freeze({kind:'owner-local-preview-evidence',activation:false,windowsAuthenticode:'unsigned',epoch:g[3],installedDigest:digest('installed',g),appId:i[14],profileNamespace:i[18],origin:i[19]});
 }catch{return null;}
}
/** Pure syntax validation only; does not confer authority or activation. */
function validatePhasePayload(kind,payload,clock,epoch){
 try{
  if(typeof kind!=='string'||!['build-intent','promotion','installed'].includes(kind))return false;
  const x=canonical(payload),shape={'build-intent':intentShape,promotion:promotionShape,installed:installedShape}[kind];
  return time(clock)&&positive(epoch)&&shape(x,clock,epoch)===true;
 }catch{return false;}
}
module.exports={verifyBuildIntent,verifyDetachedPromotion,verifyInstalledRuntime,validatePhasePayload};
