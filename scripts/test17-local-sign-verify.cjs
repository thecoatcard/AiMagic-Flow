'use strict';
// Fixture/read-only detached Ed25519 proof construction for the existing
// release-owner-preview wire. This helper has no filesystem, registry,
// protected-key discovery, packaging, launch or authority mutation capability.
// A valid signature alone is never Windows Authenticode or release permission.
const crypto=require('node:crypto');
const {canonical,domainBytes,digest}=require('../release-owner-preview-wire');
const {validatePhasePayload}=require('../release-owner-preview');
const VALID_PHASES=Object.freeze(['build-intent','promotion','installed']);
const HEX=/^[a-f0-9]{64}$/;
const SIG=/^[A-Za-z0-9_-]{86}$/;
function check(ok,message){if(!ok)throw Error(message);}
function keyObject(key,type){
 check(key instanceof crypto.KeyObject&&key.type===type&&key.asymmetricKeyType==='ed25519','Expected explicit Ed25519 '+type+' KeyObject');
 return key;
}
function spkiFingerprint(publicKey){
 return crypto.createHash('sha256').update(keyObject(publicKey,'public').export({format:'der',type:'spki'})).digest('hex');
}
function validatedPayload(phase,epoch,payload,clock,expectedPayloadDigest){
 check(VALID_PHASES.includes(phase),'Invalid proof phase');
 check(Number.isSafeInteger(epoch)&&epoch>0,'Invalid proof epoch');
 check(Number.isSafeInteger(clock)&&clock>=0,'Invalid proof clock');
 const snapshot=canonical(payload);
 check(validatePhasePayload(phase,snapshot,clock,epoch),'Invalid proof payload shape, phase, time or epoch');
 const payloadDigest=digest(phase,snapshot);
 check(typeof expectedPayloadDigest==='string'&&HEX.test(expectedPayloadDigest)&&payloadDigest===expectedPayloadDigest,'Expected exact approved payload digest mismatch');
 return snapshot;
}
function signProof({phase,epoch,payload,clock,privateKey,expectedPayloadDigest,expectedAnchorFingerprint}={}){
 const snapshot=validatedPayload(phase,epoch,payload,clock,expectedPayloadDigest);
 const privateObject=keyObject(privateKey,'private');
 const fingerprint=spkiFingerprint(crypto.createPublicKey(privateObject));
 check(typeof expectedAnchorFingerprint==='string'&&HEX.test(expectedAnchorFingerprint)&&fingerprint===expectedAnchorFingerprint,'Expected exact anchor fingerprint mismatch');
 const sig=crypto.sign(null,domainBytes(phase,snapshot),privateObject).toString('base64url');
 // Exact production-shaped signed tuple. No alternate envelope/protocol.
 Object.freeze(snapshot);return Object.freeze([snapshot,sig]);
}
function verifyProof({proof,phase,epoch,payload,clock,publicKey,expectedPayloadDigest,expectedAnchorFingerprint}={}){
 const snapshot=validatedPayload(phase,epoch,payload,clock,expectedPayloadDigest),wire=canonical(proof);
 const key=keyObject(publicKey,'public'),fingerprint=spkiFingerprint(key);
 check(typeof expectedAnchorFingerprint==='string'&&HEX.test(expectedAnchorFingerprint)&&fingerprint===expectedAnchorFingerprint,'Expected exact anchor fingerprint mismatch');
 check(Array.isArray(wire)&&wire.length===2&&JSON.stringify(wire[0])===JSON.stringify(snapshot),'Proof payload mismatch');
 const sig=wire[1];check(typeof sig==='string'&&SIG.test(sig),'Malformed proof signature');
 const decoded=Buffer.from(sig,'base64url');
 check(decoded.length===64&&decoded.toString('base64url')===sig&&crypto.verify(null,domainBytes(phase,snapshot),key,decoded),'Invalid proof signature');
 return Object.freeze({evidenceOnly:true,activation:false,authenticodeSigned:false,phase,epoch,payloadDigest:expectedPayloadDigest,anchorFingerprint:fingerprint});
}
module.exports={VALID_PHASES,spkiFingerprint,signProof,verifyProof};