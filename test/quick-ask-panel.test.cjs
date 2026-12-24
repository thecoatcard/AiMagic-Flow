'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createQuickAskWindow,boundsFor,clampSize}=require('../quick-ask-window');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('anchored panel is non-draggable, at most 420×380, and clamped within a display',()=>{
  assert.deepEqual(boundsFor({x:500,y:600},{x:0,y:0,width:1000,height:800}),{x:290,y:192,width:420,height:380});
  assert.deepEqual(boundsFor({x:500,y:600},{x:0,y:0,width:1000,height:800},{width:280,height:144}),{x:360,y:428,width:280,height:144});
  assert.deepEqual(clampSize({width:5000,height:-500}),{width:420,height:144});
  const b=boundsFor({x:-3,y:0},{x:-800,y:0,width:800,height:400});
  assert.equal(b.width,420);assert.equal(b.height,380);assert.ok(b.x+b.width<=-10);assert.ok(b.y>=10);
});
test('only the focused isolated panel can resolve an exact pending Quick Ask approval',async()=>{
  const handlers=new Map(),events=[],decisions=[];let window,focus=false,cancels=0,copy='',current=null; const lease={accountId:"A"}; let owner=lease; let pendingCopy=null;
  class FakeWindow extends EventEmitter {
    constructor(options){super();window=this;this.options=options;this.visible=false;this.webContents=new EventEmitter();this.webContents.mainFrame={};this.webContents.send=(channel,msg)=>events.push(msg);this.webContents.setWindowOpenHandler=()=>{};}
    loadFile(){return Promise.resolve()} isDestroyed(){return false;} isVisible(){return this.visible} isFocused(){return focus}
    setBounds(bounds){this.bounds=bounds;this.moves=(this.moves||0)+1} getBounds(){return this.bounds||this.options}
    showInactive(){this.visible=true} show(){this.visible=true} focus(){focus=true;this.webContents.focus=()=>{}} hide(){this.visible=false;focus=false} destroy(){this.emit('closed')}
  }
  const panel=createQuickAskWindow({BrowserWindow:FakeWindow,ipcMain:{handle:(name,handler)=>handlers.set(name,handler)},
    screen:{getCursorScreenPoint:()=>({x:700,y:500}),getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1200,height:800}})},
    getOwnerLease:()=>owner,isOwnerCurrent:value=>value===owner,copyOwnedText:(text,value)=>{if(value!==owner)return false;if(pendingCopy)return pendingCopy(text,value);copy=text;return true;}, anchor:()=>({x:700,y:500}),theme:()=> 'coatcard-dark',state:()=>current,
    decide:(...args)=>{decisions.push(args);return true},cancel:()=>{cancels++}});
  panel.begin();await tick();assert.equal(window,undefined);
  panel.status({state:'listening'});panel.status({state:'processing',message:'Searching'});assert.equal(window,undefined);
  current={id:'quick-ask-1',status:'Waiting for your approval',pending:[{id:'exact',chatId:'quick-ask-1',operation:'GMAIL_REPLY_TO_THREAD'}]};
  panel.event({type:'state',id:current.id,status:current.status});await tick();
  assert.equal(window.options.movable,false);assert.equal(window.options.webPreferences.sandbox,true);
  assert.equal(window.options.webPreferences.contextIsolation,true);
  const sender={sender:window.webContents,senderFrame:window.webContents.mainFrame};
  const layout=handlers.get('quick-ask-panel:layout');
  const revision=events.at(-1).layoutRevision;
  assert.equal(layout({sender:{},senderFrame:window.webContents.mainFrame},{layoutRevision:revision,width:300,height:150}),false);
  assert.equal(layout(sender,{layoutRevision:revision-1,width:300,height:150}),false);
  assert.equal(layout(sender,{layoutRevision:revision,width:NaN,height:150}),false);
  assert.equal(layout(sender,{layoutRevision:revision,width:300,height:150}),true);
  assert.equal(window.getBounds().width,420);assert.equal(window.getBounds().height,380); // pending approvals stay full-sized
  assert.equal(focus,false);
  const action={id:'exact',chatId:'quick-ask-1',decision:'approved',trust:false};
  const decide=handlers.get('quick-ask-panel:decide');
  assert.deepEqual(decide(sender,action),{ok:false},'inactive panel never consents');
  panel.focus();
  assert.deepEqual(decide({sender:{},senderFrame:window.webContents.mainFrame},action),{ok:false});
  assert.deepEqual(decide({sender:window.webContents,senderFrame:{}},action),{ok:false});
  assert.deepEqual(decide(sender,{...action,chatId:'ordinary-chat'}),{ok:false});
  assert.deepEqual(decide(sender,{...action,id:'stale'}),{ok:false});
  assert.deepEqual(decide(sender,action),{ok:true});
  assert.deepEqual(decisions,[['exact','approved',false,'quick-ask-1']]);
  current={id:'quick-ask-1',status:'Working on Quick Ask',pending:[]};
  panel.event({type:'approval',id:current.id,event:{type:'resolved',id:'exact',chatId:current.id,decision:'approved'}});
  assert.equal(window.visible,false);assert.equal(cancels,0);
  panel.status({state:'processing',message:'Calling tool'});assert.equal(window.visible,false);
  current=null;assert.deepEqual(decide(sender,action),{ok:false});
  panel.answer('Check Gmail','Fixture email only');assert.equal(window.visible,true);panel.focus();
  const resultRevision=events.at(-1).layoutRevision;
  assert.equal(layout(sender,{layoutRevision:resultRevision,width:288,height:180}),true);
  assert.equal(window.getBounds().width,288);assert.equal(window.getBounds().height,180);
  const moves=window.moves;layout(sender,{layoutRevision:resultRevision,width:288,height:180});assert.equal(window.moves,moves);
  assert.equal(layout(sender,{layoutRevision:resultRevision,width:10000,height:10000}),true);
  assert.equal(window.getBounds().width,420);assert.equal(window.getBounds().height,380);
  assert.equal(handlers.get('quick-ask-panel:copy')(sender,resultRevision),true);assert.equal(copy,'Fixture email only');
  const long='Synthetic result. '.repeat(700)+'Last detail.';
  panel.answer('Long question',long);
  assert.equal(events.at(-1).answer,long);
  assert.equal(handlers.get('quick-ask-panel:copy')(sender,events.at(-1).layoutRevision),true);assert.equal(copy,long);
  assert.equal(handlers.get('quick-ask-panel:copy')(sender,resultRevision),false,'old panel revision cannot copy the new answer');
  panel.answer('Oversized result','x'.repeat(200000));
  assert.equal(handlers.get('quick-ask-panel:copy')(sender,events.at(-1).layoutRevision),true);
  assert.ok(copy.length<=128000); assert.match(copy,/Some content is not shown/);
  assert.equal(handlers.get('quick-ask-panel:close')(sender),true);
  assert.equal(cancels,0);assert.equal(panel.review(),true);
  let release;pendingCopy=(_text,value)=>new Promise(resolve=>release=()=>resolve(value===owner));
  const inFlight=handlers.get('quick-ask-panel:copy')(sender,events.at(-1).layoutRevision);owner={accountId:'B'};
  assert.equal(handlers.get('quick-ask-panel:copy')(sender,events.at(-1).layoutRevision),false);release();assert.equal(await inFlight,false);
  assert.equal(panel.review(),false);pendingCopy=null;owner=lease;
  panel.begin();assert.equal(window.visible,false);assert.equal(handlers.get('quick-ask-panel:close')(sender),false);
  panel.status({state:'error',message:'Fixture error'});assert.equal(window.visible,true);panel.focus();
  assert.equal(handlers.get('quick-ask-panel:close')(sender),true);assert.equal(cancels,0);
  panel.begin();current={id:'quick-ask-2',status:'Waiting for your approval',pending:[{id:'second',chatId:'quick-ask-2'}]};
  panel.event({type:'state',id:current.id,status:current.status});panel.focus();
  assert.equal(handlers.get('quick-ask-panel:close')(sender),true);assert.equal(cancels,1);
});
