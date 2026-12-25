'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateConnectedPlan}=require('../flow-connected-workflow');
const ref=n=>Buffer.alloc(32,n).toString('base64url');
const grants=[{grantRef:ref(1),selectorRef:ref(2)},{grantRef:ref(3),selectorRef:ref(4)}];
const plan={v:1,steps:[{id:'a',kind:'connected_read',dependsOn:[],...grants[0]},{id:'b',kind:'connected_read',dependsOn:[],...grants[1]},{id:'join',kind:'model_join',dependsOn:['a','b'],grantRef:null,selectorRef:null}],outputId:'join'};
test('model graph can only order exact preapproved independent roots and one final join',()=>{
 assert.deepEqual(validateConnectedPlan(plan,grants),plan);
 for(const edit of [
  p=>p.steps[0].grantRef=ref(9),
  p=>p.steps[0].dependsOn=['b'],
  p=>p.steps[1].kind='reviewed_action',
  p=>p.steps[1].selectorRef=p.steps[0].selectorRef,
  p=>p.steps[2].dependsOn=['a'],
  p=>p.steps[2].toolProfile='flow_apps',
  p=>p.steps[0].id='__proto__',
  p=>p.steps.push(p.steps[1]),
  p=>p.steps[0].args={query:'private'},
 ]){const p=structuredClone(plan);edit(p);assert.throws(()=>validateConnectedPlan(p,grants));}
});
test('canonical shape rejects getter or proxy before evaluating untrusted data',()=>{
 let reads=0;const p=structuredClone(plan);Object.defineProperty(p.steps[0],'grantRef',{enumerable:true,get(){reads++;return grants[0].grantRef}});
 assert.throws(()=>validateConnectedPlan(p,grants));assert.equal(reads,0);
 assert.throws(()=>validateConnectedPlan(new Proxy(plan,{}),grants));
});
