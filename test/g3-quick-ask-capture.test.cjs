'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createAskDraftCapture}=require('../flow-engine-src/src/desktop/ask-draft-capture');
test('explicit preadmission mode only: exact capture, owner, and finalized original text',()=>{
 const lease={epoch:1};let current=lease;
 const source=createAskDraftCapture({isCurrent:l=>l===current});
 const normal=source.begin(lease);
 assert.equal(source.claim(normal,'Ordinary question',lease,'finalized_stt'),'ordinary');
 assert.equal(normal.chooseDraft(),false);
 assert.equal(normal.readReady(),null);
 const selected=source.begin(lease);
 assert.equal(selected.chooseDraft(),true);
 assert.equal(source.claim(selected,'Create a PDF on Java streams.',lease,'finalized_stt'),'draft');
 assert.equal(selected.readReady().text,'Create a PDF on Java streams.');
 assert.equal(source.claim(selected,'Different question',lease,'finalized_stt'),'denied');
 assert.equal(selected.readReady().text,'Create a PDF on Java streams.');
 current={epoch:2};assert.equal(selected.readReady(),null);
 current={epoch:3};assert.equal(selected.chooseDraft(),false);
});
test('cancel, supersession, forged capture, foreign STT lease and oversized input fail closed',()=>{
 const lease={epoch:1},source=createAskDraftCapture({isCurrent:l=>l===lease});
 const old=source.begin(lease);old.chooseDraft();
 const active=source.begin(lease);active.chooseDraft();
 assert.equal(source.claim(old,'old',lease,'finalized_stt'),'denied');
 assert.equal(source.claim({...active},'fake',lease,'finalized_stt'),'denied');
 assert.equal(source.claim(active,'wrong lease',{epoch:1},'finalized_stt'),'denied');
 active.revoke();assert.equal(source.claim(active,'cancelled',lease,'finalized_stt'),'denied');
 const over=source.begin(lease);over.chooseDraft();assert.equal(source.claim(over,'x'.repeat(8193),lease,'finalized_stt'),'denied');assert.equal(over.readReady(),null);
 const bad=source.begin(lease);bad.chooseDraft();assert.equal(source.claim(bad,'\ud800',lease,'finalized_stt'),'denied');
});

test('actual finalized Dictation draft mode bypasses Ask, memory/delegate and answer/insertion adapters',async()=>{
 const {load}=require('../flow-engine-src/test-support/load.cjs');
 const {Dictation}=load('src/desktop/dictation.js');
 const lease={epoch:1},source=createAskDraftCapture({isCurrent:l=>l===lease});
 let capture,ordinary=0,shown=0,inserted=0;
 const d=new Dictation({tailMs:0,silenceWarnMs:0,overlay:()=>{},now:Date.now,log(){},
  editSelection:()=>false,mic:{start:async cb=>cb(Buffer.alloc(1280,18)),stop:async()=>{}},
  newStt:()=>({ownerLease:lease,connecting:Promise.resolve(),pushAudio(){},cancel(){},finish:async()=>({text:'Send a message to Ravi.'})}),
  inserter:{copySelection:async()=>'',insert:async()=>{inserted++;}},
  onAskStart:()=>capture=source.begin(lease),
  claimAskDraft:(c,q,l,origin)=>source.claim(c,q,l,origin),
  ask:async()=>{ordinary++;return 'Synthetic ordinary answer';},showAnswer:()=>{shown++;}
 });
 await d.keyDown('ask');assert.equal(capture.chooseDraft(),true);await d.keyUp();
 assert.equal(d.state,'idle');assert.equal(capture.readReady().text,'Send a message to Ravi.');assert.deepEqual([ordinary,shown,inserted],[0,0,0]);
 await d.keyDown('ask');await d.keyUp();assert.deepEqual([ordinary,shown,inserted],[1,1,0]);
 await d.keyDown('ask');capture.dismissOffer();await d.keyUp();assert.equal(ordinary,2,'dismissing an unselected offer preserves ordinary Ask');
 await d.keyDown('ask');capture.chooseDraft();capture.revoke();await d.keyUp();assert.equal(ordinary,2,'revoked selected draft cannot fall back to ordinary Ask');
});

