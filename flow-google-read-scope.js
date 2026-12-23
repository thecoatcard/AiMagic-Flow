'use strict';
// Exact allowlist and conservative syntax for Google file/sheet reads. This
// module authorizes no writes, account overrides, unbounded cell ranges or
// arbitrary provider query language. The caller still verifies schema, owner,
// fresh connection receipt and current user request at dispatch.
const SHEET_SEARCH='GOOGLESHEETS_SEARCH_SPREADSHEETS';
const SHEET_NAMES='GOOGLESHEETS_GET_SHEET_NAMES';
const SHEET_VALUES='GOOGLESHEETS_VALUES_GET';
const DRIVE_LIST='GOOGLEDRIVE_LIST_FILES';
const DRIVE_FIND='GOOGLEDRIVE_FIND_FILE';
const DRIVE_META='GOOGLEDRIVE_GET_FILE_METADATA';
const GOOGLE_READS=new Set([SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES,DRIVE_LIST,DRIVE_FIND,DRIVE_META]);
const SEARCH=new Set([SHEET_SEARCH,DRIVE_LIST,DRIVE_FIND]);
const SHEET_ID=/^[A-Za-z0-9_-]{10,128}$/;
const FILE_TYPE='application/vnd.google-apps.spreadsheet';
const SENSITIVE=/\b(?:passwords?|passcodes?|otp|one.?time (?:code|password)|verification codes?|recovery codes?|reset links?|bank statements?|tax returns?|secret keys?|private keys?|api keys?|access tokens?|refresh tokens?|social security|credit cards?|bank accounts?|medical records?|passport|financial records?|wire transfer)\b/i;
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const exactTitle=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.normalize('NFKC').trim().toLowerCase()===b.normalize('NFKC').trim().toLowerCase();
const clean=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' '):'';
function namedInRequest(value,text){const v=clean(value);return v.length>=2&&!/^(?:all|my|the|files?|drive|sheets?|spreadsheets?|google|documents?|everything|recent|latest|data|report)$/.test(v)&&(' '+clean(text)+' ').includes(' '+v+' ');}
const sheetRequest=text=>/\b(?:google sheets?|sheets?|spreadsheets?)\b/i.test(text);
const driveRequest=text=>/\b(?:google drive|drive|files?|folders?)\b/i.test(text);
const googleReadIntent=text=>/\b(?:read|fetch|retrieve|find|search|show|list|get|check|look(?:\s+up)?|review|view|summari[sz]e|count|what|which|how many|tell me|give me|analy[sz]e)\b/i.test(text);
const safeName=v=>typeof v==='string'&&v.trim().length>=2&&v.length<=120&&!/[\r\n{}|]/.test(v)&&!SENSITIVE.test(v);
const smallLimit=v=>Number.isSafeInteger(v)&&v>0&&v<=50;
const searchFlags=new Set(['query','search_type','max_results']);
function sheetSearchTarget(args,text){
  if(!plain(args)||!Object.keys(args).every(k=>searchFlags.has(k))||!safeName(args.query)||!namedInRequest(args.query,text))return null;
  if(args.search_type!==undefined&&args.search_type!=='name')return null;
  if(args.max_results!==undefined&&!smallLimit(args.max_results))return null;
  return args.query;
}
function driveTarget(tool,args,text){
  if(!plain(args)||!Object.keys(args).every(k=>['q','query','page_size','pageSize','max_results','fields'].includes(k)))return null;
  if(Object.hasOwn(args,'q')&&Object.hasOwn(args,'query'))return null;
  for(const k of ['page_size','pageSize','max_results'])if(args[k]!==undefined&&!smallLimit(args[k]))return null;
  if(args.fields!==undefined&&!(typeof args.fields==='string'&&/^\s*(?:nextPageToken\s*,\s*)?files\(\s*(?:id|name|mimeType|trashed|modifiedTime|webViewLink)(?:\s*,\s*(?:id|name|mimeType|trashed|modifiedTime|webViewLink))*\s*\)\s*$/.test(args.fields)))return null;
  const q=args.q??args.query;
  if(tool===DRIVE_FIND&&safeName(q)&&namedInRequest(q,text)&&!/[=]/.test(q))return q;
  if(!safeName(q)||q.length>320)return null;
  // Only a name predicate and the harmless narrowing clauses below. Never
  // allow content search, OR, account/owner/permission filters or cursors.
  const match=/^name\s+(?:contains|=)\s+'([^'\\]+)'((?:\s+and\s+(?:trashed\s*=\s*false|mimeType\s*=\s*'application\/vnd\.google-apps\.spreadsheet'))*)$/i.exec(q);
  const target=match?.[1];
  return target && namedInRequest(target,text) && !SENSITIVE.test(target)?target:null;
}
function targetFor(tool,args,text){return tool===SHEET_SEARCH?sheetSearchTarget(args,text):[DRIVE_LIST,DRIVE_FIND].includes(tool)?driveTarget(tool,args,text):null;}
function spreadsheetId(args){return plain(args)&&typeof args.spreadsheet_id==='string'&&SHEET_ID.test(args.spreadsheet_id)?args.spreadsheet_id:null;}
function fileId(args){return plain(args)&&typeof args.file_id==='string'&&SHEET_ID.test(args.file_id)?args.file_id:null;}
const colIndex=s=>[...s].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
function parseRange(raw){
  if(typeof raw!=='string'||raw.length>180||/[\r\n]/.test(raw))return null;
  const m=/^(?:('(?:[^']|'')+'|[^!'\[\]:]+)!)?([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/i.exec(raw.trim());
  if(!m)return null;
  const tab=m[1]?.startsWith("'")?m[1].slice(1,-1).replace(/''/g,"'"):m[1]||null;
  if(tab&&(!safeName(tab)||/[!\[\]:]/.test(tab)))return null;
  const c1=colIndex(m[2].toUpperCase()),r1=Number(m[3]),c2=m[4]?colIndex(m[4].toUpperCase()):c1,r2=m[5]?Number(m[5]):r1;
  const cells=(c2-c1+1)*(r2-r1+1);
  if(c2<c1||r2<r1||c2>18278||r2>10000000||r2-r1+1>1000||c2-c1+1>100||cells>30000)return null;
  return {tab,c1,c2,r1,r2,cells};
}
function explicitRanges(text){
  const raw=String(text);
  const matches=[...raw.matchAll(/(?:('(?:[^']|'')+'|[\w.-]+)!)?\b[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})\b/gi)].map(m=>m[0]);
  for(const m of raw.matchAll(/\b(?:cell|range)\s+((?:('(?:[^']|'')+'|[\w.-]+)!)?[A-Z]{1,3}[1-9]\d{0,6})(?![\w:])/gi))matches.push(m[1]);
  for(const m of raw.matchAll(/(?:'[^']+'|[\w.-]+)![A-Z]{1,3}[1-9]\d{0,6}(?![\w:])/gi))matches.push(m[0]);
  return matches.map(parseRange).filter(Boolean);
}
function metadataOnly(text){return /\b(?:headers? only|metadata only|titles? only|only (?:the )?(?:headers?|metadata|titles?|sheet names|tab names)|(?:list|show|count|how many|number of)\s+(?:the |my |all )?(?:sheet names|tab names|tabs))\b/i.test(text);}
function rangeWithinRequest(range,request){
  if(!range||metadataOnly(request))return false;
  const explicit=explicitRanges(request);
  if(explicit.length)return explicit.some(x=>(!x.tab||x.tab===range.tab)&&range.c1>=x.c1&&range.c2<=x.c2&&range.r1>=x.r1&&range.r2<=x.r2);
  // Unparseable requested ranges/row constraints are not a license to expand.
  if(/\b(?:range|columns?|rows?|cells?)\s+(?:[A-Za-z0-9]+\s*[:\-]|\d+)|\b(?:first|last|top|bottom|only)\s+\d+\s+(?:rows?|columns?|cells?)\b/i.test(request))return false;
  const requestedTab=/\btab\s+['"]([^'"\r\n]+)['"]|['"]([^'"\r\n]+)['"]\s+tab\b/i.exec(request);
  if(requestedTab&&range.tab!==(requestedTab[1]||requestedTab[2]))return false;
  if(/\b(?:tab|worksheet)\b/i.test(request)&&(!range.tab||!namedInRequest(range.tab,request)))return false;
  return true;
}
function sheetValueArgs(args,request){
  const id=spreadsheetId(args);if(!id||!Object.keys(args).every(k=>['spreadsheet_id','range','major_dimension','value_render_option','date_time_render_option'].includes(k)))return null;
  if(args.major_dimension!==undefined&&args.major_dimension!=='ROWS')return null;
  if(args.value_render_option!==undefined&&!['FORMATTED_VALUE','UNFORMATTED_VALUE'].includes(args.value_render_option))return null;
  if(args.date_time_render_option!==undefined&&!['SERIAL_NUMBER','FORMATTED_STRING'].includes(args.date_time_render_option))return null;
  const range=parseRange(args.range);
  return rangeWithinRequest(range,request)?{id,range}:null;
}
function detailSpec(tool,args,request){
  if(tool===SHEET_NAMES){const id=spreadsheetId(args);return id&&Object.keys(args).length===1?{kind:'google-sheet',id}:null;}
  if(tool===SHEET_VALUES){const r=sheetValueArgs(args,request);return r&&r.range.tab?{kind:'google-sheet-tab',id:r.id+'!'+r.range.tab}:null;}
  if(tool===DRIVE_META){const id=fileId(args);return id&&Object.keys(args).length===1?{kind:'google-drive-file',id}:null;}
  return null;
}
const exactIdInRequest=(id,request)=>new RegExp('(?:^|[^A-Za-z0-9_-])'+id+'(?:$|[^A-Za-z0-9_-])').test(request);
function directScope(tool,args,request){
  if(!googleReadIntent(request)||(!sheetRequest(request)&&!driveRequest(request)))return false;
  if(SEARCH.has(tool))return (tool!==SHEET_SEARCH||sheetRequest(request))&&!!targetFor(tool,args,request);
  if(tool===SHEET_NAMES){const ref=detailSpec(tool,args,request);return sheetRequest(request)&&!!ref&&exactIdInRequest(ref.id,request);}
  if(tool===SHEET_VALUES){const value=sheetValueArgs(args,request);return sheetRequest(request)&&!!value&&exactIdInRequest(value.id,request)&&explicitRanges(request).length>0;}
  if(tool===DRIVE_META){const ref=detailSpec(tool,args,request);return driveRequest(request)&&!!ref&&exactIdInRequest(ref.id,request);}
  return false;
}
function receiptRefs(tool,data,args,request){
  if(!plain(data))return [];
  if(SEARCH.has(tool)){
    const target=targetFor(tool,args,request);if(!target)return [];
    // Google Drive exposes files[].id/name/mimeType. Sheets search may expose
    // the corresponding spreadsheets array; never traverse nested payload text.
    const rows=tool===SHEET_SEARCH?(Array.isArray(data.spreadsheets)?data.spreadsheets:data.files):data.files;
    if(!Array.isArray(rows)||rows.length>50)return [];
    const ids=new Set();
    for(const row of rows){
      if(!plain(row)||row.trashed===true||!safeName(row.name)||!exactTitle(row.name,target)||!SHEET_ID.test(row.id||''))continue;
      if(tool===SHEET_SEARCH&&row.mimeType!==undefined&&row.mimeType!==FILE_TYPE)continue;
      if([DRIVE_LIST,DRIVE_FIND].includes(tool)&&sheetRequest(request)&&row.mimeType!==FILE_TYPE)continue;
      ids.add(row.id);
    }
    if(ids.size!==1)return [];
    return [{kind:tool===SHEET_SEARCH?'google-sheet':'google-drive-file',id:[...ids][0]}];
  }
  if(tool===SHEET_NAMES){
    const ref=detailSpec(tool,args,request);if(!ref)return [];
    if(typeof data.spreadsheet_id==='string'&&data.spreadsheet_id!==ref.id)return [];
    if(typeof data.spreadsheetId==='string'&&data.spreadsheetId!==ref.id)return [];
    const names=Array.isArray(data.sheet_names)?data.sheet_names:Array.isArray(data.sheetNames)?data.sheetNames:data.sheets;
    if(!Array.isArray(names)||names.length>32)return [];
    const candidates=names.flatMap(row=>{
      const name=typeof row==='string'?row:plain(row)&&plain(row.properties)?row.properties.title:null;
      return safeName(name)&&!/[!\[\]:]/.test(name)?[{kind:'google-sheet-tab',id:ref.id+'!'+name,tab:name}]:[];
    });
    // When the user explicitly names a tab, don't reuse the metadata list to
    // authorize a different tab. All-tab requests are still bounded by range.
    const named=candidates.filter(row=>namedInRequest(row.tab,request));
    const mentionsTab=/\b(?:tabs?|worksheets?)\b/i.test(request)&&!/\b(?:all|every|each)\s+(?:tabs?|worksheets?)\b/i.test(request);
    if(mentionsTab&&!named.length&&!metadataOnly(request))return [];
    return (named.length&&mentionsTab?named:candidates).map(({kind,id})=>({kind,id}));
  }
  return [];
}
module.exports={GOOGLE_READS,SEARCH,SHEET_SEARCH,SHEET_NAMES,SHEET_VALUES,DRIVE_LIST,DRIVE_FIND,DRIVE_META,directScope,detailSpec,receiptRefs,metadataOnly,sheetRequest};
