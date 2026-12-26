'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createOwnerSession}=require('../flow-owner-session');
const {createPrivateWorkflowScope}=require('../flow-private-workflows');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
test('private workflow records partition by verified immutable owner, and stale exact lease cannot access either owner',t=>{
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'flow-w2-vault-'));t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'install-A'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync();
 const scope=createPrivateWorkflowScope({root:path.join(parent,'verified-v2'),session,crypto});
 const av=scope.bind(a);av.put('task','task-1',{value:'A'});
 const legacy=path.join(parent,'legacy');fs.mkdirSync(legacy);fs.writeFileSync(path.join(legacy,'sentinel'),'untouched');
 identity={...identity,accountId:'B',installationId:'install-B'};const b=session.sync();
 const bv=scope.bind(b);assert.equal(bv.get('task','task-1'),null);bv.put('task','task-1',{value:'B'});
 assert.throws(()=>av.get('task','task-1'));assert.throws(()=>av.put('task','task-1',{value:'stale'}));assert.throws(()=>av.remove('task','task-1'));
 identity={...identity,accountId:'A',installationId:'install-A2'};const a2=session.sync();
 assert.deepEqual(scope.bind(a2).get('task','task-1'),{value:'A'});assert.throws(()=>av.get('task','task-1'));
 assert.equal(fs.readFileSync(path.join(legacy,'sentinel'),'utf8'),'untouched');
 identity=null;session.sync();assert.throws(()=>scope.bind(a2));
});
test('strict per-run CAS and corruption never downgraded to absent, owner may not replay stale revision',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-w2-cas-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const session=createOwnerSession({identity:()=>({issuer:'https://fixture.example',accountId:'A',installationId:'i-A'})}),lease=session.sync();
 const scope=createPrivateWorkflowScope({root,session,crypto}),runs=scope.workflowStore;
 const id='12345678-1234-4123-a123-123456789abc';assert.equal(runs.load(lease,id),null);
 assert.equal(runs.compareAndSet(lease,id,0,{state:'run'}),1);assert.deepEqual(runs.load(lease,id),{revision:1,value:{state:'run'}});
 assert.throws(()=>runs.compareAndSet(lease,id,0,{state:'retry'}));
 const record=fs.readdirSync(root,{recursive:true}).find(x=>x.endsWith('.bin'));fs.writeFileSync(path.join(root,record),'damaged');
 assert.throws(()=>runs.load(lease,id));assert.throws(()=>runs.compareAndSet(lease,id,0,{state:'retry'}));
});

