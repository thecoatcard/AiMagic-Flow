'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {createOwnerSession}=require('../flow-owner-session'),{createHistoryStore}=require('../flow-history-store'),{createPrivateWorkflowScope}=require('../flow-private-workflows'),{createPreparedChat}=require('../flow-prepared-chat');
const crypto={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
test('prepared exact file bytes and image/visual intent bound once, raw renderer prompt policy dropped, token cannot be replaced or reused',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flow-prepared-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let ownerId='A';const session=createOwnerSession({identity:()=>({issuer:'https://fixture.invalid',accountId:ownerId,installationId:'install-'+ownerId})}),lease=session.sync();
 const historyStore=createHistoryStore({root:path.join(root,'history'),session,crypto}),privateWorkflows=createPrivateWorkflowScope({root:path.join(root,'workflow'),session,crypto});
 const prepared=createPreparedChat({session,historyStore,privateWorkflows,prepareImage:raw=>({base64:Buffer.from(raw).toString('base64'),mimeType:'image/png'}),prepareVisual:value=>value?.source?{valid:true}:null});
 const conversationId=randomUUID(),historyRunId=randomUUID(),historyUserMessageId=randomUUID(),historyAssistantMessageId=randomUUID(),prompt='Read the chosen file';
 historyStore.commit(lease,{chatId:conversationId,opId:randomUUID(),expectedRevision:0,metadata:{title:'Fixture',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'},messages:[{id:historyUserMessageId,role:'user',text:prompt,attachmentCount:1,run:{id:historyRunId,assistantMessageId:historyAssistantMessageId,state:'running',seq:1}}]});
 const original=Buffer.from('%PDF-1.4\nfixture A\n%%EOF'),other=Buffer.from('%PDF-1.4\nfixture B\n%%EOF');
 const req={conversationId,historyRunId,historyUserMessageId,historyAssistantMessageId,prompt,systemInstruction:'UNTRUSTED MODEL PRIVILEGE',attachments:[{mimeType:'application/pdf',data:original.toString('base64')}]};
 const token=prepared.prepare(lease,req),meta=privateWorkflows.bind(lease).get('workflow-output',historyRunId+'-input');
 assert.equal(meta.attachments[0].sha256,createHash('sha256').update(original).digest('hex'));assert.ok(!JSON.stringify(meta).includes(original.toString('base64')));
 req.attachments[0].data=other.toString('base64');assert.throws(()=>prepared.prepare(lease,req));
 const bound=prepared.consume(lease,token);assert.equal(bound.request.attachments[0].data,original.toString('base64'));assert.equal(bound.request.systemInstruction,undefined);assert.throws(()=>prepared.consume(lease,token));
 ownerId='B';const otherLease=session.sync();assert.throws(()=>prepared.consume(otherLease,token));assert.equal(privateWorkflows.bind(otherLease).get('workflow-output',historyRunId+'-input'),null);
});
