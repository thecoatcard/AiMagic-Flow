'use strict';
// Main-process only. One append per committed mutation; the encrypted head is
// authority, the in-memory owner index is derived and may be rebuilt.
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const hash=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value);
const ID=/^[A-Za-z0-9_-]{1,120}$/;
const validId=v=>typeof v==='string'&&ID.test(v);
const FILE=/^[a-f0-9]{64}\.head\.bin$/;
const BATCH=/^[a-f0-9]{64}\.[a-f0-9-]{36}\.batch\.bin$/;
const MAX_B=64*1024,MAX_HEAD=4*1024*1024,MAX_MESSAGES=5000,MAX_OPS=10000;
const err=(code='FLOW_HISTORY_UNAVAILABLE')=>Object.assign(Error('Protected conversation history is unavailable or changed. Existing data was preserved.'),{code});
function object(v){return !!v&&typeof v==='object'&&!Array.isArray(v);}
function bytes(v){return Buffer.byteLength(JSON.stringify(v),'utf8');}
function date(v){return typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v));}
function ensureDir(dir){fs.mkdirSync(dir,{recursive:true,mode:0o700});const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||path.resolve(fs.realpathSync(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw err();}
function readEncrypted(file,crypto,max){let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw err();}if(!st.isFile()||st.isSymbolicLink()||st.size>max*2)throw err();try{const v=JSON.parse(crypto.decryptString(fs.readFileSync(file)));if(bytes(v)>max||!object(v))throw err();return v;}catch{throw err();}}
function atomic(file,value,crypto,current,{create=false,max=MAX_HEAD}={}){if(bytes(value)>max)throw err('FLOW_HISTORY_LIMIT');current();const encrypted=crypto.encryptString(JSON.stringify(value));if(!Buffer.isBuffer(encrypted)||encrypted.length>max*2)throw err();const tmp=path.join(path.dirname(file),randomUUID()+'.tmp');try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,encrypted);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}if(JSON.stringify(readEncrypted(tmp,crypto,max))!==JSON.stringify(value))throw err();current();if(create)fs.linkSync(tmp,file);else fs.renameSync(tmp,file);}finally{try{fs.unlinkSync(tmp);}catch{}}}
function metadata(v){if(!object(v)||typeof v.title!=='string'||v.title.length>512||!date(v.createdAt)||!date(v.updatedAt))throw err('FLOW_HISTORY_INVALID');const out={title:v.title,createdAt:v.createdAt,updatedAt:v.updatedAt};if(['pending','requested','generated','fallback'].includes(v.titleState))out.titleState=v.titleState;if(Number.isInteger(v.titleRetries)&&v.titleRetries>=0&&v.titleRetries<=2)out.titleRetries=v.titleRetries;return out;}
function message(v){if(!object(v)||!validId(v.id)||!['user','model'].includes(v.role)||typeof v.text!=='string'||bytes(v)>MAX_B||Object.keys(v).some(k=>!['id','role','text','run','voiceCommit','voiceTurn','attachmentCount','attachments','artifactRecovery','fileIds','sources','quote','activity','visualRepair','createdAt','schedulePreview'].includes(k)))throw err('FLOW_HISTORY_INVALID');
 if(v.schedulePreview!==undefined&&(v.role!=='model'||!object(v.schedulePreview)||bytes(v.schedulePreview)>16*1024||typeof v.schedulePreview.id!=='string'||typeof v.schedulePreview.digest!=='string'||v.schedulePreview.policyVersion!==1))throw err('FLOW_HISTORY_INVALID');
 if(v.createdAt!==undefined&&!date(v.createdAt))throw err('FLOW_HISTORY_INVALID');
 if(v.fileIds!==undefined&&(!Array.isArray(v.fileIds)||v.fileIds.length>10||v.fileIds.some(id=>typeof id!=='string'||!validId(id))))throw err('FLOW_HISTORY_INVALID');
 if(v.attachments!==undefined&&(!Array.isArray(v.attachments)||v.attachments.length>4||v.attachments.some(a=>!object(a)||Object.keys(a).some(k=>!['name','size','type','mimeType','isImage','id','persisted'].includes(k)))))throw err('FLOW_HISTORY_INVALID');
 if(v.run!==undefined&&(!object(v.run)||!validId(v.run.id)||!['running','completed','interrupted','failed','unknown','stopped'].includes(v.run.state)||(v.run.seq!==undefined&&(!Number.isSafeInteger(v.run.seq)||v.run.seq<1))))throw err('FLOW_HISTORY_INVALID');
 return clone(v);
}
function validReplacement(previous,row){
 if(previous.role!==row.role||previous.text!==row.text||previous.id!==row.id)return false;
 const {run:oldRun,activity:oldActivity,...oldBase}=previous,{run:newRun,activity:newActivity,...newBase}=row;
 if(JSON.stringify(oldBase)!==JSON.stringify(newBase))return false;
 if(JSON.stringify(oldActivity)!==JSON.stringify(newActivity)&&!(previous.role==='model'&&previous.voiceTurn&&!oldActivity&&object(newActivity)))return false;
 if(JSON.stringify(oldRun)===JSON.stringify(newRun))return true;
 if(!oldRun)return previous.role==='user'&&typeof previous.voiceCommit==='string'&&newRun?.state==='running'&&(newRun.seq===undefined||newRun.seq===1);
 if(!newRun||oldRun.id!==newRun.id||oldRun.assistantMessageId!==newRun.assistantMessageId||oldRun.state!=='running')return false;
 if(oldRun.seq!==undefined&&newRun.seq!==oldRun.seq+1)return false;
 return true;
}
function createHistoryStore({root,session,crypto,beforeHead=()=>{},afterHead=()=>{}}){
 const indexByLease=new WeakMap();
 function current(lease){session.requireCurrent(lease);if(!crypto?.isEncryptionAvailable?.())throw err();}
 function scope(lease){current(lease);const key=hash(JSON.stringify(['history-v3',lease.issuer,lease.accountId]));ensureDir(root);const dir=path.join(root,key);ensureDir(dir);return{key,dir};}
 function chatScope(lease,chatId){if(typeof chatId!=='string'||!validId(chatId))throw err('FLOW_HISTORY_INVALID');const {key,dir}=scope(lease),chatKey=hash(JSON.stringify([key,chatId]));return{key,dir,chatKey,file:path.join(dir,chatKey+'.head.bin')};}
 function readHead(lease,chatId){const s=chatScope(lease,chatId),v=readEncrypted(s.file,crypto,MAX_HEAD);if(v===null)return{...s,head:null};if(v.version!==1||v.key!==s.key||v.chatId!==chatId||!Number.isSafeInteger(v.revision)||v.revision<1||typeof v.deleted!=='boolean'||!Number.isSafeInteger(v.deleteEpoch)||!Array.isArray(v.entries)||v.entries.length>MAX_MESSAGES||!Array.isArray(v.receipts)||v.receipts.length>MAX_OPS||v.entries.some(e=>!validId(e.id)||typeof e.file!=='string'||!BATCH.test(e.file)||!e.file.startsWith(s.chatKey+'.')||!Number.isSafeInteger(e.revision)||e.revision<1||e.revision>v.revision))throw err();if(new Set(v.entries.map(e=>e.id)).size!==v.entries.length||v.receipts.some(r=>!object(r)||!validId(r.id)||!/^[a-f0-9]{64}$/.test(r.digest)||!Number.isSafeInteger(r.revision)||r.revision<1||r.revision>v.revision)||new Set(v.receipts.map(r=>r.id)).size!==v.receipts.length||v.deleted&&v.entries.length)throw err();if(!v.deleted)metadata(v.metadata);current(lease);return{...s,head:v};}
 function index(lease){current(lease);if(indexByLease.has(lease))return indexByLease.get(lease);const {dir,key}=scope(lease),map=new Map();for(const f of fs.readdirSync(dir)){if(!FILE.test(f))continue;const v=readEncrypted(path.join(dir,f),crypto,MAX_HEAD);if(!v||v.key!==key||!validId(v.chatId)||f!==hash(JSON.stringify([key,v.chatId]))+'.head.bin')throw err();const {head}=readHead(lease,v.chatId);if(!head.deleted)map.set(head.chatId,header(head));}current(lease);indexByLease.set(lease,map);return map;}
 function header(v){return {id:v.chatId,revision:v.revision,deleteEpoch:v.deleteEpoch,messageCount:v.entries.length,...v.metadata};}
 function commit(lease,op){current(lease);if(!object(op)||!validId(op.chatId)||!validId(op.opId)||!Number.isSafeInteger(op.expectedRevision)||op.expectedRevision<0||bytes(op)>MAX_B||Object.keys(op).some(k=>!['chatId','opId','expectedRevision','metadata','messages','delete'].includes(k)))throw err('FLOW_HISTORY_INVALID');const s=readHead(lease,op.chatId),h=s.head,digest=hash(JSON.stringify(op)),prior=h?.receipts.find(r=>r.id===op.opId);if(prior){if(prior.digest!==digest||h.deleted&&op.delete!==true)throw err('FLOW_HISTORY_CONFLICT');return{revision:prior.revision,id:op.chatId};}if(h?.deleted||(h?.revision??0)!==op.expectedRevision)throw err('FLOW_HISTORY_CONFLICT');if((h?.receipts.length??0)>=MAX_OPS)throw err('FLOW_HISTORY_LIMIT');const revision=op.expectedRevision+1;if(!Number.isSafeInteger(revision))throw err('FLOW_HISTORY_LIMIT');
  const deleting=op.delete===true;if(deleting&&!h)throw err('FLOW_HISTORY_CONFLICT');const list=op.messages??[];if(!Array.isArray(list)||list.length>100||deleting&&(list.length||op.metadata))throw err('FLOW_HISTORY_INVALID');const rows=list.map(message);if(new Set(rows.map(r=>r.id)).size!==rows.length)throw err('FLOW_HISTORY_INVALID');const meta=deleting?null:op.metadata?metadata(op.metadata):h?.metadata;if(!deleting&&!meta)throw err('FLOW_HISTORY_INVALID');
  const entries=deleting?[]:clone(h?.entries??[]);const batchName=s.chatKey+'.'+randomUUID()+'.batch.bin';for(const row of rows){const old=entries.find(e=>e.id===row.id);if(old){const previous=readRow(lease,s,old);if(!validReplacement(previous,row))throw err('FLOW_HISTORY_CONFLICT');Object.assign(old,{file:batchName,revision});}else entries.push({id:row.id,file:batchName,revision});}if(entries.length>MAX_MESSAGES)throw err('FLOW_HISTORY_LIMIT');
  const next={version:1,key:s.key,chatId:op.chatId,revision,deleted:deleting,deleteEpoch:(h?.deleteEpoch??0)+(deleting?1:0),metadata:meta,entries,receipts:[...(h?.receipts??[]),{id:op.opId,digest,revision}]};
  if(rows.length)atomic(path.join(s.dir,batchName),{version:1,key:s.key,chatId:op.chatId,revision,rows},crypto,()=>current(lease),{create:true,max:MAX_B});
  beforeHead();atomic(s.file,next,crypto,()=>current(lease));
  const cached=indexByLease.get(lease);if(cached){if(deleting)cached.delete(op.chatId);else cached.set(op.chatId,header(next));}
  afterHead();current(lease);
  // Only prune batches when no committed message references them. On a crash,
  // the durable head/tombstone remains the authority; orphan cleanup is optional.
  const referenced=new Set(entries.map(e=>e.file));for(const f of new Set(h?.entries.map(e=>e.file)??[]))if(!referenced.has(f)){try{const file=path.join(s.dir,f),st=fs.lstatSync(file);if(st.isFile()&&!st.isSymbolicLink())fs.unlinkSync(file);}catch{}}
  return{revision,id:op.chatId};
 }
 function readRow(lease,s,e,cache){current(lease);let v=cache?.get(e.file);if(!v){v=readEncrypted(path.join(s.dir,e.file),crypto,MAX_B);cache?.set(e.file,v);}if(!v||v.version!==1||v.key!==s.key||v.chatId!==s.head.chatId||v.revision!==e.revision||!Array.isArray(v.rows))throw err();const row=v.rows.find(m=>m.id===e.id);if(!row)throw err();return message(row);}
 function page(lease,chatId,{offset=0,revision,limit=50}={}){const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)return null;if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100||revision!==undefined&&revision!==h.revision)throw err('FLOW_HISTORY_CONFLICT');const messages=[],cache=new Map();let size=0,i=offset;for(;i<h.entries.length&&messages.length<limit;i++){const row=readRow(lease,s,h.entries[i],cache),n=bytes(row);if(size+n>MAX_B-1024){if(!messages.length)throw err('FLOW_HISTORY_LIMIT');break;}messages.push(row);size+=n;}current(lease);return{...header(h),messages,nextOffset:i<h.entries.length?i:null};}
 function list(lease,{offset=0,limit=50,cursorRevision}={}){if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50)throw err('FLOW_HISTORY_INVALID');const rows=[...index(lease).values()].sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)||a.id.localeCompare(b.id));const revision=hash(JSON.stringify(rows.map(row=>[row.id,row.revision])));if(cursorRevision!==undefined&&cursorRevision!==revision)throw err('FLOW_HISTORY_CONFLICT');current(lease);return{items:clone(rows.slice(offset,offset+limit)),revision,nextOffset:offset+limit<rows.length?offset+limit:null};}
 function select({ownerLease,conversationId,sourceIds,limit=8,signal}){if(signal?.aborted)return[];if(!Number.isInteger(limit)||limit<1||limit>96||sourceIds!==undefined&&(!Array.isArray(sourceIds)||sourceIds.length>96||sourceIds.some(id=>!validId(id))))throw err('FLOW_HISTORY_INVALID');const s=readHead(ownerLease,conversationId),h=s.head;if(!h||h.deleted)return[];const entries=h.entries.filter(e=>!sourceIds||sourceIds.includes(e.id)).slice(-limit);const cache=new Map();const refs=entries.map(e=>{const row=readRow(ownerLease,s,e,cache);return{sourceKind:'conversation_message',sourceId:e.id,conversationId,messageId:e.id,ownerAccountId:ownerLease.accountId,sourceRevision:e.revision,createdAt:row.createdAt??h.metadata.createdAt,consentRevision:0,deleteEpoch:h.deleteEpoch,role:row.role,text:row.text};});current(ownerLease);return signal?.aborted?[]:refs;}
 function validate({ownerLease,refs,signal}){try{current(ownerLease);if(signal?.aborted||!Array.isArray(refs)||refs.length>96)return false;return refs.every(ref=>{if(ref.sourceKind!=='conversation_message'||ref.ownerAccountId!==ownerLease.accountId||ref.sourceId!==ref.messageId||ref.consentRevision!==0)return false;const {head}=readHead(ownerLease,ref.conversationId);const entry=head?.entries.find(e=>e.id===ref.messageId&&e.revision===ref.sourceRevision);if(!head||head.deleted||head.deleteEpoch!==ref.deleteEpoch||!entry)return false;const row=readRow(ownerLease,readHead(ownerLease,ref.conversationId),entry);return (ref.role===undefined||ref.role===row.role)&&(ref.text===undefined||ref.text===row.text);});}catch{return false;}}
 // Called exclusively by main after A05 has durably accepted the actual
 // terminal run event. Receipt sequence is the journal sequence, distinct
 // from the local message-state revision (input=1, terminal=2).
 function projectTerminal(lease,{chatId,runId,userMessageId,assistantMessageId,seq,terminalState,text,fileIds=[],sources,quote,activity,artifactRecovery,schedulePreview}){
  current(lease);if(![chatId,runId,userMessageId,assistantMessageId].every(validId)||!Number.isSafeInteger(seq)||seq<1||!['completed','failed','stopped','interrupted','unknown'].includes(terminalState)||typeof text!=='string'||userMessageId===assistantMessageId)throw err('FLOW_HISTORY_INVALID');
  const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)throw err('FLOW_HISTORY_CONFLICT');const userEntry=h.entries.find(e=>e.id===userMessageId);if(!userEntry)throw err('FLOW_HISTORY_CONFLICT');
  const user=readRow(lease,s,userEntry);if(user.role!=='user'||user.run?.id!==runId||user.run.assistantMessageId!==undefined&&user.run.assistantMessageId!==assistantMessageId)throw err('FLOW_HISTORY_CONFLICT');
  const final={id:assistantMessageId,role:'model',text,...(fileIds.length&&{fileIds}),...(sources&&{sources}),...(quote&&{quote}),...(activity&&{activity}),...(artifactRecovery&&{artifactRecovery}),...(schedulePreview&&{schedulePreview})};
  const existing=h.entries.find(e=>e.id===assistantMessageId);
  if(user.run.state!=='running'){
    if(user.run.state!==terminalState||user.run.receiptSeq!==seq||!existing||JSON.stringify(readRow(lease,s,existing))!==JSON.stringify(final))throw err('FLOW_HISTORY_CONFLICT');
    return {id:chatId,revision:h.revision};
  }
  if(existing||user.run.seq!==1)throw err('FLOW_HISTORY_CONFLICT');
  const terminal={...user,run:{...user.run,state:terminalState,seq:2,receiptSeq:seq}};
  delete terminal.run.partialPreview;
  return commit(lease,{chatId,opId:'terminal-'+hash(JSON.stringify([runId,seq])),expectedRevision:h.revision,metadata:{...h.metadata,updatedAt:new Date().toISOString()},messages:[terminal,final]});
 }
 function input(lease,chatId,messageId,runId,assistantMessageId){
  const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)return null;const e=h.entries.find(row=>row.id===messageId);if(!e)return null;const row=readRow(lease,s,e);return row.role==='user'&&row.run?.id===runId&&(assistantMessageId===undefined||row.run.assistantMessageId===assistantMessageId)?row:null;
 }
 function appendVoice(lease,{chatId,voiceChatId,eventId,role,text,turnId,fileIds=[]}){
  current(lease);if(![chatId,voiceChatId,eventId].every(validId)||!['input','output'].includes(role)||typeof text!=='string'||!text.trim()||text.length>12000||role==='input'&&fileIds.length)throw err('FLOW_HISTORY_INVALID');
  const s=readHead(lease,chatId),h=s.head;if(h?.deleted)throw err('FLOW_HISTORY_CONFLICT');const id='voice-'+hash(JSON.stringify([voiceChatId,role,eventId]));const row={id,role:role==='input'?'user':'model',text,voiceCommit:voiceChatId+':'+role+':'+eventId,...(typeof turnId==='string'&&/^\d{1,12}:\d{1,12}$/.test(turnId)&&{voiceTurn:voiceChatId+':'+turnId}),...(fileIds.length&&{fileIds})};
  const existing=h?.entries.find(e=>e.id===id);if(existing){const prior=readRow(lease,s,existing),{activity,run,...base}=prior;if(JSON.stringify(base)!==JSON.stringify(row))throw err('FLOW_HISTORY_CONFLICT');return {id:chatId,revision:h.revision,row:prior};}
  const now=new Date().toISOString(),meta=h?{...h.metadata,updatedAt:now}:{title:'Live Voice',titleState:'pending',createdAt:now,updatedAt:now};const titles=require('./chat-title');if(role==='input'&&meta.titleState==='pending'&&['Live Voice','New conversation'].includes(meta.title)&&titles.substantive(text))meta.title=titles.fallback(text);const result=commit(lease,{chatId,opId:id,expectedRevision:h?.revision??0,metadata:meta,messages:[row]});return {...result,row};
 }
 function projectVoiceActivity(lease,{chatId,voiceChatId,turnId,eventId,activity}){
  current(lease);if(![chatId,voiceChatId,eventId].every(validId)||typeof turnId!=='string'||!/^\d{1,12}:\d{1,12}$/.test(turnId)||!activity?.steps?.length||!require('./chat-activity').parseToolSnapshot(activity))throw err('FLOW_HISTORY_INVALID');
  const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)return null;const id='voice-'+hash(JSON.stringify([voiceChatId,'output',eventId])),entry=h.entries.find(entry=>entry.id===id);if(!entry)return null;const row=readRow(lease,s,entry);if(row.role!=='model'||row.voiceTurn!==voiceChatId+':'+turnId||row.voiceCommit!==voiceChatId+':output:'+eventId)return null;const value={v:2,...require('./chat-activity').parseToolSnapshot(activity)};if(row.activity){if(JSON.stringify(row.activity)!==JSON.stringify(value))throw err('FLOW_HISTORY_CONFLICT');return {id:chatId,revision:h.revision,row};}
  const next={...row,activity:value};const result=commit(lease,{chatId,opId:'voice-activity-'+hash(JSON.stringify([voiceChatId,turnId])),expectedRevision:h.revision,messages:[next]});return {...result,row:next};
 }
 function voiceInput(lease,{chatId,voiceChatId,eventId,turnId}){
  if(![chatId,voiceChatId,eventId].every(validId)||typeof turnId!=='string'||!/^\d{1,12}:\d{1,12}$/.test(turnId))return null;
  const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)return null;
  const id='voice-'+hash(JSON.stringify([voiceChatId,'input',eventId])),entry=h.entries.find(row=>row.id===id);
  if(!entry)return null;const row=readRow(lease,s,entry);
  if(row.role!=='user'||row.voiceCommit!==voiceChatId+':input:'+eventId||row.voiceTurn!==voiceChatId+':'+turnId)return null;
  current(lease);return {id:chatId,revision:h.revision,row};
 }
 function bindVoiceRun(lease,{chatId,voiceChatId,eventId,turnId,runId,assistantMessageId}){
  if(![runId,assistantMessageId].every(validId))throw err('FLOW_HISTORY_INVALID');
  const proof=voiceInput(lease,{chatId,voiceChatId,eventId,turnId});if(!proof)throw err('FLOW_HISTORY_CONFLICT');
  const s=readHead(lease,chatId),h=s.head,row=proof.row;if(h?.deleted||h?.revision!==proof.revision)throw err('FLOW_HISTORY_CONFLICT');
  if(row.run){if(row.run.id!==runId||row.run.assistantMessageId!==assistantMessageId)throw err('FLOW_HISTORY_CONFLICT');return row;}
  const next={...row,run:{id:runId,assistantMessageId,state:'running',seq:1,startedAt:new Date().toISOString()}};
  commit(lease,{chatId,opId:'voice-run-'+hash(runId),expectedRevision:h.revision,messages:[next]});return next;
 }
 function terminal(lease,{chatId,runId,userMessageId,assistantMessageId}){
  const s=readHead(lease,chatId),h=s.head;if(!h||h.deleted)return null;
  const userEntry=h.entries.find(e=>e.id===userMessageId),assistantEntry=h.entries.find(e=>e.id===assistantMessageId);
  if(!userEntry||!assistantEntry||userMessageId===assistantMessageId)return null;
  const user=readRow(lease,s,userEntry),assistant=readRow(lease,s,assistantEntry);
  if(user.role!=='user'||user.run?.id!==runId||user.run.assistantMessageId!==assistantMessageId||user.run.state==='running'||!Number.isSafeInteger(user.run.receiptSeq)||user.run.receiptSeq<1||assistant.role!=='model')return null;
  current(lease);
  return {...assistant,userMessageId,runId,state:user.run.state,receiptSeq:user.run.receiptSeq};
 }
 function isTombstoned(lease,_runId,chatId){try{const {head}=readHead(lease,chatId);return !head||head.deleted;}catch{return true;}}
 return {commit,read:(lease,id)=>page(lease,id),page,list,select,validate,isCurrent:validate,isTombstoned,projectTerminal,input,appendVoice,projectVoiceActivity,voiceInput,bindVoiceRun,terminal};
}
module.exports={createHistoryStore};
