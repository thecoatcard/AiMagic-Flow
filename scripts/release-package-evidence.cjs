'use strict';
const crypto=require('node:crypto');
const hash=(algorithm,bytes)=>crypto.createHash(algorithm).update(bytes).digest('hex');
const deny=/^(?:test|tests|scripts|docs|\.git|\.github|\.agents|\.claude|\.vscode|flow-engine-src|dist)$/i;
const secret=/(?:^\.env(?:\.|$)|\.(?:pfx|p12|pem|key|map)$|(?:^|[-_.])(?:credential|secrets?)(?:[-_.]|$))/i;
const sync=/^(?:flow-note-sync|flow-sync-(?:core|chain|journal|transport))\.js$/i;
function packagePath(value){if(typeof value!=='string'||value.length>1024||!(/^(?:asar|extraResources)\//.test(value)))throw Error('Invalid inventory namespace');const parts=value.split('/');if(parts.some(s=>!s||s==='.'||s==='..'||s.length>255||/[\x00-\x1f<>:"\\|?*]/.test(s)||/[ .]$/.test(s)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s)))throw Error('Invalid inventory path');if(parts.slice(1).some((p,i)=>secret.test(p)||sync.test(p)||(i===0&&deny.test(p))))throw Error('Excluded inventory entry');return value;}
function inventoryFromBytes(entries){if(!Array.isArray(entries)||entries.length>200000)throw Error('Invalid inventory');const seen=new Set();const rows=[];for(const entry of entries){if(!Array.isArray(entry)||entry.length!==2||!Buffer.isBuffer(entry[1]))throw Error('Missing actual inventory bytes');const name=packagePath(entry[0]),key=name.toLowerCase();if(seen.has(key))throw Error('Duplicate inventory location');seen.add(key);rows.push([name,entry[1].length,hash('sha256',entry[1])]);}rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);return {rows,sha256:hash('sha256',Buffer.from(JSON.stringify(rows),'utf8'))};}
function matchArtifactBytes(tuple,bytes){return Array.isArray(tuple)&&tuple.length===5&&Buffer.isBuffer(bytes)&&tuple[2]===bytes.length&&tuple[3]===hash('sha256',bytes)&&tuple[4]===hash('sha512',bytes);}
module.exports={packagePath,inventoryFromBytes,matchArtifactBytes};
