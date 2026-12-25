'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {readRuntimeInventory,inventoryDigest,validateInventory}=require('../release-owner-preview-inventory');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(t){const parent=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'flow-owner-preview-inventory-'));t.after(()=>{a.equal(path.dirname(fs.realpathSync.native(root)),parent);a.match(path.basename(root),/^flow-owner-preview-inventory-[A-Za-z0-9]+$/);fs.rmSync(root,{recursive:true,force:true});});fs.mkdirSync(path.join(root,'resources'));fs.writeFileSync(path.join(root,'AiMagic Flow Test17.exe'),'synthetic exe');fs.writeFileSync(path.join(root,'resources','app.asar'),'synthetic ASAR bytes');return root;}
test('actual complete runtime inventory hashes every byte and rejects altered/extra files',t=>{
 const root=fixture(t);const rows=[['AiMagic Flow Test17.exe',13,hash('synthetic exe')],['resources/app.asar',20,hash('synthetic ASAR bytes')]];
 a.deepEqual(readRuntimeInventory(root),rows);a.equal(inventoryDigest(rows),crypto.createHash('sha256').update('aimagic/test17/local-owner/v1/inventory\0').update(JSON.stringify(rows)).digest('hex'));
 fs.writeFileSync(path.join(root,'resources','app.asar'),'tampered');a.notEqual(inventoryDigest(readRuntimeInventory(root)),inventoryDigest(rows));fs.writeFileSync(path.join(root,'unexpected.bin'),'extra');a.equal(readRuntimeInventory(root).length,3);
});
test('actual hardlink and directory junction are refused, no link followed',t=>{
 const root=fixture(t),link=path.join(root,'alias.exe');a.equal(readRuntimeInventory(root).length,2);fs.linkSync(path.join(root,'AiMagic Flow Test17.exe'),link);a.throws(()=>readRuntimeInventory(root));fs.unlinkSync(link);
 if(process.platform==='win32'){const junction=path.join(root,'junction');fs.symlinkSync(path.join(root,'resources'),junction,'junction');a.throws(()=>readRuntimeInventory(root));fs.unlinkSync(junction);}else{const symlink=path.join(root,'link');fs.symlinkSync(path.join(root,'resources'),symlink);a.throws(()=>readRuntimeInventory(root));fs.unlinkSync(symlink);}
});
test('inventory canonical path, sort, dense primitive schema and size are strict',()=>{
 const h='a'.repeat(64);for(const name of ['../evil','a/../b','/absolute','a\\b','a//b','a/CON.exe','a/aux','foo.','foo ',' foo','a:stream','café','./a','test/proof.js','flow-sync-core.js','.env.qa','x/private-key.pem'])a.throws(()=>validateInventory([[name,1,h]]),name);
 for(const rows of [[['b',1,h],['a',1,h]],[['A',1,h],['a',1,h]],[['a',-0,h]],[['a',NaN,h]],[['a',1,h,'extra']],[['a',1,'A'.repeat(64)]],new Array(1)])a.throws(()=>validateInventory(rows));
 const getter=[];let calls=0;Object.defineProperty(getter,0,{enumerable:true,get(){calls++;return ['a',1,h]}});getter.length=1;a.throws(()=>validateInventory(getter));a.equal(calls,0);
});
