'use strict';

/**
 * Local fail-closed Ed25519 detached signing and verification helper for the
 * Test17 proof lifecycle: build-intent -> promotion -> installed.
 *
 * IMPORTANT: Detached local Ed25519 signatures produced by this helper are
 * strictly separate from Windows Authenticode code signing. Every proof
 * carries `authenticodeSigned: false`.
 */

const crypto = require('node:crypto');

const VALID_PHASES = Object.freeze(['build-intent', 'promotion', 'installed']);
const DOMAIN_PREFIX = 'aimagic/test17/local-owner/v1/';
const HEX64 = /^[a-f0-9]{64}$/;
const B64URL_SIG = /^[A-Za-z0-9_-]{86}$/;

function canonicalizeValue(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new Error('Non-finite or negative-zero number not allowed in canonical JSON');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  throw new Error(`Unsupported value type in canonical JSON: ${typeof value}`);
}

function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

function assertPhase(phase) {
  if (typeof phase !== 'string' || !VALID_PHASES.includes(phase)) {
    throw new Error(`Invalid Test17 proof phase: ${String(phase)}`);
  }
}

function assertEpoch(epoch) {
  if (!Number.isSafeInteger(epoch) || epoch <= 0) {
    throw new Error(`Invalid Test17 epoch (must be positive safe integer): ${String(epoch)}`);
  }
}

function assertEd25519Key(key, expectedType) {
  let keyObj = key;
  if (!(keyObj instanceof crypto.KeyObject)) {
    if (typeof key === 'string' || Buffer.isBuffer(key)) {
      keyObj = expectedType === 'private'
        ? crypto.createPrivateKey(key)
        : crypto.createPublicKey(key);
    } else {
      throw new Error(`Missing or invalid ${expectedType} Ed25519 key`);
    }
  }
  if (keyObj.type !== expectedType || keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected Ed25519 ${expectedType} key, got ${keyObj.asymmetricKeyType}/${keyObj.type}`);
  }
  return keyObj;
}

function spkiFingerprint(publicKey) {
  const keyObj = assertEd25519Key(publicKey, 'public');
  const der = keyObj.export({ format: 'der', type: 'spki' });
  return crypto.createHash('sha256').update(der).digest('hex');
}

function digestPayload(payload) {
  const canonical = canonicalJson(payload);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function domainMessageBytes(phase, epoch, payloadDigest) {
  return Buffer.from(`${DOMAIN_PREFIX}${phase}\0${epoch}\0${payloadDigest}`, 'utf8');
}

/**
 * Sign a canonical Test17 lifecycle proof using an Ed25519 private key.
 * Returns a frozen detached proof envelope with `authenticodeSigned: false`.
 */
function signProof({ phase, epoch, payload, privateKey, expectedPayloadDigest }) {
  assertPhase(phase);
  assertEpoch(epoch);
  if (payload === null || typeof payload !== 'object') {
    throw new Error('Proof payload must be a non-null object');
  }
  const keyObj = assertEd25519Key(privateKey, 'private');
  const payloadDigest = digestPayload(payload);
  if (expectedPayloadDigest !== undefined) {
    if (typeof expectedPayloadDigest !== 'string' || !HEX64.test(expectedPayloadDigest)) {
      throw new Error('Invalid expectedPayloadDigest format');
    }
    if (payloadDigest !== expectedPayloadDigest) {
      throw new Error('Payload digest mismatch');
    }
  }

  const publicKey = crypto.createPublicKey(keyObj);
  const anchorFingerprint = spkiFingerprint(publicKey);
  const message = domainMessageBytes(phase, epoch, payloadDigest);
  const signature = crypto.sign(null, message, keyObj).toString('base64url');

  return Object.freeze({
    version: 1,
    phase,
    epoch,
    payloadDigest,
    anchorFingerprint,
    authenticodeSigned: false,
    signature
  });
}

/**
 * Verify a detached Test17 lifecycle proof against the exact payload,
 * expected phase, expected epoch, and trusted Ed25519 public key.
 * Throws on any mismatch or malformed input (fail-closed).
 */
function verifyProof({ proof, phase, epoch, payload, publicKey, expectedAnchorFingerprint }) {
  if (!proof || typeof proof !== 'object') {
    throw new Error('Missing proof envelope');
  }
  assertPhase(phase);
  assertEpoch(epoch);
  if (payload === null || typeof payload !== 'object') {
    throw new Error('Proof payload must be a non-null object');
  }
  if (proof.version !== 1) {
    throw new Error('Unsupported proof version');
  }
  if (proof.authenticodeSigned !== false) {
    throw new Error('Detached local Ed25519 proof must declare authenticodeSigned: false');
  }
  if (proof.phase !== phase) {
    throw new Error(`Proof phase mismatch: expected ${phase}, got ${String(proof.phase)}`);
  }
  if (proof.epoch !== epoch) {
    throw new Error(`Proof epoch mismatch: expected ${epoch}, got ${String(proof.epoch)}`);
  }
  if (typeof proof.signature !== 'string' || !B64URL_SIG.test(proof.signature)) {
    throw new Error('Missing or malformed Ed25519 signature');
  }
  if (typeof proof.payloadDigest !== 'string' || !HEX64.test(proof.payloadDigest)) {
    throw new Error('Missing or malformed payloadDigest');
  }

  const keyObj = assertEd25519Key(publicKey, 'public');
  const actualFingerprint = spkiFingerprint(keyObj);
  if (expectedAnchorFingerprint !== undefined && actualFingerprint !== expectedAnchorFingerprint) {
    throw new Error('Public key anchor fingerprint mismatch');
  }
  if (proof.anchorFingerprint !== actualFingerprint) {
    throw new Error('Proof anchorFingerprint does not match trusted public key');
  }

  const actualDigest = digestPayload(payload);
  if (proof.payloadDigest !== actualDigest) {
    throw new Error('Payload digest mismatch');
  }

  const sigBuf = Buffer.from(proof.signature, 'base64url');
  if (sigBuf.length !== 64 || sigBuf.toString('base64url') !== proof.signature) {
    throw new Error('Invalid Ed25519 signature encoding');
  }
  const message = domainMessageBytes(phase, epoch, actualDigest);
  if (!crypto.verify(null, message, keyObj, sigBuf)) {
    throw new Error('Ed25519 signature verification failed');
  }

  return Object.freeze({
    verified: true,
    phase,
    epoch,
    payloadDigest: actualDigest,
    anchorFingerprint: actualFingerprint,
    authenticodeSigned: false
  });
}

module.exports = {
  VALID_PHASES,
  canonicalJson,
  digestPayload,
  spkiFingerprint,
  signProof,
  verifyProof
};
