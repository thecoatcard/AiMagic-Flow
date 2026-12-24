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
function installProtectedGui({ipcMain,win,profile=process.argv[2],getStatus=()=>({authenticated:true,phase:'authenticated',email:'fixture@example.invalid',user:{accountId:'fixture-fixture'},baseUrl:'https://fixture.invalid'})}){
  const owner=createOwnerSession({identity:()=>{const s=getStatus();return s?.authenticated&&s.user?.accountId?{issuer:s.baseUrl,accountId:s.user.accountId,installationId:'fixture-'+s.user.accountId}:null;}});
  const status=()=>{const s=getStatus();owner.sync();return {...s,privateStorageRevision:owner.revision()};};
  assert.equal(safeStorage.isEncryptionAvailable(),true,'actual Electron protected storage required');
  const historyStore=createHistoryStore({root:path.join(profile,'protected-history'),session:owner,crypto:safeStorage});
  const privateWorkflows=createPrivateWorkflowScope({root:path.join(profile,'protected-workflow'),session:owner,crypto:safeStorage});
  const preparedChat=createPreparedChat({session:owner,historyStore,privateWorkflows,prepareImage:prepareAiImagePayload,prepareVisual:prepareVisualRegeneration});
  const fromMainWindow=e=>e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame;
  ipcMain.removeHandler('owner:revision');ipcMain.handle('owner:revision',()=>{owner.sync();return owner.revision();});
  ipcMain.removeHandler('auth:session-status');ipcMain.handle('auth:session-status',status);
  const activeRuns=new Map();
  const main=fs.readFileSync(path.resolve(__dirname,'../../main.js'),'utf8');
  vm.runInNewContext(main.slice(main.indexOf('  const historyCall='),main.indexOf('  const privateArtifactCall=')),{ipcMain,fromMainWindow,engineOwnerSession:owner,historyStore,preparedChat,activeRuns,sessionGuard:{current:()=>owner.revision()},abortRun:()=>{},artifactStoreFor:()=>({card:()=>null}),hasActiveRun:()=>activeRuns.size>0,protectedHostWorkflow:{resume:async()=>({state:'unknown'})}});
  function accept(e,wire){
    assert.ok(fromMainWindow(e));assert.ok(owner.matchesRevision(wire.ownerRevision));
    assert.deepEqual(Object.keys(wire).sort(),['ownerRevision','preparedId','requestId']);
    const lease=owner.capture(),{request,bindingDigest}=preparedChat.consume(lease,wire.preparedId),req={...request,requestId:wire.requestId};
    assert.equal(historyStore.input(lease,req.conversationId,req.historyUserMessageId,req.historyRunId,req.historyAssistantMessageId).text,req.prompt);
    activeRuns.set(wire.requestId,{lease,req,bindingDigest,conversationId:req.conversationId,generation:lease.epoch,text:'',fileIds:[],sources:undefined,quote:undefined});return req;
  }
  function send(requestId,channel,value){
    const r=activeRuns.get(requestId);if(r&&owner.isCurrent(r.lease)&&!historyStore.isTombstoned(r.lease,r.req.historyRunId,r.req.conversationId)){
      if(channel==='chat:chunk')r.text+=String(value??'');
      else if(channel==='chat:file'&&value?.id)r.fileIds.push(value.id);
      else if(channel==='chat:sources')r.sources=value;
      else if(channel==='chat:quote')r.quote=value;
      else if(channel==='chat:done'||channel==='chat:error'){
        const terminalState=channel==='chat:done'?'completed':'failed',text=channel==='chat:done'?String(value??r.text):r.text;
        // The test explicitly supplies a synthetic terminal provider result;
        // the actual main-only projector persists it before renderer delivery.
        const receipt={version:1,bindingDigest:r.bindingDigest,terminalState,text};
        privateWorkflows.bind(r.lease).put('workflow-output',r.req.historyRunId+'-fixture-terminal',receipt);
        historyStore.projectTerminal(r.lease,{chatId:r.req.conversationId,runId:r.req.historyRunId,userMessageId:r.req.historyUserMessageId,assistantMessageId:r.req.historyAssistantMessageId,seq:2,terminalState,text,fileIds:[...new Set(r.fileIds)]});
        activeRuns.delete(requestId);
      }
    }
    win.webContents.send(channel,{requestId,value});
  }
  const read=id=>historyStore.read(owner.capture(),id);
  const list=()=>historyStore.list(owner.capture()).items.map(row=>read(row.id));
  const seed=({id=randomUUID(),title='Synthetic fixture',messages=[],titleState='generated'})=>{const now=new Date().toISOString();historyStore.commit(owner.capture(),{chatId:id,opId:randomUUID(),expectedRevision:0,metadata:{title,titleState,createdAt:now,updatedAt:now},messages:messages.map(m=>({id:randomUUID(),...m}))});return id;};
  status();return {owner,status,historyStore,privateWorkflows,preparedChat,accept,send,read,list,seed,activeRuns};
}
module.exports={installProtectedGui};
