'use strict';
// Canonical tuple snapshot shared by the detached local owner preview proofs.
// This module never derives trust from a tuple, environment or caller label.
const crypto=require('node:crypto');
const {types}=require('node:util');
const fail=()=>{throw Error('Invalid owner-local preview proof');};
function canonical(value,{maxBytes=65536,maxNodes=10000}={}){
 if(Object.hasOwn(Array.prototype,'toJSON')||Object.hasOwn(Object.prototype,'toJSON'))fail();
 let nodes=0;
 function copy(v,depth){
  if(++nodes>maxNodes||depth>12||types.isProxy(v))fail();
  if(v===null||typeof v==='boolean')return v;
  if(typeof v==='number'){if(!Number.isSafeInteger(v)||v<0||Object.is(v,-0))fail();return v;}
  if(typeof v==='string'){if(v.length>65536||!v.isWellFormed())fail();return v;}
  if(!Array.isArray(v)||Object.getPrototypeOf(v)!==Array.prototype||v.length>100000||Reflect.ownKeys(v).length!==v.length+1)fail();
  const result=[];for(let i=0;i<v.length;i++){const d=Object.getOwnPropertyDescriptor(v,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))fail();result.push(copy(d.value,depth+1));}return result;
 }
 const snapshot=copy(value,0),json=JSON.stringify(snapshot);
 if(Buffer.byteLength(json,'utf8')>maxBytes)fail();
 return snapshot;
}
const KINDS=new Set(['build-intent','promotion','installed','inventory']);
function domainBytes(kind,value,limits){
 if(!KINDS.has(kind))fail();
 return Buffer.concat([Buffer.from('aimagic/test17/local-owner/v1/'+kind+'\0','ascii'),Buffer.from(JSON.stringify(canonical(value,limits)),'utf8')]);
}
const digest=(kind,value,limits)=>crypto.createHash('sha256').update(domainBytes(kind,value,limits)).digest('hex');
module.exports={canonical,domainBytes,digest};
