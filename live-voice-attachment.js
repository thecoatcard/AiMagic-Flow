'use strict';
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.FlowLiveVoiceAttachment=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 const TYPES=Object.freeze({txt:'text/plain',md:'text/plain',csv:'text/plain',log:'text/plain',json:'text/plain',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png'});
 const MAX_TEXT=16*1024,MAX_IMAGE=128*1024;
 const ACCEPT=Object.keys(TYPES).map(e=>'.'+e).join(',');
 const MESSAGE='Choose text (TXT, MD, CSV, LOG, JSON) up to 16 KB or JPG/PNG up to 128 KB. PDF and Office files are not available in Live Voice yet.';
 const type=name=>{const ext=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];return Object.hasOwn(TYPES,ext)?TYPES[ext]:null;};
 const limit=mime=>mime==='text/plain'?MAX_TEXT:MAX_IMAGE;
 function checkBytes(mime,bytes){
  if(!Object.values(TYPES).includes(mime)||!bytes.length||bytes.length>limit(mime))throw Error(MESSAGE);
  const starts=s=>s.every((v,i)=>bytes[i]===v);
  if(mime==='text/plain'){let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('This file must be valid UTF-8 text.');}if(!text.trim()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))throw Error('This file must contain readable UTF-8 text.');}
  if(mime==='image/png'&&!starts([137,80,78,71,13,10,26,10]))throw Error('This file is not a valid PNG.');
  if(mime==='image/jpeg'&&(bytes.length<5||!starts([255,216,255])||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217))throw Error('This file is not a valid JPEG.');
 }
 function checkFile(f){const mime=type(f?.name);if(!mime||!Number.isSafeInteger(f?.size)||f.size<1||f.size>limit(mime))throw Error(MESSAGE);return mime;}
 async function read(f,current){const mime=checkFile(f);if(!current())throw Error('The call or selection changed.');const bytes=new Uint8Array(await f.arrayBuffer());if(!current()||bytes.length!==f.size)throw Error('The call or file changed.');checkBytes(mime,bytes);let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return {mime,data:btoa(s)};}
 function validate(item){if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['mime','data'].includes(k))||!Object.values(TYPES).includes(item.mime)||typeof item.data!=='string'||!item.data.length||item.data.length>Math.ceil(limit(item.mime)/3)*4||item.data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(item.data))throw Error(MESSAGE);const b=Buffer.from(item.data,'base64');if(b.toString('base64')!==item.data)throw Error('Invalid file encoding.');checkBytes(item.mime,b);return {mime:item.mime,data:item.data};}
 return {ACCEPT,MESSAGE,checkFile,read,validate};
});
