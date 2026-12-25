'use strict';
const {createHash}=require('node:crypto');
const manifestPin="b50eceddd5e1fb338760c8e83961818802a2c560df1bab7654341bfe2a6d6442";
const knownRoles=Object.freeze(['artifact:pdf','artifact:docx','artifact:pptx','artifact:xlsx','artifact:csv','artifact:txt','artifact:json','visual:render','public:research','connected:gmail:read','connected:notion:read','connected:googlesheets:read','connected:evidence:read']);
const modes=Object.freeze(['chat','voice','quick']);
const stages=Object.freeze(['planning','execution','synthesis']);
const normalText=v=>typeof v==='string'?v.replace(/\r\n/g,'\n'):v;
// Digest pins the actual local reviewed advisory text and selection metadata,
// not an external source claim or a hash of user input.
function skillDigest(s){
 const payload=[s.id,s.version,s.name,s.description,s.category,s.toolkit,s.format||null,
  [...s.permissions],s.defaultInstalled===true,s.defaultEnabled??true,s.trigger?String(s.trigger):null,normalText(s.note)];
 return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
function validateManifest(definitions,manifest){
 const found=new Map();try{if(!manifest||createHash("sha256").update(JSON.stringify(manifest)).digest("hex")!==manifestPin||manifest?.schemaVersion!==1||!Array.isArray(manifest.entries)||manifest.entries.length!==definitions.length)return found;
 const seen=new Set();
 for(const entry of manifest.entries){
  const keys=['id','revision','source','digest','anyRoles','modes','stages'];
  if(!entry||Object.keys(entry).sort().join('|')!==keys.sort().join('|')||seen.has(entry.id)||typeof entry.id!=='string'||!/^[-a-z0-9]+$/.test(entry.id)||!/^1\.[0-9]+\.0$/.test(entry.revision)||!['flow-curated','flow-adapted-anthropic-719bc4d'].includes(entry.source)||!/^[a-f0-9]{64}$/.test(entry.digest)||!Array.isArray(entry.anyRoles)||entry.anyRoles.some(r=>!knownRoles.includes(r))||!Array.isArray(entry.modes)||!entry.modes.length||entry.modes.some(m=>!modes.includes(m))||!Array.isArray(entry.stages)||!entry.stages.length||entry.stages.some(m=>!stages.includes(m)))return new Map();
  const s=definitions.find(s=>s.id===entry.id);if(!s||s.version!==entry.revision||skillDigest(s)!==entry.digest)return new Map();
  seen.add(entry.id);found.set(entry.id,Object.freeze({...entry,anyRoles:Object.freeze([...entry.anyRoles]),modes:Object.freeze([...entry.modes]),stages:Object.freeze([...entry.stages])}));
 }
 return found;}catch{return new Map();} }
function capabilityAvailable(entry,{roles,mode='chat',stage='execution'}={}){
 if(!entry||!entry.modes.includes(mode)||!entry.stages.includes(stage)||!Array.isArray(roles)||roles.some(r=>!knownRoles.includes(r)))return false;
 if(!entry.anyRoles.length)return true;
 return entry.anyRoles.some(r=>roles.includes(r));
}
module.exports={knownRoles,modes,stages,skillDigest,validateManifest,capabilityAvailable};




