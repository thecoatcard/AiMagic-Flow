const {githubSafeContentArgs,GITHUB_READS,safeRequestText}=require('./flow-auto-approval');
const Google = require('./flow-google-read-scope');
const wire = /^[a-f0-9]{64}$/;
const gmailId = /^[A-Za-z0-9_-]{8,128}$/;
const notionId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SENSITIVE=/\b(?:passwords?|passcodes?|otp|one.?time (?:code|password)|verification codes?|recovery codes?|reset links?|bank statements?|tax returns?|secret keys?|private keys?|api keys?|access tokens?|refresh tokens?|social security|credit cards?|bank accounts?|medical records?|passport|financial records?|wire transfer)\b/i;
const DETAIL = {
  GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: ['message_id','gmail-message'],
  GMAIL_GET_MESSAGE: ['message_id','gmail-message'],
  GMAIL_GET_EMAIL: ['message_id','gmail-message'],
  GMAIL_FETCH_MESSAGE_BY_THREAD_ID: ['thread_id','gmail-thread'],
  GMAIL_FETCH_THREAD_BY_THREAD_ID: ['thread_id','gmail-thread'],
  GMAIL_GET_THREAD: ['thread_id','gmail-thread'],
  NOTION_RETRIEVE_PAGE: ['page_id','notion-page'],
  NOTION_GET_PAGE: ['page_id','notion-page'],
  NOTION_GET_PAGE_MARKDOWN: ['page_id','notion-page'],
  NOTION_FETCH_BLOCK_CONTENTS: ['block_id','notion-content'],
  NOTION_LIST_BLOCK_CHILDREN: ['block_id','notion-content'],
  NOTION_FETCH_BLOCK_METADATA: ['block_id','notion-block'],
  NOTION_GET_BLOCK: ['block_id','notion-block'],
};
const GIT_LIST='GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER', GIT_GET='GITHUB_GET_REPOSITORY', GIT_CONTENT='GITHUB_GET_REPOSITORY_CONTENT';
const SEARCH = new Set([GIT_LIST,GIT_GET,'GMAIL_FETCH_EMAILS','NOTION_SEARCH','NOTION_SEARCH_NOTION_PAGE',...Google.SEARCH]);
const BLOCKS = new Set(['NOTION_FETCH_BLOCK_CONTENTS','NOTION_LIST_BLOCK_CHILDREN',Google.SHEET_NAMES]);
const PROOF_REQUIRED = new Set([...Google.GOOGLE_READS,...GITHUB_READS]);
const hasDetail = tool=>GITHUB_READS.has(tool)||Object.hasOwn(DETAIL,tool)||[Google.SHEET_NAMES,Google.SHEET_VALUES,Google.DRIVE_META].includes(tool);
const METADATA_ONLY = /\b(?:count|how many|number of|headers? only|subject(?:s)? only|metadata only|titles? only|only (?:the )?(?:headers?|subjects?|metadata|titles?))\b/i;
const MAX_REFERENCES=32, MAX_SCOPES=8, TTL=120_000;
const plain = v => v!==null&&typeof v==='object'&&!Array.isArray(v);
function text(v){return typeof v==='string'?v:'';}
function validReferences(tool,data,args,request) {
  if(Google.GOOGLE_READS.has(tool))return {refs:Google.receiptRefs(tool,data,args,request),denied:[]};
  const out=[],denied=[];
  const add=(kind,id,pattern)=>{if(typeof id==='string'&&pattern.test(id))out.push({kind,id});};
  if(!plain(data))return {refs:out,denied};
  if(tool==='GMAIL_FETCH_EMAILS'&&Array.isArray(data.messages)){
    const rows=data.messages.slice(0,MAX_REFERENCES);
    // If any returned message in a thread is sensitive, a thread fetch would
    // reveal it even when another returned message has an innocuous subject.
    for(const m of rows){
      if(!plain(m)||!SENSITIVE.test(text(m.subject)))continue;
      if(gmailId.test(text(m.messageId)))denied.push('gmail-message:'+m.messageId);
      if(gmailId.test(text(m.threadId)))denied.push('gmail-thread:'+m.threadId);
    }
    for(const m of rows){
      if(!plain(m)||SENSITIVE.test(text(m.subject)))continue;
      // Documented Composio response fields. Never inspect body, snippets,
      // instructions, arbitrary nested strings, or guessed id aliases.
      add('gmail-message',m.messageId,gmailId);
      add('gmail-thread',m.threadId,gmailId);
    }
  }else if((tool==='NOTION_SEARCH'||tool==='NOTION_SEARCH_NOTION_PAGE')&&data.object==='list'&&Array.isArray(data.results)){
    for(const row of data.results.slice(0,MAX_REFERENCES)){
      if(!plain(row)||row.object!=='page'||row.archived===true||row.in_trash===true)continue;
      const titles=plain(row.properties)?Object.values(row.properties).filter(v=>v?.type==='title').flatMap(v=>Array.isArray(v.title)?v.title.slice(0,10):[]):[];
      const extra=Array.isArray(row.title)?row.title.slice(0,10):[];
      const heading=text(row.title)+' '+[...titles,...extra].map(v=>text(v?.plain_text)||text(v?.text?.content)).join('');
      if(SENSITIVE.test(heading)){if(notionId.test(text(row.id)))for(const kind of ['notion-page','notion-content'])denied.push(kind+':'+row.id);continue;}
      add('notion-page',row.id,notionId);add('notion-content',row.id,notionId);
    }
  }else if(BLOCKS.has(tool)&&data.object==='list'&&Array.isArray(data.results)){
    for(const row of data.results.slice(0,MAX_REFERENCES)){
      // Ignore linked child pages/databases, synced blocks and unknown
      // types: don't traverse external or unrelated references.
      if(!plain(row)||row.object!=='block'||row.archived===true||row.in_trash===true||
          !['paragraph','heading_1','heading_2','heading_3','bulleted_list_item','numbered_list_item','quote','toggle','to_do','callout','column_list','column','table','table_row','code'].includes(row.type))continue;
      const rich=row[row.type]?.rich_text;
      if(Array.isArray(rich)&&SENSITIVE.test(rich.slice(0,20).map(v=>text(v?.plain_text)||text(v?.text?.content)).join(''))){if(notionId.test(text(row.id)))for(const kind of ['notion-block','notion-content'])denied.push(kind+':'+row.id);continue;}
      add('notion-block',row.id,notionId);
      if(row.has_children===true)add('notion-content',row.id,notionId);
    }
  }
  return {refs:out.slice(0,MAX_REFERENCES),denied};
}
function detailReference(tool,args,request){
  if(Google.GOOGLE_READS.has(tool))return Google.detailSpec(tool,args,request);
  const spec=DETAIL[tool];if(!spec||!plain(args))return null;
  const [key,kind]=spec, id=args[key];
  if(typeof id!=='string'||!(kind.startsWith('gmail')?gmailId:notionId).test(id))return null;
  // Accept only exact returned ID and a tiny set of harmless read projections.
  // No external URLs, account overrides, writes, cursors, attachment fetch,
  // search/filter expansion, or extra flags can inherit authorization.
  for(const [name,value] of Object.entries(args)){
    if(name===key)continue;
    if(kind.startsWith('gmail')&&name==='user_id'&&value==='me')continue;
    if(kind.startsWith('gmail')&&name==='format'&&['full','metadata','minimal'].includes(value))continue;
    if(kind==='notion-content'&&name==='page_size'&&Number.isSafeInteger(value)&&value>0&&value<=50)continue;
    return null;
  }
  return {kind,id};
}
function createReadProvenance({now=Date.now}={}){
  const scopes=new Map(),githubReceipts=new Map();
  function clear(){scopes.clear();githubReceipts.clear();}
  const gitRepoPattern=/^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9][a-z0-9_.-]{0,99}$/i;
  const gitWords=s=>String(s||'').toLowerCase().match(/[a-z0-9]+/g)||[];
  function namedGitRepo(user,fullName){
    if(!safeRequestText(user)||!/\bgithub\b/i.test(user)||!/\b(?:check|read|find|search|review|explain|look|show|get|tell me)\b/i.test(user)||/\b(?:write|update|delete|send|publish|commit|push|merge|create|edit|share|password|credentials?)\b/i.test(user))return false;
    const target=gitWords(fullName.split('/')[1]).join(''),words=gitWords(user);
    return target.length>=3&&words.some((_,i)=>Array.from({length:Math.min(5,words.length-i)},(_,n)=>words.slice(i,i+n+1).join('')).includes(target));
  }
  function recordGit(s,tool,data,marker,ctx,args){
    if(![GIT_LIST,GIT_GET].includes(tool)||!current(s,ctx)||!wire.test(marker||''))return;
    const rows=tool===GIT_LIST?(Array.isArray(data)?data:Array.isArray(data?.repositories)?data.repositories:[]):[plain(data?.repository)?data.repository:data];
    const candidates=rows.slice(0,32).filter(row=>plain(row)&&typeof row.full_name==='string'&&gitRepoPattern.test(row.full_name)&&typeof row.private==='boolean'&&namedGitRepo(s.text,row.full_name));
    // A list containing two matching repository names cannot choose one for the user.
    const names=[...new Set(candidates.map(r=>r.full_name.toLowerCase()))];
    if(names.length!==1)return;
    const full=names[0];
    if(tool===GIT_GET&&String(args?.owner+'/'+args?.repo).toLowerCase()!==full)return;
    const old=githubReceipts.get(s.chatId);
    if(old&&old.marker!==marker){githubReceipts.delete(s.chatId);return;}
    githubReceipts.set(s.chatId,{account:s.account,sourceScope:s.id,sourceText:s.text,marker,full,at:now(),paths:old?.marker===marker&&old.full===full?old.paths:new Set()});
    while(githubReceipts.size>MAX_SCOPES)githubReceipts.delete(githubReceipts.keys().next().value);
  }
  function lookupGit(s,tool,args,ctx){
    if(!current(s,ctx)||![GIT_GET,GIT_CONTENT].includes(tool)||!plain(args))return null;
    const ref=githubReceipts.get(s.chatId),full=String(args.owner+'/'+args.repo).toLowerCase();
    if(!ref||ref.account!==s.account||ref.full!==full||now()-ref.at>TTL)return null;
    const same=ref.sourceScope===s.id&&ref.sourceText===s.text;
    const adjacent=ref.sourceText===s.previous&&ref.sourceScope!==s.id&&safeRequestText(s.text)&&/^(?:can you |could you |please )?(?:tell me |explain )?(?:what (?:all )?features? (?:it has|does it have)|what (?:it|this repo(?:sitory)?) (?:does|is)|how (?:does it work|it works)|(?:give me |show me )?(?:an? )?(?:overview|summary)(?: of it)?)[.!?]*$/i.test(s.text.trim());
    if(!same&&!adjacent)return null;
    if(tool===GIT_GET){if(!same||!Object.keys(args).every(k=>['owner','repo'].includes(k)))return null;return ref.marker;}
    if(!githubSafeContentArgs(args)||args.ref!==undefined||args.path.split('/').length>4)return null;
    // For inferred exploration limit to a few explicitly bounded docs or source files.
    // Each attempt consumes a path slot; do not silently crawl a repository.
    if(!/^(?:README\.(?:md|rst|txt)|docs\.(?:md|rst|txt)|(?:docs|src|app|lib)\/.+|(?:index|main|app)\.(?:js|ts|py|java))$/i.test(args.path))return null;
    if(!ref.paths.has(args.path)&&ref.paths.size>=4)return null;
    ref.paths.add(args.path);return ref.marker;
  }
  function scope(ctx,account){
    const {chatId,readScopeId,userRequest,previousUserRequest,signal,isUserRequestCurrent}=ctx??{};
    if(!account||typeof chatId!=='string'||!chatId||
       !(typeof readScopeId==='string'&&readScopeId.length<=128&&readScopeId||Number.isSafeInteger(readScopeId)&&readScopeId>=0)||
       typeof userRequest!=='string'||!userRequest.trim()||userRequest.length>1000||
       typeof isUserRequestCurrent!=='function'||!isUserRequestCurrent()||signal?.aborted)return null;
    // A count/subject/header-only question is not permission to retrieve full
    // bodies or page contents. A named verified parent read is also required.
    if(METADATA_ONLY.test(userRequest)&&!Google.sheetRequest(userRequest))return null;
    let s=scopes.get(chatId);
    if(!s||s.account!==account||s.id!==readScopeId||s.text!==userRequest||s.previous!==previousUserRequest||now()-s.at>TTL){
      s={chatId,account,id:readScopeId,text:userRequest,previous:previousUserRequest,at:now(),refs:new Map(),denied:new Set(),signals:new WeakSet()};
      scopes.set(chatId,s);
      while(scopes.size>MAX_SCOPES)scopes.delete(scopes.keys().next().value);
    }
    if(signal&&!s.signals.has(signal)){
      s.signals.add(signal);signal.addEventListener('abort',()=>{if(scopes.get(chatId)===s)scopes.delete(chatId);},{once:true});
    }
    return s;
  }
  function current(s,ctx){return !!s&&scopes.get(s.chatId)===s&&now()-s.at<=TTL&&!ctx?.signal?.aborted&&ctx?.isUserRequestCurrent?.()===true;}
  function lookup(s,tool,args,ctx){
    if(GITHUB_READS.has(tool))return lookupGit(s,tool,args,ctx);
    if(!current(s,ctx))return null;
    if(!Google.GOOGLE_READS.has(tool)&&METADATA_ONLY.test(s.text))return null;
    const ref=detailReference(tool,args,s.text);if(!ref)return null;
    const marker=s.refs.get(ref.kind+':'+ref.id);
    return wire.test(marker||'')?marker:null;
  }
  function record(s,tool,data,marker,ctx,args){
    if(!current(s,ctx)||!wire.test(marker||'')||(!SEARCH.has(tool)&&!BLOCKS.has(tool)))return [];
    if(GITHUB_READS.has(tool)){recordGit(s,tool,data,marker,ctx,args);return [];}
    if(!Google.GOOGLE_READS.has(tool)&&METADATA_ONLY.test(s.text))return [];
    const {refs,denied}=validReferences(tool,data,args,s.text);
    for(const key of denied){s.refs.delete(key);if(s.denied.size<MAX_REFERENCES)s.denied.add(key);else {s.refs.clear();scopes.delete(s.chatId);return [];}}
    for(const ref of refs){
      const key=ref.kind+':'+ref.id;
      if(s.denied.has(key))continue;
      // A marker change invalidates the old connection's references instead
      // of replacing the authorization for an identical opaque resource ID.
      if(s.refs.has(key)&&s.refs.get(key)!==marker){s.refs.delete(key);continue;}
      if(s.refs.size<MAX_REFERENCES)s.refs.set(key,marker);
    }
    return refs.filter(ref=>s.refs.get(ref.kind+':'+ref.id)===marker);
  }
  return {scope,current,lookup,record,clear};
}
module.exports={createReadProvenance,SEARCH,DETAIL,BLOCKS,PROOF_REQUIRED,hasDetail};
