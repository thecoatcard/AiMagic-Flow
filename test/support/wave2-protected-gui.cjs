'use strict';
// Synthetic provider fixtures use the real protected local owner and prepared
// request boundary. No external account/provider or plaintext history is used.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {randomUUID}=require('node:crypto');
const {safeStorage}=require('electron');
const {createOwnerSession}=require('../../flow-owner-session');
const {createHistoryStore}=require('../../flow-history-store');
const {createPrivateWorkflowScope}=require('../../flow-private-workflows');
const {createPreparedChat}=require('../../flow-prepared-chat');
const {prepareAiImagePayload}=require('../../image-validator');
const {prepareVisualRegeneration}=require('../../chat-visual-regeneration');
const {ToolActivityModel}=require('../../chat-activity');
const {createNativeActivityHistory}=require('../../flow-native-activity');
function installProtectedGui({ipcMain,win,profile=process.argv[2],useHost=()=>false,getStatus=()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},baseUrl:'https://fixture.invalid'})}){
  const owner=createOwnerSession({identity:()=>{const s=getStatus();return s?.authenticated&&s.user?.accountId?{issuer:s.baseUrl,accountId:s.user.accountId,installationId:'fixture-'+s.user.accountId}:null;}});
  const status=()=>{const s=getStatus();owner.sync();return {...s,privateStorageRevision:owner.revision()};};
  assert.equal(safeStorage.isEncryptionAvailable(),true,'actual Electron protected storage required');
  const historyStore=createHistoryStore({root:path.join(profile,'protected-history'),session:owner,crypto:safeStorage});
  const privateWorkflows=createPrivateWorkflowScope({root:path.join(profile,'protected-workflow'),session:owner,crypto:safeStorage});
  const preparedChat=createPreparedChat({session:owner,historyStore,privateWorkflows,prepareImage:prepareAiImagePayload,prepareVisual:prepareVisualRegeneration});
  const fromMainWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame;
  ipcMain.removeHandler('owner:revision');ipcMain.handle('owner:revision',()=>{owner.sync();return owner.revision();});
  ipcMain.removeHandler('auth:session-status');ipcMain.handle('auth:session-status',status);
  for(const [channel,fn] of Object.entries({'approval:pending':()=>({ok:true,items:[]}),'tasks:list':()=>({ok:true,items:[]}),'chat:generate-title':()=>null,'voice:end':()=>({ok:true})}))try{ipcMain.handle(channel,fn);}catch(error){if(!String(error.message).includes('second handler'))throw error;}
  const activeRuns=new Map(),hostRuns=new Map();
  const recoveryRegistry=require('../../flow-run-registry').createRunRegistry({session:owner,max:1});
  const reserveArtifactRecovery=(lease,ids,requestId,controller)=>activeRuns.size?null:recoveryRegistry.reserve({lease,chatId:ids.chatId,runId:ids.runId,userMessageId:ids.userMessageId,assistantMessageId:ids.assistantMessageId,requestId,controller});
  // Existing GUI fixtures do not have new G1 artifact checkpoints. They can
  // still recover their actual existing protected host receipts only.
  const artifactResumeHost={card:async()=>null,pending:()=>null};
  // Selected recovery fixtures use the actual host coordinator, with only the
  // provider runtime replaced by the deterministic events in the test.
  const protectedHostWorkflow=require('../../flow-host-workflow').createHostWorkflow({session:owner,historyStore,privateWorkflows,requirePrepared:true,verifyArtifact:async()=>null,stream:async()=>{throw Error('No network fixture expected');},lookupStatus:async()=>null,recoverText:async()=>null,
    runRuntime:async(_request,host)=>{const r=hostRuns.get(host.runId);assert.ok(r);await new Promise(resolve=>{r.push=(ch,v)=>{if(!host.guard())return resolve();host.emit(ch,v);if(ch==='chat:done'||ch==='chat:error')resolve();};for(const [ch,value]of r.queue)r.push(ch,value);r.queue=[];host.signal?.addEventListener('abort',resolve,{once:true});});}});
  const readPartial=(r)=>protectedHostWorkflow.readPartial?.({lease:r.lease,chatId:r.req.conversationId,runId:r.req.historyRunId,userMessageId:r.req.historyUserMessageId,assistantMessageId:r.req.historyAssistantMessageId})??null;
  const main=fs.readFileSync(path.resolve(__dirname,'../../main.js'),'utf8');
  vm.runInNewContext(main.slice(main.indexOf('  const historyCall='),main.indexOf('  const privateArtifactCall=')),{ipcMain,fromMainWindow,engineOwnerSession:owner,historyStore,preparedChat,activeRuns,sessionGuard:{current:()=>owner.revision()},abortRun:()=>{},artifactStoreFor:()=>({card:()=>null}),artifactResumeHost,reserveArtifactRecovery,protectedRuns:recoveryRegistry,AbortController,AbortSignal,hasActiveRun:()=>activeRuns.size>0,protectedHostWorkflow,chatTitles:require('../../chat-title'),require:name=>{assert.ok(['crypto','node:crypto'].includes(name));return require('node:crypto');}});
  function wireEvent(r,channel,value){const packet={ownerRevision:r.lease.epoch,chatId:r.req.conversationId,runId:r.req.historyRunId,requestId:r.req.requestId,assistantMessageId:r.req.historyAssistantMessageId,userMessageId:r.req.historyUserMessageId,seq:++r.seq,channel,value};
    win.webContents.send(channel,channel==='approval:event'?{...value,requestId:r.req.requestId,runEnvelope:packet}:packet);}
  function accept(e,wire){
    assert.ok(fromMainWindow(e));assert.ok(owner.matchesRevision(wire.ownerRevision));
    assert.deepEqual(Object.keys(wire).sort(),['ownerRevision','preparedId','requestId']);
    const lease=owner.capture(),{request,bindingDigest}=preparedChat.consume(lease,wire.preparedId),req={...request,requestId:wire.requestId};
    assert.equal(historyStore.input(lease,req.conversationId,req.historyUserMessageId,req.historyRunId,req.historyAssistantMessageId).text,req.prompt);
    const r={lease,req,bindingDigest,conversationId:req.conversationId,generation:lease.epoch,seq:0,text:'',fileIds:[],sources:undefined,quote:undefined,activity:new ToolActivityModel()};activeRuns.set(wire.requestId,r);
    if(useHost(req)){r.controller=new AbortController();r.queue=[];hostRuns.set(req.historyRunId,r);r.task=protectedHostWorkflow({lease,chatId:req.conversationId,runId:req.historyRunId,userMessageId:req.historyUserMessageId,assistantMessageId:req.historyAssistantMessageId,request:req,prompt:req.prompt,signal:r.controller.signal,preparedDigest:bindingDigest,emit:(ch,value)=>wireEvent(r,ch,value)}).catch(error=>{if(owner.isCurrent(lease)&&!historyStore.isTombstoned(lease,req.historyRunId,req.conversationId))console.error('Fixture host stopped:',error.message);}).finally(()=>{hostRuns.delete(req.historyRunId);activeRuns.delete(req.requestId);});}
    return req;
  }
  const stop=requestId=>{const r=activeRuns.get(typeof requestId==='string'?requestId:requestId?.requestId);if(r?.controller)r.controller.abort();};
  function send(requestId,channel,value){
    const r=activeRuns.get(requestId);if(r?.controller?.signal.aborted)return;
    if(r?.controller&&owner.isCurrent(r.lease)&&!historyStore.isTombstoned(r.lease,r.req.historyRunId,r.req.conversationId)){if(r.push)r.push(channel,value);else r.queue.push([channel,value]);return;}if(r&&owner.isCurrent(r.lease)&&!historyStore.isTombstoned(r.lease,r.req.historyRunId,r.req.conversationId)){
      if(channel==='chat:chunk')r.text+=String(value??'');
      else if(channel==='chat:tool-activity')r.activity.tool(value);
      else if(channel==='chat:metrics')r.activity.setMetrics(value);
      else if(channel==='chat:artifact-recovery')r.artifactRecovery=value;
      else if(channel==='chat:task-preview')r.schedulePreview=structuredClone(value);
      else if(channel==='chat:file'&&value?.id)r.fileIds.push(value.id);
      else if(channel==='chat:sources')r.sources=value;
      else if(channel==='chat:quote')r.quote=value;
      else if(channel==='chat:done'||channel==='chat:error'){
        const terminalState=channel==='chat:done'?(value===null?'stopped':'completed'):'unknown',text=channel==='chat:done'?String(value??r.text):String(typeof value==='string'?value:value?.message??r.text);
        r.activity.finish(terminalState==='completed'?'done':terminalState==='stopped'?'cancelled':'failed');const activity=r.activity.toJSON();
        // The test explicitly supplies a synthetic terminal provider result;
        // the actual main-only projector persists it before renderer delivery.
        const receipt={version:1,bindingDigest:r.bindingDigest,terminalState,text};
        privateWorkflows.bind(r.lease).put('workflow-output',r.req.historyRunId+'-fixture-terminal',receipt);
        historyStore.projectTerminal(r.lease,{chatId:r.req.conversationId,runId:r.req.historyRunId,userMessageId:r.req.historyUserMessageId,assistantMessageId:r.req.historyAssistantMessageId,seq:2,terminalState,text,fileIds:[...new Set(r.fileIds)],...(r.sources&&{sources:r.sources}),...(r.quote&&{quote:r.quote}),...(r.artifactRecovery&&{artifactRecovery:r.artifactRecovery}),...(r.schedulePreview&&{schedulePreview:r.schedulePreview}),activity});
        activeRuns.delete(requestId);
      }
    }
    if(r)wireEvent(r,channel,value);else win.webContents.send(channel,{requestId,value});
  }
  let voice=null;
  const nativeActivity=createNativeActivityHistory({isCurrent:lease=>owner.isCurrent(lease),persist:(lease,scope,event)=>historyStore.projectVoiceActivity(lease,{chatId:scope.conversationId,voiceChatId:scope.chatId,turnId:event.turnId,eventId:event.eventId,activity:event.activity})});
  function voiceStart(chatId,requested,revision=owner.revision()){assert.ok(owner.matchesRevision(revision));voice={lease:owner.capture(),chatId,conversationId:requested||randomUUID(),workflows:new Map()};nativeActivity.reset();return {ok:true,chatId,conversationId:voice.conversationId};}
  function sendVoice(e){
    if(voice&&voice.chatId===e.chatId&&owner.isCurrent(voice.lease)&&(!voice.ended||e.type==='workflow-event'&&['chat:done','chat:error'].includes(e.channel))){
      const {lease,chatId,conversationId}=voice;e={conversationId,...e};
      if(e.type==='transcript-committed'||e.type==='document-ready'){
        try{const receipt=historyStore.appendVoice(lease,{chatId:conversationId,voiceChatId:chatId,eventId:e.id,role:e.type==='document-ready'?'output':e.role,text:e.text,turnId:e.turnId,fileIds:e.type==='document-ready'?[e.card.id]:[]});if(e.type==='transcript-committed')nativeActivity.observe(lease,voice,e);e={...e,history:receipt};}catch{e={...e,historyUnavailable:true};}
      }else if(e.type==='tool-activity'||e.type==='tool-turn-complete'){const receipt=nativeActivity.observe(lease,voice,e);if(receipt)e={...e,history:receipt};}
      else if(e.type==='workflow-start'){
        const runId=randomUUID(),assistantMessageId=randomUUID(),turnId=e.turnId;
        const row=historyStore.bindVoiceRun(lease,{chatId:conversationId,voiceChatId:chatId,eventId:e.entryId,turnId,runId,assistantMessageId});
        const identity={ownerRevision:lease.epoch,conversationId,voiceChatId:chatId,turnId,finalizedEventId:e.entryId,userMessageId:row.id,runId,assistantMessageId,requestId:e.id};
        voice.workflows.set(e.id,{runId,assistantMessageId,userMessageId:row.id,identity,activity:new ToolActivityModel(),fileIds:[]});e={...e,identity};
      }else if(e.type==='workflow-event'){
        const wf=voice.workflows.get(e.id),v=e.value;if(wf){e={...e,identity:wf.identity};if(e.channel==='chat:tool-activity')wf.activity.tool(v);if(e.channel==='chat:file'&&v?.id)wf.fileIds.push(v.id);if(e.channel==='chat:task-preview')wf.schedulePreview=structuredClone(v);if(e.channel==='chat:done'){wf.activity.finish('done');historyStore.projectTerminal(lease,{chatId:conversationId,runId:wf.runId,userMessageId:wf.userMessageId,assistantMessageId:wf.assistantMessageId,seq:2,terminalState:'completed',text:v,fileIds:wf.fileIds,activity:wf.activity.toJSON(),...(wf.schedulePreview&&{schedulePreview:wf.schedulePreview})});voice.workflows.delete(e.id);}}
      }
      if(e.type==='state'&&e.state==='idle'){voice.ended=true;nativeActivity.reset();}
    }
    win.webContents.send('voice:event',e);
  }
  const read=id=>historyStore.read(owner.capture(),id);
  const list=()=>historyStore.list(owner.capture()).items.map(row=>read(row.id));
  const seed=({id=randomUUID(),title='Synthetic fixture',messages=[],titleState='generated'})=>{const now=new Date().toISOString();historyStore.commit(owner.capture(),{chatId:id,opId:randomUUID(),expectedRevision:0,metadata:{title,titleState,createdAt:now,updatedAt:now},messages:messages.map(m=>({id:randomUUID(),...m}))});return id;};
  status();return {owner,status,historyStore,privateWorkflows,preparedChat,accept,send,stop,voiceStart,sendVoice,read,list,seed,activeRuns,readPartial};
}
module.exports={installProtectedGui};