test('trusted focused Quick Ask panel resolves exact draft candidate, no answer-derived or repeat source',async()=>{
 const {EventEmitter}=require('node:events'),{createQuickAskWindow}=require('../quick-ask-window');
 const handlers=new Map(),events=[];let win,focus=false,current={epoch:1},handoffs=0;
 const lease=current,source=createAskDraftCapture({isCurrent:l=>l===current});
 class Window extends EventEmitter{
  constructor(){super();win=this;this.visible=false;this.webContents=new EventEmitter();this.webContents.mainFrame={};this.webContents.send=(_e,msg)=>events.push(msg);this.webContents.setWindowOpenHandler=()=>{};this.webContents.focus=()=>{};}
  loadFile(){return Promise.resolve()}isDestroyed(){return false;}isVisible(){return this.visible;}isFocused(){return focus;}
  showInactive(){this.visible=true;}show(){this.visible=true;}focus(){focus=true;}hide(){this.visible=false;focus=false;}setBounds(){}destroy(){this.emit('closed');}
 }
 const panel=createQuickAskWindow({BrowserWindow:Window,ipcMain:{handle:(k,v)=>handlers.set(k,v)},screen:{getCursorScreenPoint:()=>({x:0,y:0}),getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1000,height:800}})},anchor:()=>({x:0,y:0}),theme:()=> 'dark',state:()=>null,cancel(){},getOwnerLease:()=>current,isOwnerCurrent:l=>l===current,
  onDraftHandoff:async(l,req)=>{handoffs++;const c=panel.readChatDraft(l,req);assert.equal(c.proof,'never_dispatched');assert.equal(c.text,'Create a detailed PDF.');assert.equal(panel.isChatDraftCurrent(l,c.sourceIdentity,'continue','source'),true);focus=false;win.emit('blur');assert.equal(panel.isChatDraftCurrent(l,c.sourceIdentity,'continue','target'),true);return true;}
 });
 const retired=source.begin(lease);const capture=source.begin(lease);panel.begin(capture);await new Promise(r=>setImmediate(r));
 panel.answer('retired original','retired answer',retired);
 assert.equal(win.visible,true);panel.focus();
 const e={sender:win.webContents,senderFrame:win.webContents.mainFrame},rev=events.at(-1).layoutRevision;
 assert.equal(events.at(-1).draftOffer,true);
 assert.equal(handlers.get('quick-ask-panel:draft-mode')({...e,senderFrame:{}},rev),false);
 assert.equal(handlers.get('quick-ask-panel:draft-mode')(e,rev-1),false);
 assert.equal(handlers.get('quick-ask-panel:draft-mode')(e,rev),true);
 assert.equal(source.claim(capture,'Create a detailed PDF.',lease,'finalized_stt'),'draft');
 assert.equal(panel.draftReady(capture),true);const draftRev=events.at(-1).layoutRevision;
 assert.equal(events.at(-1).kind,'draft');assert.equal(events.at(-1).question,'Create a detailed PDF.');
 assert.equal(await handlers.get('quick-ask-panel:continue-in-chat')(e,draftRev),true);
 assert.equal(await handlers.get('quick-ask-panel:continue-in-chat')(e,draftRev),false);
 assert.equal(handoffs,1);
 panel.begin();panel.answer('Potentially private or effectful old question','Old ordinary result');panel.focus();
 assert.equal(await handlers.get('quick-ask-panel:continue-in-chat')(e,events.at(-1).layoutRevision),false);
 assert.equal(handoffs,1);
});

test('selected draft mode cannot reinterpret delayed clipboard selection or start a selection command',async()=>{
 const {load}=require('../flow-engine-src/test-support/load.cjs');
 const {Dictation}=load('src/desktop/dictation.js');
 const lease={epoch:1};let capture,releaseProbe,askCalls=0,commandCalls=0,inserts=0,pastes=0,spoken=0;
 const source=createAskDraftCapture({isCurrent:l=>l===lease});
 const d=new Dictation({tailMs:0,silenceWarnMs:0,overlay:()=>{},now:Date.now,log(){},editSelection:()=>true,
  foregroundWindowId:()=>1,activeApp:async()=> 'fixture-editor',
  mic:{start:async cb=>cb(Buffer.alloc(1280,18)),stop:async()=>{}},
  newStt:()=>({ownerLease:lease,connecting:Promise.resolve(),pushAudio(){},cancel(){},finish:async()=>({text:'Rewrite this.'})}),
  inserter:{copySelection:async()=>new Promise(r=>releaseProbe=r),insert:async()=>{inserts++;},press:async()=>{pastes++;}},
  onAskStart:()=>capture=source.begin(lease),claimAskDraft:(c,q,l,origin)=>source.claim(c,q,l,origin),
  ask:async()=>{askCalls++;return 'answer';},command:async()=>{commandCalls++;return 'edit';},speak:()=>{spoken++;return true;}
 });
 const begin=d.keyDown('ask');while(!releaseProbe)await new Promise(r=>setImmediate(r));
 assert.equal(capture.chooseDraft(),true);releaseProbe('synthetic clipboard selection');await begin;
 assert.equal(capture.readReady(),null,'selection must never become a finalized speech draft');
 assert.deepEqual([askCalls,commandCalls,inserts,pastes,spoken],[0,0,0,0,0]);
 assert.equal(d.state,'idle');
 releaseProbe=null;const second=d.keyDown('ask');while(!releaseProbe)await new Promise(r=>setImmediate(r));
 assert.equal(capture.chooseDraft(),true);releaseProbe('');await second;
 await d.runCommand('synthetic selection','Rewrite this.',Date.now());
 assert.equal(capture.readReady(),null);
 assert.deepEqual([askCalls,commandCalls,inserts,pastes,spoken],[0,0,0,0,0]);
 assert.equal(d.state,'idle');
});
