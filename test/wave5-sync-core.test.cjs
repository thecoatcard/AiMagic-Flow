'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID,randomBytes}=require('node:crypto');
const core=require('../flow-sync-core');
const S=['https://sync-fixture.invalid','111111111111111111111111','flow',randomUUID(),'note'];
test('strict canonical signed ciphertext decrypts only exact scope/member/epochs and AAD; plaintext never wire',()=>{
 const a=core.createDevice(randomUUID(),randomUUID()),key=randomBytes(32),h=[1,S,a.member[1],a.member[0],1,1,1,randomUUID(),randomUUID(),'put',0,null,0,core.genesisHead([1,S,a.member,1,1,1])];
 const E=core.sealNote({header:h,plain:[1,'synthetic note',1798185600000],key,device:a});
 assert.equal(JSON.stringify(E).includes('synthetic note'),false);assert.deepEqual(core.openNote({envelope:E,key,member:a.member,scope:S,epochs:[1,1,1]}),[1,'synthetic note',1798185600000]);
 const altered=structuredClone(E);altered[0][4]=2;assert.throws(()=>core.openNote({envelope:altered,key,member:a.member,scope:S,epochs:[1,1,1]}));assert.throws(()=>core.openNote({envelope:E,key:randomBytes(32),member:a.member,scope:S,epochs:[1,1,1]}));
 assert.throws(()=>core.sealNote({header:h,plain:[1,'\ud800',1798185600000],key,device:a}));
});
test('ephemeral X25519 wrap binds exact member, scope, epochs and separate pairing domain',()=>{
 const a=core.createDevice(randomUUID(),randomUUID()),b=core.createDevice(randomUUID(),randomUUID()),key=randomBytes(32),wrap=core.wrapSecret({scope:S,epochs:[1,2,1],recipient:a.member,secret:key});
 assert.deepEqual(core.unwrapSecret({wrap,device:a,scope:S,epochs:[1,2,1]}),key);assert.throws(()=>core.unwrapSecret({wrap,device:b,scope:S,epochs:[1,2,1]}));assert.throws(()=>core.unwrapSecret({wrap,device:a,scope:S,epochs:[1,3,1]}));assert.throws(()=>core.unwrapSecret({wrap,device:a,scope:S,epochs:[1,2,1],pairing:true}));
});

test('independent A15 exact canonical note, genesis and signed request vector',()=>{
 const S=['https://sync-fixture.invalid','0123456789abcdef01234567','flow','11111111-1111-4111-8111-111111111111','note'],install='22222222-2222-4222-8222-222222222222',dev='33333333-3333-4333-8333-333333333333',op='44444444-4444-4444-8444-444444444444',rec='55555555-5555-4555-8555-555555555555';
 const M=[dev,install,'MCowBQYDK2VwAyEAA6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg','MCowBQYDK2VuAyEANYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ'],g=core.genesisHead([1,S,M,1,1,1]);
 assert.equal(g,'7118865545affdbd5008d83a824fb349ad30a2119cb8bc4ef4d29d5279da3b0a');assert.equal(core.fingerprint(M),'d5ad42b7d464f5885163f14b2e452ac5d17afbc3230126744d3fb7ebb97e84a5');
 const h=[1,S,install,dev,1,1,1,op,rec,'put',0,null,0,g],e=[h,'YGFiY2RlZmdoaWpr','9xklJ0H96NJ88xwWa-kobjUMrXBx_Tgu7t5jWA9s51-YD0iTm297aQ1-ggQqGTkSzx5YekV2nYRVSw','_QDw0Jdygp7VC17td3LhFA','gnCFXDxuzJb7eWDCSmrwFmeChqvBxB091zAVjHdrMT6Kvtt0RcSu2xsgU1JKnPPLx_ch3aE9czY42qIZhbuQBA'];
 const key=Buffer.from(Array.from({length:32},(_,i)=>0x40+i));assert.deepEqual(core.openNote({envelope:e,key,member:M,scope:S,epochs:[1,1,1]}),[1,'Fixture note: Café नमस्ते',1798185600000]);
 assert.equal(core.recordDigest(e),'d6c4ec3baae67d2ce7725127386d38241dd68cd5440d121af2a4db854773be4f');assert.equal(core.nextHead(g,1,e),'619ae904bc0228417b34c53d0e15a0ff7b10e57d9528663c9dd58669b6cfc829');
 const r=[1,'POST','/v1/sync-fixture/push',S,install,dev,1,1,1,'66666666-6666-4666-8666-666666666666',1798185605000,core.digest('request-body',e)];assert.equal(r[11],'2b2c1a79cfb4fcfcee1c7ee7f58b5e0d25cf46e6e0ff4321782b390c0fb40c5e');assert.equal(core.verify('request',r,'Es0gkCT6kowYO_LfrAW7ncrTO2l3FWA03-i8kGJ7AwM8ozQAgWMbxv86a2RPoIVF2yOrHF5wT1j-38hJL3LFBg',M[2]),true);
});

test('canonical signing rejects accessors, sparse or exotic arrays, toJSON, negative zero and unapproved routes',()=>{
 let read=0;const evil=[];Object.defineProperty(evil,'0',{enumerable:true,get(){read++;return read===1?'first':'second';}});evil.length=1;assert.throws(()=>core.bytes('note-op',evil));assert.equal(read,0);
 assert.throws(()=>core.bytes('note-op',[-0]));assert.throws(()=>core.bytes('note-op',Array(2)));const foreign=[1];Object.setPrototypeOf(foreign,Object.create(Array.prototype));assert.throws(()=>core.bytes('note-op',foreign));const replacement=[1];Object.defineProperty(replacement,'toJSON',{value:()=>['different']});assert.throws(()=>core.bytes('note-op',replacement));assert.throws(()=>core.bytes('note-op',new Proxy([1],{})));
 const a=core.createDevice(randomUUID(),randomUUID()),common={path:'/v1/sync-fixture/status',scope:S,device:a,epochs:[1,1,1],expiryMs:Date.now()+5000,body:[]};assert.throws(()=>core.request({method:'GET',...common}));assert.throws(()=>core.request({method:'POST',...common,path:'/v1/sync-fixture/anything'}));
 const key=randomBytes(32),h=[1,S,a.member[1],a.member[0],1,1,1,randomUUID(),randomUUID(),'put',0,null,0,core.genesisHead([1,S,a.member,1,1,1])],e=core.sealNote({header:h,plain:[1,'fixture',1798185600000],key,device:a});assert.throws(()=>core.openNote({envelope:e,key,member:a.member,scope:[...S.slice(0,3),randomUUID(),'note'],epochs:[1,1,1]}));assert.throws(()=>core.openNote({envelope:e,key,member:a.member,scope:S,epochs:[1,2,1]}));
});
