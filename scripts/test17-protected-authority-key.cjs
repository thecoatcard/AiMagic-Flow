'use strict';
// To be copied byte-for-byte into the new admin-only directory and invoked
// only by the independently reviewed elevated bootstrap. No signing command.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const root='C:\\ProgramData\\AiMagicFlow-Test17-Trust',priv=path.join(root,'private'),keyPath=path.join(priv,'local-signing-key.pkcs8'),anchorPath=path.join(root,'anchor.json');
function assertFile(file,expectedSize){
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size!==expectedSize||fs.realpathSync.native(file)!==file)throw Error('Protected initializer file mismatch');
}
function writeEmpty(file,bytes){
 assertFile(file,0);const fd=fs.openSync(file,'r+');try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size!==0)throw Error('Protected initializer file changed');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}assertFile(file,bytes.length);
}
function main(){
 if(process.platform!=='win32'||process.execPath!=='C:\\Program Files\\nodejs\\node.exe'||__filename!==path.join(priv,'key-init.cjs')||process.cwd()!==root||process.argv.length!==3||!/^S-1-(?:[0-9]+-)+[0-9]+$/.test(process.argv[2])||process.env.NODE_OPTIONS||process.env.NODE_PATH)throw Error('Initializer scope mismatch');
 for(const dir of [root,priv])if(fs.realpathSync.native(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw Error('Initializer directory mismatch');
 assertFile(keyPath,0);assertFile(anchorPath,0);
 const pair=crypto.generateKeyPairSync('ed25519'),der=pair.publicKey.export({format:'der',type:'spki'}),fingerprint=crypto.createHash('sha256').update(der).digest('hex'),key=pair.privateKey.export({format:'der',type:'pkcs8'});
 try{writeEmpty(keyPath,key);}finally{key.fill(0);}
 const anchor={v:1,purpose:'owner-local-unsigned',ownerSid:process.argv[2],appId:'com.aimagicflow.desktop.test17',guid:'d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17',publicKeySpki:der.toString('base64url'),fingerprint};
 writeEmpty(anchorPath,Buffer.from(JSON.stringify(anchor),'utf8'));process.stdout.write(fingerprint+'\n');
}
try{main();}catch{process.stderr.write('Protected key initializer failed.\n');process.exitCode=1;}
