'use strict';
// G2 B1 is an isolated, host-authorized fixture lane. Model plans describe
// ordering only; they cannot supply tool arguments, permissions or evidence.
const {types}=require('node:util');
const fail=()=>Object.assign(Error('Connected read plan is unavailable or outside the approved scope.'),{code:'FLOW_G2_SCOPE'});
const ref=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
function object(v,keys){
 if(!v||typeof v!=='object'||types.isProxy(v)||Object.getPrototypeOf(v)!==Object.prototype)throw fail();
 const d=Object.getOwnPropertyDescriptors(v),actual=Reflect.ownKeys(d);
 if(actual.length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!d[k].enumerable||!Object.hasOwn(d[k],'value')))throw fail();
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function array(v,min,max){
 if(!Array.isArray(v)||types.isProxy(v)||Object.getPrototypeOf(v)!==Array.prototype||
 Object.hasOwn(Array.prototype,'toJSON')||Object.hasOwn(Object.prototype,'toJSON')||v.length<min||v.length>max)throw fail();
 const d=Object.getOwnPropertyDescriptors(v);
 if(Reflect.ownKeys(d).length!==v.length+1)throw fail();
 return Array.from({length:v.length},(_,i)=>{
  if(!Object.hasOwn(d,i)||!d[i].enumerable||!Object.hasOwn(d[i],'value'))throw fail();
  return d[i].value;
 });
}
function validateConnectedPlan(raw,approved){
 const grants=array(approved,2,4).map(g=>object(g,['grantRef','selectorRef']));
 if(grants.some(g=>!ref(g.grantRef)||!ref(g.selectorRef))||new Set(grants.map(g=>g.grantRef)).size!==grants.length||new Set(grants.map(g=>g.selectorRef)).size!==grants.length)throw fail();
 const p=object(raw,['v','steps','outputId']);
 if(p.v!==1||!id(p.outputId))throw fail();
 const steps=array(p.steps,3,5).map(s=>{
  const row=object(s,['id','kind','dependsOn','grantRef','selectorRef']);
  if(!id(row.id))throw fail();
  return {...row,dependsOn:array(row.dependsOn,0,4)};
 });
 if(steps.length!==grants.length+1||new Set(steps.map(s=>s.id)).size!==steps.length)throw fail();
 const roots=steps.slice(0,-1),join=steps.at(-1),used=new Set();
 for(const root of roots){
  const scope=grants.find(g=>g.grantRef===root.grantRef&&g.selectorRef===root.selectorRef);
  if(root.kind!=='connected_read'||root.dependsOn.length!==0||!scope||used.has(scope.grantRef))throw fail();
  used.add(scope.grantRef);
 }
 if(join.id!==p.outputId||join.kind!=='model_join'||join.grantRef!==null||join.selectorRef!==null||join.dependsOn.length!==roots.length||join.dependsOn.some((dep,i)=>dep!==roots[i].id))throw fail();
 return {v:1,steps,outputId:join.id};
}
module.exports={validateConnectedPlan};
