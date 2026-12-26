'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_PHASES,
  digestPayload,
  spkiFingerprint,
  signProof,
  verifyProof
} = require('../scripts/test17-local-sign-verify.cjs');

function withEphemeralKeys(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test17-ephemeral-keys-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const primary = crypto.generateKeyPairSync('ed25519');
  const wrong = crypto.generateKeyPairSync('ed25519');

  const privPath = path.join(dir, 'test-private.pem');
  const pubPath = path.join(dir, 'test-public.pem');
  fs.writeFileSync(privPath, primary.privateKey.export({ type: 'pkcs8', format: 'pem' }), 'utf8');
  fs.writeFileSync(pubPath, primary.publicKey.export({ type: 'spki', format: 'pem' }), 'utf8');

  return {
    privateKey: fs.readFileSync(privPath, 'utf8'),
    publicKey: fs.readFileSync(pubPath, 'utf8'),
    wrongPublicKey: wrong.publicKey,
    fingerprint: spkiFingerprint(primary.publicKey)
  };
}

test('positive lifecycle: build-intent -> promotion -> installed sign and verify', (t) => {
  const keys = withEphemeralKeys(t);
  const epoch = 1;

  const intentPayload = {
    appId: 'com.aimagicflow.desktop.test17',
    nsisGuid: 'd8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17',
    installer: 'AiMagic-Flow-Setup-1.0.30-x64-Test17.exe',
    commit: 'f3830ae'
  };
  const intentProof = signProof({
    phase: 'build-intent',
    epoch,
    payload: intentPayload,
    privateKey: keys.privateKey,
    expectedPayloadDigest: digestPayload(intentPayload)
  });
  assert.equal(intentProof.authenticodeSigned, false);

  const intentResult = verifyProof({
    proof: intentProof,
    phase: 'build-intent',
    epoch,
    payload: intentPayload,
    publicKey: keys.publicKey,
    expectedAnchorFingerprint: keys.fingerprint
  });
  assert.equal(intentResult.verified, true);
  assert.equal(intentResult.authenticodeSigned, false);

  const promotionPayload = {
    intentDigest: intentProof.payloadDigest,
    installerSha256: 'a'.repeat(64)
  };
  const promotionProof = signProof({
    phase: 'promotion',
    epoch,
    payload: promotionPayload,
    privateKey: keys.privateKey
  });
  const promotionResult = verifyProof({
    proof: promotionProof,
    phase: 'promotion',
    epoch,
    payload: promotionPayload,
    publicKey: keys.publicKey,
    expectedAnchorFingerprint: keys.fingerprint
  });
  assert.equal(promotionResult.verified, true);
  assert.equal(promotionResult.authenticodeSigned, false);

  const installedPayload = {
    promotionDigest: promotionProof.payloadDigest,
    installPath: 'C:\\Program Files\\AiMagic Flow Test17'
  };
  const installedProof = signProof({
    phase: 'installed',
    epoch,
    payload: installedPayload,
    privateKey: keys.privateKey
  });
  const installedResult = verifyProof({
    proof: installedProof,
    phase: 'installed',
    epoch,
    payload: installedPayload,
    publicKey: keys.publicKey,
    expectedAnchorFingerprint: keys.fingerprint
  });
  assert.equal(installedResult.verified, true);
  assert.equal(installedResult.authenticodeSigned, false);
  assert.deepEqual(VALID_PHASES, ['build-intent', 'promotion', 'installed']);
});

test('negative lifecycle: tampered payload, wrong key, wrong phase, missing signature, wrong epoch', (t) => {
  const keys = withEphemeralKeys(t);
  const payload = { appId: 'com.aimagicflow.desktop.test17', version: '1.0.30' };
  const proof = signProof({
    phase: 'build-intent',
    epoch: 2,
    payload,
    privateKey: keys.privateKey
  });

  // Tampered payload
  assert.throws(() => verifyProof({
    proof,
    phase: 'build-intent',
    epoch: 2,
    payload: { ...payload, version: '1.0.31' },
    publicKey: keys.publicKey
  }), /digest mismatch/i);

  // Wrong public key
  assert.throws(() => verifyProof({
    proof,
    phase: 'build-intent',
    epoch: 2,
    payload,
    publicKey: keys.wrongPublicKey
  }), /anchorFingerprint/i);

  // Wrong phase
  assert.throws(() => verifyProof({
    proof,
    phase: 'promotion',
    epoch: 2,
    payload,
    publicKey: keys.publicKey
  }), /phase mismatch/i);

  // Missing signature
  assert.throws(() => verifyProof({
    proof: { ...proof, signature: '' },
    phase: 'build-intent',
    epoch: 2,
    payload,
    publicKey: keys.publicKey
  }), /signature/i);

  // Wrong epoch
  assert.throws(() => verifyProof({
    proof,
    phase: 'build-intent',
    epoch: 3,
    payload,
    publicKey: keys.publicKey
  }), /epoch mismatch/i);
});
