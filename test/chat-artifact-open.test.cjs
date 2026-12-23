'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {makeStore}=require('../chat-artifacts');
const {createArtifactOpener,safeName}=require('../chat-artifact-open');
async function fixture(t, options={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'flow-open-test-'));
 let account='alice',generation=1,now=1000,focus=true,visible=true,opened=[];
 const store=makeStore({owner:()=>account,now:()=>now,render:async(plan)=>Buffer.from(plan.text||'sample')});
 const card=await store.create(JSON.stringify({filename:'notes.txt',text:'hello'}),'txt');
 const win={webContents:{mainFrame:{}},isFocused:()=>focus,isVisible:()=>visible};
 const event={sender:win.webContents,senderFrame:win.webContents.mainFrame};
 const managed=path.join(root,'managed');
 const opener=createArtifactOpener({store,getWindow:()=>win,getGeneration:()=>generation,root:managed,now:()=>now,ttlMs:200,maxCopies:2,openPath:async f=>{opened.push(f);assert.equal(await fs.readFile(f,'utf8'),'hello');return '';},...options});
 t.after(async()=>{await opener.sweep();for(const d of await fs.readdir(managed).catch(()=>[])){for(const n of await fs.readdir(path.join(managed,d)).catch(()=>[]))await fs.chmod(path.join(managed,d,n),0o600).catch(()=>{});} await fs.rm(root,{recursive:true,force:true});});
 return {opener,card,event,win,managed,store,opened,setAccount:a=>{account=a;},setGeneration:n=>{generation=n;},setNow:n=>{now=n;},focus:f=>{focus=f;},visible:v=>{visible=v;}};
}
test('only opaque signed-owner artifact IDs from focused main frame open the read-only exact local copy',async t=>{
 const h=await fixture(t);
 assert.equal((await h.opener.handle({sender:{},senderFrame:{}},h.card.id)).ok,false);
 assert.equal((await h.opener.handle({sender:h.win.webContents,senderFrame:{}},h.card.id)).ok,false);
 h.focus(false);assert.equal((await h.opener.handle(h.event,h.card.id)).ok,false);h.focus(true);
 h.visible(false);assert.equal((await h.opener.handle(h.event,h.card.id)).ok,false);h.visible(true);
 for(const id of ['C:\\Users\\file.exe',{id:h.card.id},'../notes.txt'])assert.equal((await h.opener.handle(h.event,id)).ok,false);
 h.setAccount('bob');assert.equal((await h.opener.handle(h.event,h.card.id)).ok,false);h.setAccount('alice');
 assert.equal((await h.opener.handle(h.event,h.card.id)).ok,true);
 assert.equal(h.opened.length,1);assert.equal(path.basename(h.opened[0]),h.card.name);assert.ok(h.opened[0].startsWith(h.managed+path.sep));
 const stat=await fs.stat(h.opened[0]);assert.equal(stat.mode&0o200,0);
 h.setNow(1300);assert.equal(await h.opener.sweep(),0);await assert.rejects(fs.stat(h.opened[0]),{code:'ENOENT'});
 assert.equal((await h.store.read(h.card.id)).bytes.toString(),'hello','cleanup never alters encrypted artifact');
});
test('failed association, concurrent opens, stale generation, deleted artifact and quota are safe',async t=>{
 let resolve,entered;const started=new Promise(r=>entered=r);
 const h=await fixture(t,{openPath:async()=>{entered();return new Promise(r=>resolve=r);}});
 const pending=h.opener.handle(h.event,h.card.id);await started;
 assert.equal((await h.opener.handle(h.event,h.card.id)).ok,false);
 h.setGeneration(2);resolve('');assert.equal((await pending).cancelled,true);assert.equal(await h.opener.sweep(),0);
 const f=await fixture(t,{openPath:async()=> 'no default association'});
 const bad=await f.opener.handle(f.event,f.card.id);assert.equal(bad.ok,false);assert.match(bad.error,/default app/);assert.equal(await f.opener.sweep(),0);
 f.store.remove(f.card.id);assert.equal((await f.opener.handle(f.event,f.card.id)).ok,false);
 const max=await fixture(t,{maxCopies:1});assert.equal((await max.opener.handle(max.event,max.card.id)).ok,true);assert.equal((await max.opener.handle(max.event,max.card.id)).ok,false);
});
test('startup sweeps only managed copies and logout invalidates in-flight reads',async t=>{
 const h=await fixture(t);
 await h.opener.sweep();
 const old=path.join(h.managed,'open-'+require('node:crypto').randomUUID());await fs.mkdir(old);await fs.writeFile(path.join(old,'old.txt'),'old');
 const unrelated=path.join(h.managed,'unrelated.txt');await fs.writeFile(unrelated,'keep');
 await h.opener.sweep();await assert.rejects(fs.stat(old),{code:'ENOENT'});assert.equal(await fs.readFile(unrelated,'utf8'),'keep');
 let unblock,entered;const started=new Promise(r=>entered=r);
 const store={card:h.store.card,read:async id=>{entered();await new Promise(r=>unblock=r);return h.store.read(id);}};
 let called=false;
 const opener=createArtifactOpener({store,getWindow:()=>h.win,getGeneration:()=>1,root:h.managed,now:()=>1000,openPath:async()=>{called=true;return '';}});
 const pending=opener.handle(h.event,h.card.id);await started;opener.clear();unblock();assert.equal((await pending).cancelled,true);assert.equal(called,false);
 // remove the deliberately unrelated fixture file before fixture teardown
 await fs.unlink(unrelated);
});
test('only supported document extensions and safe names are accepted',()=>{
 for(const format of ['pdf','docx','pptx','xlsx','csv','txt','json'])assert.equal(safeName('notes.'+format,format),true);
 for(const name of ['notes.exe','notes.cmd','../notes.txt','CON.txt','notes.txt.lnk','notes.txt:evil','notes .txt','notes..txt'])assert.equal(safeName(name,'txt'),false,name);
 assert.equal(safeName('notes.exe','exe'),false);
});

test('deleting a generated artifact revokes only its managed preview copy',async t=>{
 const h=await fixture(t);
 assert.equal((await h.opener.handle(h.event,h.card.id)).ok,true);
 const other=await h.store.create(JSON.stringify({filename:'other.txt',text:'hello'}),'txt');
 assert.equal((await h.opener.handle(h.event,other.id)).ok,true);
 assert.equal(h.store.remove(h.card.id),true);
 h.opener.revoke(h.card.id);await h.opener.sweep();
 await assert.rejects(fs.stat(h.opened[0]),{code:'ENOENT'});
 assert.equal(await fs.readFile(h.opened[1],'utf8'),'hello');
 assert.equal((await h.opener.handle(h.event,h.card.id)).ok,false);
});

