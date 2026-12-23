import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  FRAME_SOURCE_GENOME_SCHEMA,
  verifyFrameSourceGenomeObservation,
} from '../src/nexus/source-genome-frame-observation-v20.mjs';

const pin = Object.freeze({
  provider: 'github',
  repositoryId: '1408364881',
  fullName: 'antonioportfelli-boop/FRAME.9',
  commitSha: '0c0b08211bcb992de39fb378e06d92e757ed6a83',
  treeSha: '15160e30902eef6252098656573179c301eaebd7',
  manifestSha256: 'a'.repeat(64),
});
const keys = generateKeyPairSync('ed25519');
const now = 1797988000000;
const canonical = value => value && typeof value === 'object' && !Array.isArray(value)
  ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(value).digest('hex');
function signedObservation(overrides={}) {
  const unsigned={
    schema:FRAME_SOURCE_GENOME_SCHEMA,component:'FRAME.9',observationType:'LOCAL_SOURCE_GENOME_MATCH',
    ...pin,observedAt:now,workspaceClean:true,runtimeAuthority:'NONE',
    dispatchAllowed:false,executionAllowed:false,settlementAllowed:false,productionAdmission:'DENY',
    ...overrides,
  };
  const withoutDigest=canonical(unsigned);
  const body={...unsigned,evidenceDigest:digest(withoutDigest)};
  return {
    body,
    signature:sign(null,Buffer.from(canonical(body)),keys.privateKey).toString('base64url'),
  };
}

test('KRATT NEXUS verifies a FRAME.9 signed observation against an independent source pin',()=>{
  const result=verifyFrameSourceGenomeObservation({
    observation:signedObservation(),expectedPin:pin,publicKey:keys.publicKey,now,
  });
  assert.equal(result.valid,true,result.errors.join('; '));
  assert.equal(result.authority.runtimeAuthority,'NONE');
  assert.equal(result.authority.productionAdmission,'DENY');
});

test('rejects changed source identity, tree and manifest against the registry pin',()=>{
  for(const field of ['repositoryId','fullName','commitSha','treeSha','manifestSha256']){
    const wrong={...pin,[field]:field==='repositoryId'?'1408364880':field==='fullName'?'evil/FRAME.9':field==='manifestSha256'?'b'.repeat(64):'b'.repeat(40)};
    assert.equal(verifyFrameSourceGenomeObservation({
      observation:signedObservation(),expectedPin:wrong,publicKey:keys.publicKey,now,
    }).valid,false);
  }
});

test('rejects tampered statement, digest mismatch and wrong Ed25519 key',()=>{
  const observation=signedObservation();
  const tampered={...observation,body:{...observation.body,commitSha:'f'.repeat(40)}};
  assert.equal(verifyFrameSourceGenomeObservation({observation:tampered,expectedPin:pin,publicKey:keys.publicKey,now}).valid,false);
  const badDigest={...observation,body:{...observation.body,evidenceDigest:'0'.repeat(64)}};
  assert.ok(verifyFrameSourceGenomeObservation({observation:badDigest,expectedPin:pin,publicKey:keys.publicKey,now}).errors.includes('FRAME_SOURCE_EVIDENCE_DIGEST_INVALID'));
  const other=generateKeyPairSync('ed25519');
  assert.ok(verifyFrameSourceGenomeObservation({observation,expectedPin:pin,publicKey:other.publicKey,now}).errors.includes('FRAME_SOURCE_SIGNATURE_INVALID'));
});

test('rejects stale observation and any claimed activation authority',()=>{
  const stale=signedObservation();
  assert.ok(verifyFrameSourceGenomeObservation({
    observation:stale,expectedPin:pin,publicKey:keys.publicKey,now:now+120_000,
  }).errors.includes('FRAME_SOURCE_OBSERVATION_STALE'));
  const elevated=signedObservation({executionAllowed:true,productionAdmission:'ALLOW'});
  const result=verifyFrameSourceGenomeObservation({observation:elevated,expectedPin:pin,publicKey:keys.publicKey,now});
  assert.equal(result.valid,false);
  assert.ok(result.errors.includes('FRAME_SOURCE_AUTHORITY_BOUNDARY_INVALID'));
});

test('rejects extra fields and non-Ed25519 public keys',()=>{
  const observation=signedObservation();
  observation.body.extra='not accepted';
  assert.ok(verifyFrameSourceGenomeObservation({observation,expectedPin:pin,publicKey:keys.publicKey,now}).errors.includes('FRAME_SOURCE_OBSERVATION_SHAPE_INVALID'));
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
  assert.ok(verifyFrameSourceGenomeObservation({observation:signedObservation(),expectedPin:pin,publicKey:rsa.publicKey,now}).errors.includes('FRAME_SOURCE_VERIFICATION_KEY_INVALID'));
});
