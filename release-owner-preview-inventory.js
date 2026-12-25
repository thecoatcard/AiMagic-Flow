'use strict';
// Read-only observation, not authority: the separately protected external
// verifier must establish the immutable install-root ACL and current grant.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {canonical,digest}=require('./release-owner-preview-wire');
const MAX_FILES=20000,MAX_FILE=512*1024*1024,MAX_TOTAL=2*1024*1024*1024;
const LIMITS=Object.freeze({maxBytes:8*1024*1024,maxNodes:MAX_FILES*5+1});
const denyDir=/^(?:test|tests|scripts|docs|\.git|\.github|\.agents|\.claude|\.vscode|flow-engine-src|dist)$/i;
const denyFile=/^(?:release-trust|flow-note-sync|flow-sync-(?:core|chain|journal|transport))\.js$/i;
const secret=/(?:^\.env(?:\.|$)|\.(?:pfx|p12|pem|key|map)$|(?:^|[-_.])(?:credential|secrets?)(?:[-_.]|$))/i;
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const error=()=>{throw Error('Unsafe or incomplete installed runtime inventory');};
function relativeName(name){
 if(typeof name!=='string'||!name||name.length>1024)error();
 for(const part of name.split('/')){
  if(!part||part==='.'||part==='..'||part.length>255||! /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(part)||/[<>:"\\|?*]/.test(part)||part.endsWith('.')||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)||denyDir.test(part)||denyFile.test(part)||secret.test(part))error();
 }
 return name;
}
function validateInventory(rows){
 const copy=canonical(rows,LIMITS);if(!Array.isArray(copy)||!copy.length||copy.length>MAX_FILES)error();
 const names=new Set();let total=0,prior='';
 for(const row of copy){if(!Array.isArray(row)||row.length!==3)error();const [name,size,sha]=row;relativeName(name);if(name<=prior||names.has(name.toLowerCase())||!Number.isSafeInteger(size)||size<0||size>MAX_FILE||(total+=size)>MAX_TOTAL||!hex(sha))error();prior=name;names.add(name.toLowerCase());}
 return copy;
}
function inventoryDigest(rows){return digest('inventory',validateInventory(rows),LIMITS);}
let attrs;
function noReparse(p){
 if(process.platform==='win32'){
  if(!attrs){const koffi=require('koffi'),kernel=koffi.load('kernel32.dll');attrs=kernel.func('GetFileAttributesW','uint32_t',['str16']);}
  const flags=attrs(p);if(!Number.isInteger(flags)||flags===0xffffffff||(flags&0x400)!==0)error();
 }
 if(fs.realpathSync.native(p)!==p)error();
}
function stat(p,dir){
 noReparse(p);const s=fs.lstatSync(p,{bigint:true});
 if(s.isSymbolicLink()||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1n))error();
 return s;
}
const same=(a,b)=>['dev','ino','mode','nlink','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
function readRuntimeInventory(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||path.parse(root).root===root)error();
 // Check every ancestor, not merely the final directory, for aliases/reparse.
 let current=path.parse(root).root;
 for(const component of root.slice(current.length).split(path.sep)){current=path.join(current,component);noReparse(current);}
 const rows=[],seen=new Set();let total=0,count=0;
 const remember=name=>{relativeName(name);const fold=name.toLowerCase();if(seen.has(fold)||++count>MAX_FILES*2)error();seen.add(fold);};
 const hashFile=(file,name,seenStat)=>{
  if(seenStat.size>BigInt(MAX_FILE)||seenStat.size<0n||(total+=Number(seenStat.size))>MAX_TOTAL||rows.length>=MAX_FILES)error();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
   const first=fs.fstatSync(fd,{bigint:true});if(!first.isFile()||first.nlink!==1n||!same(seenStat,first))error();
   const h=crypto.createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);let remaining=Number(first.size);
   while(remaining){const n=fs.readSync(fd,buf,0,Math.min(remaining,buf.length),null);if(n<=0)error();h.update(buf.subarray(0,n));remaining-=n;}
   if(fs.readSync(fd,buf,0,1,null)!==0||!same(first,fs.fstatSync(fd,{bigint:true}))||!same(first,stat(file,false)))error();
   rows.push([name,Number(first.size),h.digest('hex')]);
  }finally{fs.closeSync(fd);}
 };
 const walk=(dir,prefix='',depth=0)=>{
  if(depth>32)error();const before=stat(dir,true),names=fs.readdirSync(dir).sort();if(!names.length)error();
  for(const entry of names){const name=prefix?prefix+'/'+entry:entry;remember(name);const file=path.join(dir,entry);noReparse(file);const s=fs.lstatSync(file,{bigint:true});if(s.isDirectory()&&!s.isSymbolicLink())walk(file,name,depth+1);else hashFile(file,name,stat(file,false));}
  if(!same(before,stat(dir,true))||JSON.stringify(names)!==JSON.stringify(fs.readdirSync(dir).sort()))error();
 };
 walk(root);rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);return validateInventory(rows);
}
module.exports={readRuntimeInventory,inventoryDigest,validateInventory,relativeName};
