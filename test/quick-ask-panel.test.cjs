'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createQuickAskWindow,boundsFor}=require('../quick-ask-window');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('anchored panel is non-draggable, at most 420×380, and clamped within a display',()=>{
  assert.deepEqual(boundsFor({x:500,y:600},{x:0,y:0,width:1000,height:800}),{x:290,y:192,width:420,height:380});
  const b=boundsFor({x:-3,y:0},{x:-800,y:0,width:800,height:400});
  assert.equal(b.width,420);assert.equal(b.height,380);assert.ok(b.x+b.width<=-10);assert.ok(b.y>=10);
});
test('only the focused isolated panel can resolve an exact pending Quick Ask approval',async()=>{
  const handlers=new Map(),events=[],decisions=[];let window,focus=false,cancels=0,copy='',current={id:'quick-ask-1',status:'Waiting for your approval',pending:[{id:'exact',chatId:'quick-ask-1',operation:'GMAIL_REPLY_TO_THREAD'}]};
  class FakeWindow extends EventEmitter {
    constructor(options){super();window=this;this.options=options;this.visible=false;this.webContents=new EventEmitter();this.webContents.mainFrame={};this.webContents.send=(channel,msg)=>events.push(msg);this.webContents.setWindowOpenHandler=()=>{};}
    loadFile(){return Promise.resolve()} isDestroyed(){return false;} isVisible(){return this.visible} isFocused(){return focus}
    setBounds(bounds){this.bounds=bounds} showInactive(){this.visible=true} show(){this.visible=true} focus(){focus=true;this.webContents.focus=()=>{}} hide(){this.visible=false;focus=false} destroy(){this.emit('closed')}
  }
  const panel=createQuickAskWindow({BrowserWindow:FakeWindow,ipcMain:{handle:(name,handler)=>handlers.set(name,handler)},
    screen:{getCursorScreenPoint:()=>({x:700,y:500}),getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1200,height:800}})},
    clipboard:{writeText:text=>{copy=text}}, anchor:()=>({x:700,y:500}),theme:()=> 'coatcard-dark',state:()=>current,
    decide:(...args)=>{decisions.push(args);return true},cancel:()=>{cancels++}});
  panel.begin();await tick();assert.equal(window.options.movable,false);assert.equal(window.options.webPreferences.sandbox,true);
  assert.equal(window.options.webPreferences.contextIsolation,true);
  const sender={sender:window.webContents,senderFrame:window.webContents.mainFrame};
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
  current=null;assert.deepEqual(decide(sender,action),{ok:false});
  panel.answer('Check Gmail','Fixture email only');
  assert.equal(handlers.get('quick-ask-panel:copy')(sender),true);assert.equal(copy,'Fixture email only');
  assert.equal(handlers.get('quick-ask-panel:close')(sender),true);
  assert.equal(cancels,0);assert.equal(panel.review(),true);
  panel.begin();assert.equal(handlers.get('quick-ask-panel:close')(sender),true);assert.equal(cancels,1);
});