test('actual main artifact IPC checks trusted frame and exact owner revision before opening, previewing or deletion',async()=>{
 const vm=require('node:vm'),main=fs.readFileSync(require.resolve('../main.js'),'utf8');
 const source=main.slice(main.indexOf('function artifactReceiptCurrent('),main.indexOf('const skills = createSkills('))+main.slice(main.indexOf('  const privateArtifactCall='),main.indexOf("  ipcMain.handle('skills:list'"));
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'i-A'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync(),trusted={},handlers={},calls=[];
 const bytes=Buffer.from('fixture'),sha256=require('node:crypto').createHash('sha256').update(bytes).digest('hex'),planDigest='a'.repeat(64),manifestDigest='b'.repeat(64);
 const card=id=>({id,name:'fixture.pdf',format:'pdf'});let corrupt=false,corruptAtPublish=false;
 const store={card:id=>{calls.push(['card',id]);return card(id);},preview:id=>calls.push(['preview',id]),remove:id=>{calls.push(['remove',id]);return true;},
  bundleProof:id=>{calls.push(['proof',id]);return {id,sha256,planDigest,manifestDigest};},
  receipt:(id,expected)=>{calls.push(['receipt',id]);return !corrupt&&expected.sha256===sha256&&expected.planDigest===planDigest&&expected.manifestDigest===manifestDigest?{artifactId:id,sha256,planDigest,manifestDigest,bytes:bytes.length}:null;},
  read:async id=>{calls.push(['read',id]);return {card:card(id),bytes,validation:{sha256},planDigest,manifestDigest};}};
 let resolveDialog;
 vm.runInNewContext(source,{require,ipcMain:{handle:(name,fn)=>handlers[name]=fn},fromMainWindow:e=>e===trusted,engineOwnerSession:session,
  privateWorkflows:{withLease:(_lease,fn)=>fn()},artifactStoreFor:()=>store,artifactOpener:{revoke:id=>calls.push(['revoke',id]),handle:async(_e,id)=>calls.push(['open',id])},
  win:{isVisible:()=>true,isFocused:()=>true},path,app:{getPath:()=>os.tmpdir()},dialog:{showSaveDialog:()=>new Promise(r=>{resolveDialog=r;})},engineOwnerStore:{exportOwned:async(_lease,_target,_bytes,{canPublish})=>{if(corruptAtPublish)corrupt=true;calls.push(['publish-guard']);if(!canPublish())throw Error('stale native receipt');calls.push(['export']);}}});
 assert.equal(handlers['chat:file-info'](trusted,'fixture',null),null);assert.equal(handlers['chat:preview-slide']({},'fixture',0,a.epoch),null);
 assert.equal(handlers['chat:delete-file'](trusted,'fixture',undefined),false);assert.deepEqual(calls,[]);
 const saving=handlers['chat:download-file'](trusted,'fixture',a.epoch);while(!resolveDialog)await new Promise(resolve=>setImmediate(resolve));const preflight=[['proof','fixture'],['receipt','fixture'],['read','fixture'],['receipt','fixture']];assert.deepEqual(calls,preflight);
 identity={...identity,accountId:'B',installationId:'i-B'};const b=session.sync();resolveDialog({canceled:false,filePath:path.join(os.tmpdir(),'never-written.pdf')});
 const result=await saving;assert.equal(result.cancelled,true);assert.deepEqual(calls,preflight);
 assert.equal(handlers['chat:file-info'](trusted,'fixture',a.epoch),null);
 await handlers['chat:open-file'](trusted,'fixture',b.epoch);assert.deepEqual(calls.at(-1),['open','fixture']);
 resolveDialog=null;corruptAtPublish=true;const race=handlers['chat:download-file'](trusted,'fixture',b.epoch);while(!resolveDialog)await new Promise(resolve=>setImmediate(resolve));
 resolveDialog({canceled:false,filePath:path.join(os.tmpdir(),'never-written.pdf')});
 const blocked=await race;assert.equal(blocked.ok,false);assert.ok(calls.some(row=>row[0]==='publish-guard'));assert.ok(!calls.some(row=>row[0]==='export'));
});
test('async-local task adapter retains original exact lease across owner transition',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-w2-local-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let identity={issuer:'https://fixture.example',accountId:'A',installationId:'i-A'};
 const session=createOwnerSession({identity:()=>identity}),a=session.sync(),scope=createPrivateWorkflowScope({root,session,crypto});
 let resume;const pending=scope.withLease(a,async()=>{await new Promise(r=>{resume=r;});return scope.current().get('task','fixture');});
 identity={...identity,accountId:'B'};const b=session.sync();scope.bind(b).put('task','fixture',{newOwner:'B'});resume();
 await assert.rejects(pending);assert.throws(()=>scope.current());
});

test('preload never relabels delayed raw code or SVG from A as current B or later A lease',async()=>{
 const vm=require('node:vm'),src=fs.readFileSync(require.resolve('../preload.js'),'utf8');
 const handlers={},world={},writes=[];let revision=1;
 const ipcRenderer={on:(ch,fn)=>{(handlers[ch]??=[]).push(fn);},invoke:async(channel,...args)=>{if(channel==='owner:revision')return revision;writes.push([channel,...args]);return {ok:true};},send:()=>{}};
 vm.runInNewContext(src,{require:()=>({contextBridge:{exposeInMainWorld:(name,value)=>{world[name]=value;}},ipcRenderer}),globalThis:{},Promise});
 const svg={kind:'diagram',name:'old.svg',content:'<svg>old A</svg>'},code={kind:'code',name:'old.js',content:'private A'};
 for(const [next,old] of [[2,1],[3,1]]){revision=next;for(const listener of handlers['auth:session-changed'])listener({}, {privateStorageRevision:next});
  for(const payload of [svg,code])await assert.rejects(world.api.downloadChatAsset(payload,old));
  await assert.rejects(world.api.downloadChatAsset(code));
 }
 assert.equal(writes.length,0);
 await world.api.downloadChatAsset({...code,content:'current A'},3);assert.equal(writes.length,1);assert.equal(writes[0].at(-1),3);
});
