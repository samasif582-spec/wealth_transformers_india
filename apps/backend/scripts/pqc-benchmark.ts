/**
 * Phase 5 — PQC Performance & Payload Size Benchmark
 * Run: npx ts-node --project tsconfig.json -r tsconfig-paths/register scripts/pqc-benchmark.ts
 */
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import {
  generateHybridKemKeyPair,
  generateHybridSigningKeyPair,
  hybridDecrypt,
  hybridEncapsulate,
  hybridSign,
  hybridVerify,
} from '../src/crypto/pqc';

function avgMs(fn: () => void, iterations = 100): number {
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn();
  const elapsedNs = Number(process.hrtime.bigint() - start);
  return Number((elapsedNs / 1e6 / iterations).toFixed(3));
}

function main(): void {
  const kem = generateHybridKemKeyPair('bench-kem-v1');
  const sig = generateHybridSigningKeyPair('bench-sig-v1');
  const { privateKey: rsaPriv, publicKey: rsaPub } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });

  const samplePii = '+919876543210';
  const aad = 'clients:bench-row-1';
  let lastEnv = hybridEncapsulate(kem.publicKeys, samplePii, aad);
  const encMs = avgMs(() => {
    lastEnv = hybridEncapsulate(kem.publicKeys, samplePii, aad);
  }, 100);
  const decMs = avgMs(() => {
    hybridDecrypt(lastEnv, kem.privateKeys, aad);
  }, 100);
  const byteaSize = Buffer.from(JSON.stringify(lastEnv), 'utf8').length;

  const claims = { sub: 'user-1', role: 'Super_Admin', jti: 'jti-1' };
  const rs256Token = jwt.sign(claims, rsaPriv, { algorithm: 'RS256', expiresIn: 900, keyid: 'wt-rs256-v2' });
  const rsSignMs = avgMs(() => {
    jwt.sign(claims, rsaPriv, { algorithm: 'RS256', expiresIn: 900, keyid: 'wt-rs256-v2' });
  }, 100);
  const rsVerifyMs = avgMs(() => {
    jwt.verify(rs256Token, rsaPub, { algorithms: ['RS256'] });
  }, 100);

  const headerB64 = Buffer.from(JSON.stringify({ alg: 'Ed25519+ML-DSA-65', typ: 'JWT', ver: 1, kid: 'bench-sig-v1' })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify({ ...claims, iat: 1796500000, exp: 1796500900 })).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  let hybridSigObj = hybridSign(signingInput, sig.privateKeys);
  const hySignMs = avgMs(() => {
    hybridSigObj = hybridSign(signingInput, sig.privateKeys);
  }, 50);
  const hyVerifyMs = avgMs(() => {
    hybridVerify(signingInput, hybridSigObj, sig.publicKeys);
  }, 50);
  const hybridTokenLen = `${signingInput}.${Buffer.from(hybridSigObj.signature, 'base64').toString('base64url')}`.length;

  console.log(
    JSON.stringify(
      {
        hybridKemEncryptMs: encMs,
        hybridKemDecryptMs: decMs,
        byteaEnvelopeBytes: byteaSize,
        rs256SignMs: rsSignMs,
        rs256VerifyMs: rsVerifyMs,
        rs256TokenBytes: rs256Token.length,
        hybridJwtSignMs: hySignMs,
        hybridJwtVerifyMs: hyVerifyMs,
        hybridJwtTokenBytes: hybridTokenLen,
      },
      null,
      2,
    ),
  );
}

main();
