'use strict';
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.FlowLiveVoiceAttachment=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 const TYPES=Object.freeze({txt:'text/plain',md:'text/plain',csv:'text/plain',log:'text/plain',json:'text/plain',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png'});
 const MAX_TEXT=16*1024,MAX_IMAGE=128*1024, MAX_SOURCE_IMAGE=4*1024*1024;
 const ACCEPT=Object.keys(TYPES).map(e=>'.'+e).join(',');
 const MESSAGE='Choose text (TXT, MD, CSV, LOG, JSON) up to 16 KB or JPG/PNG up to 4 MB (compressed locally). PDF and Office files are not available in Live Voice yet.';
 const type=name=>{const ext=String(name||'').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];return Object.hasOwn(TYPES,ext)?TYPES[ext]:null;};
 const limit=mime=>mime==='text/plain'?MAX_TEXT:MAX_IMAGE;
 function imageDimensions(mime,b){
  let w=0,h=0;
  if(mime==='image/png'&&b.length>=24&&b[8]===0&&b[9]===0&&b[10]===0&&b[11]===13&&[73,72,68,82].every((v,i)=>b[12+i]===v)){const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);w=dv.getUint32(16);h=dv.getUint32(20);}
  else if(mime==='image/jpeg'){let i=2;const sof=new Set([192,193,194,195,197,198,199,201,202,203,205,206,207]);while(i+3<b.length){if(b[i++]!==255)break;while(i<b.length&&b[i]===255)i++;if(i+3>b.length)break;const m=b[i++];if(m===218||m===217)break;if(m===1||m>=208&&m<=215)continue;const n=b[i]*256+b[i+1];if(n<2||i+n>b.length)break;if(sof.has(m)&&n>=8){h=b[i+3]*256+b[i+4];w=b[i+5]*256+b[i+6];break;}i+=n;}}
  if(!w||!h||w>8192||h>8192||w*h>16*1024*1024)throw Error('Choose a valid image no larger than 16 megapixels.');
  return {width:w,height:h};
 }
 function checkBytes(mime,bytes,source=false){
  if(!Object.values(TYPES).includes(mime)||!bytes.length||bytes.length>(source&&mime!=='text/plain'?MAX_SOURCE_IMAGE:limit(mime)))throw Error(MESSAGE);
  const starts=s=>s.every((v,i)=>bytes[i]===v);
  if(mime==='text/plain'){let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('This file must be valid UTF-8 text.');}if(!text.trim()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))throw Error('This file must contain readable UTF-8 text.');}
  if(mime==='image/png'&&!starts([137,80,78,71,13,10,26,10]))throw Error('This file is not a valid PNG.');
  if(mime==='image/jpeg'&&(bytes.length<5||!starts([255,216,255])||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217))throw Error('This file is not a valid JPEG.');
  if(mime!=='text/plain')imageDimensions(mime,bytes);
 }
 function checkFile(f){const mime=type(f?.name);if(!mime||!Number.isSafeInteger(f?.size)||f.size<1||f.size>(mime==='text/plain'?MAX_TEXT:MAX_SOURCE_IMAGE))throw Error(MESSAGE);return mime;}
 async function compressImage(mime,bytes,current){
  const {width,height}=imageDimensions(mime,bytes);
  if(typeof createImageBitmap!=='function'||typeof document==='undefined')throw Error('This image is too large for Live Voice on this device.');
  const factor=Math.min(1,1600/Math.max(width,height));const w=Math.max(1,Math.round(width*factor)),h=Math.max(1,Math.round(height*factor));
  const bitmap=await createImageBitmap(new Blob([bytes],{type:mime}),{resizeWidth:w,resizeHeight:h,resizeQuality:'high'});
  let canvas=null;
  try{
   canvas=document.createElement('canvas');const ctx=canvas.getContext('2d');if(!ctx)throw Error('Could not prepare this image.');
   for(const scale of [1,.8,.6,.45]){
    if(!current())throw Error('The call or selection changed.');
    canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for(const quality of [.85,.70,.55,.4]){
     const output=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));if(!current())throw Error('The call or selection changed.');
     if(output&&output.size>0&&output.size<=MAX_IMAGE){const image=new Uint8Array(await output.arrayBuffer());checkBytes('image/jpeg',image);return image;}
    }
   }
   throw Error('Could not compress the image for Live Voice.');
  }finally{if(canvas)canvas.width=canvas.height=1;bitmap.close();}
 }
 async function read(f,current){
  let mime=checkFile(f);if(!current())throw Error('The call or selection changed.');
  let bytes=new Uint8Array(await f.arrayBuffer());if(!current()||bytes.length!==f.size)throw Error('The call or file changed.');
  checkBytes(mime,bytes,true);
  if(mime!=='text/plain'&&bytes.length>MAX_IMAGE){bytes=await compressImage(mime,bytes,current);mime='image/jpeg';}
  if(!current())throw Error('The call or selection changed.');
  let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return {mime,data:btoa(s)};
 }
 function validate(item){if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['mime','data'].includes(k))||!Object.values(TYPES).includes(item.mime)||typeof item.data!=='string'||!item.data.length||item.data.length>Math.ceil(limit(item.mime)/3)*4||item.data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(item.data))throw Error(MESSAGE);const b=Buffer.from(item.data,'base64');if(b.toString('base64')!==item.data)throw Error('Invalid file encoding.');checkBytes(item.mime,b);return {mime:item.mime,data:item.data};}
 return {ACCEPT,MESSAGE,checkFile,read,validate};
});
