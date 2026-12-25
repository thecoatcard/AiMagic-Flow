'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
if(!process.versions.electron){
  require('node:test')('voice renderer: compact two-button mode, transcript and actual visible tool/skill receipts', {skip:process.platform!=='win32'},()=>{
    const tmp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(tmp,'flow-live-ui-fixture-'));
    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
    try{
      const result=require('node:child_process').spawnSync(require('electron'),[__filename,profile],{env,encoding:'utf8',windowsHide:true,timeout:60000});
      if(result.error)throw result.error;assert.equal(result.status,0,result.stdout+result.stderr);
    } finally{
      if(path.dirname(fs.realpathSync(profile))===tmp&&path.basename(profile).startsWith('flow-live-ui-fixture-'))fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron');
  app.setPath('userData',process.argv[2]);app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
  ipcMain.handle('owner:revision',()=>1);
    session.defaultSession.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_d,reply)=>reply({cancel:true}));
    const root=path.resolve(__dirname,'..');
    // Exercise foreground interaction without opening a user-visible window.
    // Hidden windows without compositor frames can defer each real canvas
    // toBlob callback by ~1s, even with backgroundThrottling disabled.
    const w=new BrowserWindow({show:false,width:900,height:700,webPreferences:{preload:path.join(root,'preload.js'),sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
    let callId='',conversationId='',serial=0;const calls=[];
    let account={authenticated:true,phase:'authenticated',email:'test@example.invalid',user:{accountId:'fixture-test'},baseUrl:'https://fixture.invalid'};
    const send=event=>protectedGui.sendVoice(event);
    const state=(s,muted=false,busy=false)=>send({type:'state',state:s,chatId:callId,muted,busy});
    const settings={app:{mode:'hold',hotkey:'F23',guideDismissed:true,keepHistory:false},hotkeys:[{id:'F23',label:'Copilot'}],signedIn:true,packaged:true};
    const handlers={
      'auth:session-status':()=>account,
      'settings:get':()=>settings,
      'personal:get':()=>({recentApps:[],dictionary:[],snippets:[],appTones:{}}),
      'shortcuts:get':()=>({shortcuts:{}}),'window:is-maximized':()=>false,'update:get':()=>({state:'idle'}),
      'gates:get':()=>({ok:true,gates:{apps:true,liveVoice:true}}),
      'approval:auto-status':()=>({ok:true,enabled:false,available:true}),
      'voice:start':(requested,_history,revision)=>{calls.push('start');callId='voice-fixture-'+(++serial);const result=protectedGui.voiceStart(callId,requested,revision);conversationId=result.conversationId;state('listening');return result;},
      'voice:mute':(v)=>{calls.push(['mute',v]);state('listening',v,true);return {ok:true};},
      'voice:end':()=>{calls.push('end');state('idle');return{ok:true};},
      'voice:attach-file':payload=>{calls.push(['file',payload]);send({type:'state',state:'listening',chatId:callId,muted:false,busy:false,fileAttachment:true,fileDiscussion:true});return {ok:true};},
      'voice:exit-file-discussion':id=>{calls.push(['exit-file',id]);send({type:'state',state:'listening',chatId:callId,muted:false,busy:false,fileAttachment:true,fileDiscussion:false});return {ok:true};},
      'dictation:status':()=>({state:'hidden'}),
    };
    for(const [channel,fn] of Object.entries(handlers))ipcMain.handle(channel,(_e,...args)=>fn(...args));
    const run=fn=>w.webContents.executeJavaScript('('+fn.toString()+')()');
    const until=async fn=>{const cutoff=Date.now()+6000;while(!await run(fn)){assert.ok(Date.now()<cutoff,'Voice UI did not settle: '+fn);await delay(20)}};
    const protectedGui=require('./support/wave2-protected-gui.cjs').installProtectedGui({ipcMain,win:w,getStatus:()=>account});
    await w.loadFile(path.join(root,'index.html'));
    await until(()=>acctSession?.authenticated===true&&historyReady&&privateHistoryReadable);
    await until(()=>document.getElementById('aiMagic-live-voice-btn').checkVisibility());
    await run(()=>document.getElementById('aiMagic-live-voice-btn').click());
    await until(()=>document.getElementById('page-chat').classList.contains('flow-voice-active')&&document.getElementById('voice-bar').checkVisibility());
    assert.deepEqual(await run(()=>[...document.querySelectorAll('#voice-bar button')].filter(b=>!b.hidden).map(b=>b.textContent)),['Mute','End']);
    send({type:'state',state:'connecting',chatId:callId,muted:false,busy:false,startupWaiting:true});
    await until(()=>document.getElementById('voice-line').textContent==='Waiting for AiMagic to start');
    assert.equal(await run(()=>document.getElementById('voice-end').checkVisibility()&&!document.getElementById('voice-end').disabled),true);
    state('listening');
    await until(()=>document.getElementById('voice-line').textContent==='Listening');
    assert.equal(await run(()=>document.querySelector('.aimagic-composer').checkVisibility()),false);
    send({type:'transcript',chatId:callId,role:'input',id:'1',text:'check my Gmail'});
    send({type:'transcript',chatId:callId,role:'input',id:'1',text:'check my Gmail please',final:true});
    send({type:'notice',chatId:callId,message:'Requesting an answer'});
    send({type:'notice',chatId:callId,message:'Finding connected-app actions'});
    await delay(30);assert.equal(await run(()=>document.querySelectorAll('.flow-voice-activity').length),0);
    send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'s1',kind:'skill',phase:'finish',status:'done',label:'Skill selected: Gmail Workflow'});
    await until(()=>document.querySelector('.flow-voice-activity .wl-panel').getBoundingClientRect().height>0);
    assert.equal(await run(()=>document.querySelector('.flow-voice-activity .wl-step[data-kind=skill]').checkVisibility()),true);
    send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'t1',phase:'start',label:'Finding connected-app actions'});
    send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'t1',phase:'finish',label:'Finding connected-app actions',status:'done',durationMs:1200});
    send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'t2',phase:'start',label:'Preparing a connected-app action'});
    send({type:'tool-activity',chatId:callId,turnId:'1:1',id:'t2',phase:'finish',label:'Preparing a connected-app action',status:'done',durationMs:1800});
    send({type:'transcript-committed',chatId:callId,turnId:'1:1',role:'input',id:'1',text:'check my Gmail please'});
    send({type:'transcript-committed',chatId:callId,turnId:'1:1',role:'output',id:'2',text:'<b>Not markup</b>'});
    send({type:'tool-turn-complete',chatId:callId,turnId:'1:1'});
    send({type:'transcript',chatId:callId,role:'output',id:'2',text:'<b>Not markup</b>',final:true});
    await until(()=>document.querySelectorAll('.flow-voice-caption').length===2&&document.querySelectorAll('.flow-voice-activity .wl-step').length===3);
    assert.equal(await run(()=>document.querySelector('.flow-voice-activity .wl-head').getAttribute('aria-expanded')),'true');
    const header=await run(()=>document.querySelector('.flow-voice-activity .wl-head').textContent);assert.match(header,/2 tool calls/);assert.doesNotMatch(header,/Worked for|steps/);
    assert.equal(await run(()=>document.querySelector('.flow-voice-caption').textContent),'check my Gmail please');
    assert.equal(await run(()=>document.querySelectorAll('.flow-voice-caption')[1].textContent),'<b>Not markup</b>');
    assert.equal(await run(()=>document.querySelectorAll('.flow-voice-caption b').length),0);
    await run(()=>document.querySelector('.flow-voice-activity .wl-head').click());
    assert.equal(await run(()=>document.querySelector('.flow-voice-activity .wl-head').getAttribute('aria-expanded')),'false');
    await run(()=>document.querySelector('.flow-voice-activity .wl-head').click());
    assert.equal(await run(()=>document.querySelector('.flow-voice-activity .wl-head').getAttribute('aria-expanded')),'true');
    await until(()=>chatHistory.find(m=>m.role==='model')?.activity?.steps?.length===3);
    const durable=protectedGui.read(conversationId);
    assert.equal(durable.messages.length,2);
    assert.deepEqual(durable.messages.map(m=>[m.role,m.text]),[['user','check my Gmail please'],['model','<b>Not markup</b>']]);
    assert.equal(durable.messages[1].activity.steps.length,3);
    assert.equal(durable.messages[1].activity.steps[1].ms,1200);
    assert.equal(durable.messages[1].activity.steps[2].ms,1800);
    await run(()=>document.getElementById('voice-mute').click());
    await until(()=>document.getElementById('voice-mute').textContent==='Unmute');
    await run(()=>document.getElementById('voice-mute').click());
    await until(()=>document.getElementById('voice-mute').textContent==='Mute');
    send({type:'state',state:'listening',chatId:callId,muted:false,busy:false,fileAttachment:true});
    await until(()=>document.getElementById('voice-attach').checkVisibility());
    await run(()=>{const dt=new DataTransfer();dt.items.add(new File(['fixture text'],'fixture.txt',{type:'text/plain'}));const input=document.getElementById('voice-attachment-input');input.files=dt.files;input.dispatchEvent(new Event('change'));});
    await until(()=>document.getElementById('voice-attachment-name').textContent==='fixture.txt');
    assert.equal(calls.some(x=>Array.isArray(x)&&x[0]==='file'),false);
    await run(()=>document.getElementById('voice-attachment-send').click());
    await until(()=>document.getElementById('voice-file-exit').checkVisibility()&&document.getElementById('voice-attachment-note').textContent==='File sent. Ask Flow about it aloud.');
    const fileCall=calls.find(x=>Array.isArray(x)&&x[0]==='file');assert.deepEqual(fileCall[1],{chatId:callId,item:{mime:'text/plain',data:Buffer.from('fixture text').toString('base64')}});
    const sourceSize=await run(async()=>{const c=document.createElement('canvas');c.width=700;c.height=600;const x=c.getContext('2d'),d=x.createImageData(c.width,c.height);let seed=17;for(let i=0;i<d.data.length;i+=4){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;d.data[i]=seed&255;d.data[i+1]=seed>>>8&255;d.data[i+2]=seed>>>16&255;d.data[i+3]=255;}x.putImageData(d,0,0);const blob=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'fixture-image.png',{type:'image/png'}));const input=document.getElementById('voice-attachment-input');input.files=dt.files;input.dispatchEvent(new Event('change'));return blob.size;});
    assert.ok(sourceSize>128*1024&&sourceSize<4*1024*1024);await until(()=>document.getElementById('voice-attachment-name').textContent==='fixture-image.png'&&!document.getElementById('voice-attachment-send').disabled);
    await run(()=>document.getElementById('voice-attachment-send').click());
    await until(()=>document.getElementById('voice-attachment-note').textContent==='File sent. Ask Flow about it aloud.');
    const imageCall=calls.filter(x=>Array.isArray(x)&&x[0]==='file').at(-1);assert.equal(imageCall[1].item.mime,'image/jpeg');assert.ok(Buffer.from(imageCall[1].item.data,'base64').length<=128*1024);
    send({type:'transcript',chatId:callId,role:'output',id:'file-1',text:'Private excerpt',final:true});
    await until(()=>document.querySelector('.flow-voice-file-caption')?.textContent.includes('Private excerpt'));
    await run(()=>document.getElementById('voice-file-exit').click());
    await until(()=>document.getElementById('voice-file-exit').hidden&&!document.querySelector('.flow-voice-file-caption'));
    await run(()=>document.getElementById('voice-end').click());
    await until(()=>!document.getElementById('page-chat').classList.contains('flow-voice-active')&&document.querySelector('.aimagic-composer').checkVisibility());
    send({type:'transcript',chatId:callId,role:'input',id:'3',text:'stale'});await delay(50);
    assert.equal(await run(()=>document.querySelectorAll('.flow-voice-caption').length),2);
    assert.deepEqual(calls,['start',['mute',true],['mute',false],fileCall,imageCall,['exit-file',callId],'end']);
    assert.deepEqual(protectedGui.read(durable.id).messages,durable.messages,'private attachment excerpt and stale caption were not persisted');
    // A direct authenticated account switch can arrive before the old Live
    // idle event. The pending file belongs to the prior account and must
    // disappear synchronously on session update, even without that event.
    await run(()=>document.getElementById('aiMagic-live-voice-btn').click());
    await until(()=>voiceBinding?.chatId==='voice-fixture-2');
    send({type:'state',state:'listening',chatId:callId,muted:false,busy:false,fileAttachment:true});
    await until(()=>document.getElementById('voice-attach').checkVisibility());
    await run(()=>{const dt=new DataTransfer();dt.items.add(new File(['fixture'],'private-before-switch.txt',{type:'text/plain'}));const input=document.getElementById('voice-attachment-input');input.files=dt.files;input.dispatchEvent(new Event('change'));});
    await until(()=>document.getElementById('voice-attachment-name').textContent==='private-before-switch.txt');
    const firstConversation=durable.id;assert.ok(protectedGui.read(firstConversation));account={authenticated:true,phase:'authenticated',email:'second@example.invalid',user:{accountId:'fixture-second'},baseUrl:'https://fixture.invalid'};
    w.webContents.send('auth:session-changed',protectedGui.status());
    await until(()=>acctSession?.email==='second@example.invalid');
    assert.equal(await run(()=>document.getElementById('voice-attachment-name').textContent),'','old account attachment filename retained');
    assert.equal(await run(()=>document.getElementById('voice-attachment-panel').hidden),true,'old account attachment panel retained');
    assert.equal(protectedGui.read(firstConversation),null,'new owner cannot read old voice history');
    w.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1)});
}
