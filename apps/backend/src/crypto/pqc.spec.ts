import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  ED25519_SIGNATURE_BYTES,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  ML_KEM_768_SECRET_KEY_BYTES,
  generateHybridKemKeyPair,
  generateHybridSigningKeyPair,
  hybridDecrypt,
  hybridEncapsulate,
  hybridSign,
  hybridVerify,
} from './pqc';
import {
  hashPassword,
  hashRefreshToken,
  verifyPassword,
  verifyRefreshTokenHash,
} from './password-hash';

function sha256Hex(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

describe('Post-Quantum Hybrid Cryptography (pqc.ts)', () => {
  describe('NIST ACVP Known-Answer Test Vectors (FIPS 203 & FIPS 204)', () => {
    it('matches NIST ACVP ML-KEM-keyGen-FIPS203 (ML-KEM-768, tcId 26)', () => {
      const d = Buffer.from(
        '662F991D44C84D2580DD89393968EC2DDD33B905195C3596EC5293CD714F78CB',
        'hex',
      );
      const z = Buffer.from(
        'C843F5583D31B7593C28859DA3A127764D124352B6A7CC5B87D74FFC22894E05',
        'hex',
      );
      const seed = Uint8Array.from(Buffer.concat([d, z]));
      const { publicKey, secretKey } = ml_kem768.keygen(seed);

      expect(publicKey.length).toBe(ML_KEM_768_PUBLIC_KEY_BYTES);
      expect(secretKey.length).toBe(ML_KEM_768_SECRET_KEY_BYTES);
      expect(sha256Hex(publicKey)).toBe(
        '1d36fae0368a910719b0a7f18524d0c4d4bad9f531a6b83d1b61ad2c37e1b165',
      );
      expect(sha256Hex(secretKey)).toBe(
        'c9080ab64d442e821563837d4212f611ee0f7cdeca271e7f9623a4c7dd2c5a6a',
      );

      // Deterministic encapsulation with NIST ACVP message m (tcId 26) against derived ek
      const m = Uint8Array.from(
        Buffer.from(
          'E6FDBF2BFA64BEEAC0FC8B546BDF79004A222E0AA372258F1F403246603258DE',
          'hex',
        ),
      );
      const enc = ml_kem768.encapsulate(publicKey, m);
      expect(enc.cipherText.length).toBe(ML_KEM_768_CIPHERTEXT_BYTES);
      const decShared = ml_kem768.decapsulate(enc.cipherText, secretKey);
      expect(Buffer.from(decShared)).toEqual(Buffer.from(enc.sharedSecret));
    });

    it('matches NIST ACVP ML-DSA-keyGen-FIPS204 (ML-DSA-65, tcId 26)', () => {
      const seed = Uint8Array.from(
        Buffer.from(
          '89FA68C4FB91EF4B99881FEEC9C101B9B58387D20AC49067FCD0948EE63ABDF7',
          'hex',
        ),
      );
      const { publicKey, secretKey } = ml_dsa65.keygen(seed);

      expect(publicKey.length).toBe(ML_DSA_65_PUBLIC_KEY_BYTES);
      expect(secretKey.length).toBe(ML_DSA_65_SECRET_KEY_BYTES);
      expect(sha256Hex(publicKey)).toBe(
        '2e1ce7bf4fa9e8fe95222ee73e72656b3fda0c15b5f0fc0f5906f4a20254c9e7',
      );
      expect(sha256Hex(secretKey)).toBe(
        '62d32c82bfb6a82dd8f657c3436b52cdc3101fc93df813d15c3ae6fd35508ad8',
      );
    });
  });

  describe('Hybrid KEM + AES-256-GCM Envelope (X25519 + ML-KEM-768)', () => {
    it('encrypts and decrypts with matching kid and table:rowId AAD', () => {
      const kp = generateHybridKemKeyPair('wt-kem-v1');
      const aad = 'clients:8f2e4a10-1234-5678-9abc-def012345678';
      const plaintext = Buffer.from('+919876543210|alice@example.com', 'utf8');

      const envelope = hybridEncapsulate(kp.publicKeys, plaintext, aad);
      expect(envelope.version).toBe(1);
      expect(envelope.kid).toBe('wt-kem-v1');
      expect(Buffer.from(envelope.mlKemCiphertext, 'base64').length).toBe(
        ML_KEM_768_CIPHERTEXT_BYTES,
      );

      const decrypted = hybridDecrypt(envelope, kp.privateKeys, aad);
      expect(decrypted).toEqual(plaintext);
    });

    it('rejects tampered ciphertext, tampered tag, and tampered ML-KEM ciphertext', () => {
      const kp = generateHybridKemKeyPair('wt-kem-v1');
      const aad = 'users:user-1';
      const envelope = hybridEncapsulate(kp.publicKeys, 'JBSWY3DPEHPK3PXP', aad);

      // Tamper ciphertext byte
      const ctBuf = Buffer.from(envelope.ciphertext, 'base64');
      ctBuf[0] ^= 0xff;
      expect(() =>
        hybridDecrypt(
          { ...envelope, ciphertext: ctBuf.toString('base64') },
          kp.privateKeys,
          aad,
        ),
      ).toThrow();

      // Tamper auth tag
      const tagBuf = Buffer.from(envelope.tag, 'base64');
      tagBuf[0] ^= 0x01;
      expect(() =>
        hybridDecrypt(
          { ...envelope, tag: tagBuf.toString('base64') },
          kp.privateKeys,
          aad,
        ),
      ).toThrow();

      // Tamper ML-KEM ciphertext (implicit rejection yields wrong shared secret -> GCM tag fails)
      const kemCtBuf = Buffer.from(envelope.mlKemCiphertext, 'base64');
      kemCtBuf[10] ^= 0x80;
      expect(() =>
        hybridDecrypt(
          { ...envelope, mlKemCiphertext: kemCtBuf.toString('base64') },
          kp.privateKeys,
          aad,
        ),
      ).toThrow();
    });

    it('rejects wrong key (different kid or wrong secret key with same kid)', () => {
      const kp1 = generateHybridKemKeyPair('wt-kem-v1');
      const kp2DifferentKid = generateHybridKemKeyPair('wt-kem-v2');
      const kp3SameKidWrongSecret = generateHybridKemKeyPair('wt-kem-v1');
      const aad = 'users:user-1';
      const envelope = hybridEncapsulate(kp1.publicKeys, 'secret-payload', aad);

      expect(() =>
        hybridDecrypt(envelope, kp2DifferentKid.privateKeys, aad),
      ).toThrow(/does not match/);
      expect(() =>
        hybridDecrypt(envelope, kp3SameKidWrongSecret.privateKeys, aad),
      ).toThrow();
    });

    it('rejects wrong AAD (row-swap attack) and unsupported envelope versions', () => {
      const kp = generateHybridKemKeyPair('wt-kem-v1');
      const envelope = hybridEncapsulate(kp.publicKeys, 'sensitive-dob', 'clients:row-1');

      expect(() =>
        hybridDecrypt(envelope, kp.privateKeys, 'clients:row-2'),
      ).toThrow();

      expect(() =>
        hybridDecrypt({ ...envelope, version: 2 }, kp.privateKeys, 'clients:row-1'),
      ).toThrow(/Unsupported envelope version/);

      expect(() =>
        hybridDecrypt({ ...envelope, version: 0 }, kp.privateKeys, 'clients:row-1'),
      ).toThrow(/Unsupported envelope version/);
    });
  });

  describe('Hybrid Signatures (Ed25519 + ML-DSA-65)', () => {
    it('signs and verifies payload with combined Ed25519 + ML-DSA-65 signature', () => {
      const kp = generateHybridSigningKeyPair('wt-sig-v1');
      const payload = JSON.stringify({ sub: 'u1', role: 'Super_Admin', jti: 'j1' });

      const sig = hybridSign(payload, kp.privateKeys);
      expect(sig.version).toBe(1);
      expect(sig.kid).toBe('wt-sig-v1');
      expect(Buffer.from(sig.signature, 'base64').length).toBe(
        ED25519_SIGNATURE_BYTES + ML_DSA_65_SIGNATURE_BYTES,
      );

      expect(hybridVerify(payload, sig, kp.publicKeys)).toBe(true);
      expect(hybridVerify(payload + ' ', sig, kp.publicKeys)).toBe(false);
    });

    it('fails closed if EITHER Ed25519 or ML-DSA-65 half-signature is tampered', () => {
      const kp = generateHybridSigningKeyPair('wt-sig-v1');
      const payload = 'token-header.token-payload';
      const sig = hybridSign(payload, kp.privateKeys);
      const raw = Buffer.from(sig.signature, 'base64');

      // Flip a bit in Ed25519 portion (first 64 bytes)
      const badEd = Buffer.from(raw);
      badEd[5] ^= 0x01;
      expect(
        hybridVerify(payload, { ...sig, signature: badEd.toString('base64') }, kp.publicKeys),
      ).toBe(false);

      // Flip a bit in ML-DSA-65 portion (bytes 64..end)
      const badMlDsa = Buffer.from(raw);
      badMlDsa[ED25519_SIGNATURE_BYTES + 12] ^= 0x01;
      expect(
        hybridVerify(
          payload,
          { ...sig, signature: badMlDsa.toString('base64') },
          kp.publicKeys,
        ),
      ).toBe(false);
    });

    it('rejects wrong key, wrong kid, and cross-version signature envelopes', () => {
      const kp1 = generateHybridSigningKeyPair('wt-sig-v1');
      const kp2 = generateHybridSigningKeyPair('wt-sig-v1');
      const kpWrongKid = generateHybridSigningKeyPair('wt-sig-v2');
      const payload = 'claims';
      const sig = hybridSign(payload, kp1.privateKeys);

      expect(hybridVerify(payload, sig, kp2.publicKeys)).toBe(false);
      expect(hybridVerify(payload, sig, kpWrongKid.publicKeys)).toBe(false);
      expect(hybridVerify(payload, { ...sig, version: 2 }, kp1.publicKeys)).toBe(false);
    });
  });

  describe('Password Hashing (Argon2id) & Refresh Token Hashing (SHA-256)', () => {
    it('hashes and verifies passwords with Argon2id (m=64MiB, t=3, p=4)', async () => {
      const hash = await hashPassword('CorrectHorseBatteryStaple!2026');
      expect(hash.startsWith('$argon2id$')).toBe(true);

      const ok = await verifyPassword('CorrectHorseBatteryStaple!2026', hash);
      expect(ok).toEqual({ valid: true, needsRehash: false });

      const bad = await verifyPassword('WrongPassword', hash);
      expect(bad).toEqual({ valid: false, needsRehash: false });
    });

    it('verifies legacy bcrypt hashes and signals needsRehash=true on login', async () => {
      const legacyHash = await bcrypt.hash('LegacyPass@2026', 10);
      const res = await verifyPassword('LegacyPass@2026', legacyHash);
      expect(res).toEqual({ valid: true, needsRehash: true });

      const wrong = await verifyPassword('NotLegacy', legacyHash);
      expect(wrong).toEqual({ valid: false, needsRehash: false });
    });

    it('hashes full >72-byte refresh tokens with SHA-256 and verifies in constant time', async () => {
      const prefix = 'a'.repeat(80);
      const tokenA = `${prefix}.suffixA`;
      const tokenB = `${prefix}.suffixB`;

      const hashA = hashRefreshToken(tokenA);
      expect(hashA).toHaveLength(64);
      expect(await verifyRefreshTokenHash(tokenA, hashA)).toBe(true);
      expect(await verifyRefreshTokenHash(tokenB, hashA)).toBe(false);
    });
  });
});
