import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { generateHybridKemKeyPair, generateHybridSigningKeyPair } from './pqc';
import { PqcColumnService } from './pqc-column.service';
import { HybridJwtService } from '../auth/hybrid-jwt.service';

function makeConfig(map: Record<string, string>): ConfigService {
  return {
    get: <T = string>(key: string, fallback?: T): T =>
      (key in map ? map[key] : fallback) as T,
  } as ConfigService;
}

describe('Phase 3 — Column Encryption, Blind Indexes & Hybrid JWTs', () => {
  it('encrypts/decrypts columns with AAD binding and supports kid rotation', () => {
    const kemV1 = generateHybridKemKeyPair('wt-kem-v1');
    const kemV2 = generateHybridKemKeyPair('wt-kem-v2');
    const blindKey = crypto.randomBytes(32).toString('hex');

    const svcV1 = new PqcColumnService(
      makeConfig({
        PQC_COLUMN_ENCRYPTION_ENABLED: 'true',
        PQC_KEM_KEY_ID: 'wt-kem-v1',
        PQC_KEM_X25519_PUBLIC_KEY: Buffer.from(kemV1.publicKeys.x25519PublicKey).toString('base64'),
        PQC_KEM_MLKEM_PUBLIC_KEY: Buffer.from(kemV1.publicKeys.mlKemPublicKey).toString('base64'),
        PQC_KEM_X25519_PRIVATE_KEY: Buffer.from(kemV1.privateKeys.x25519PrivateKey).toString('base64'),
        PQC_KEM_MLKEM_SECRET_KEY: Buffer.from(kemV1.privateKeys.mlKemSecretKey).toString('base64'),
        PQC_BLIND_INDEX_KEY: blindKey,
      }),
    );

    const enc = svcV1.encryptColumn('+919876543210', 'clients', 'client-1')!;
    expect(enc.kid).toBe('wt-kem-v1');
    expect(svcV1.decryptColumn(enc.ciphertext, 'clients', 'client-1')).toBe('+919876543210');

    // Wrong rowId AAD must fail closed
    expect(() => svcV1.decryptColumn(enc.ciphertext, 'clients', 'client-2')).toThrow();

    // Deterministic blind index is case/whitespace normalized
    expect(svcV1.computeBlindIndex('  Alice@Example.com ')).toBe(
      svcV1.computeBlindIndex('alice@example.com'),
    );

    // E.164 phone blind index normalizes local 10-digit and +91 prefixed numbers identically
    expect(svcV1.computePhoneBlindIndex('9876543210')).toBe(
      svcV1.computePhoneBlindIndex('+919876543210'),
    );
    expect(svcV1.computePhoneBlindIndex(' +91 98765 43210 ')).toBe(
      svcV1.computePhoneBlindIndex('+919876543210'),
    );
    expect(svcV1.computePhoneBlindIndex('9876543210')).not.toBe(
      svcV1.computePhoneBlindIndex('+919876543211'),
    );

    // Rotated service with v2 active + v1 in PQC_KEM_KEYS_PREV_JSON decrypts both v1 & v2 rows
    const svcV2 = new PqcColumnService(
      makeConfig({
        PQC_COLUMN_ENCRYPTION_ENABLED: 'true',
        PQC_KEM_KEY_ID: 'wt-kem-v2',
        PQC_KEM_X25519_PUBLIC_KEY: Buffer.from(kemV2.publicKeys.x25519PublicKey).toString('base64'),
        PQC_KEM_MLKEM_PUBLIC_KEY: Buffer.from(kemV2.publicKeys.mlKemPublicKey).toString('base64'),
        PQC_KEM_X25519_PRIVATE_KEY: Buffer.from(kemV2.privateKeys.x25519PrivateKey).toString('base64'),
        PQC_KEM_MLKEM_SECRET_KEY: Buffer.from(kemV2.privateKeys.mlKemSecretKey).toString('base64'),
        PQC_KEM_KEYS_PREV_JSON: JSON.stringify([
          {
            kid: 'wt-kem-v1',
            x25519PrivateKey: Buffer.from(kemV1.privateKeys.x25519PrivateKey).toString('base64'),
            mlKemSecretKey: Buffer.from(kemV1.privateKeys.mlKemSecretKey).toString('base64'),
          },
        ]),
        PQC_BLIND_INDEX_KEY: blindKey,
      }),
    );

    expect(svcV2.decryptColumn(enc.ciphertext, 'clients', 'client-1')).toBe('+919876543210');
  });

  it('fails closed when PQC_COLUMN_ENCRYPTION_ENABLED=true without keys', () => {
    expect(
      () =>
        new PqcColumnService(
          makeConfig({
            PQC_COLUMN_ENCRYPTION_ENABLED: 'true',
          }),
        ),
    ).toThrow(/fail-closed/);
  });

  it('issues and dual-verifies Hybrid Ed25519 + ML-DSA-65 JWTs across kid rotation', () => {
    const sigV1 = generateHybridSigningKeyPair('wt-sig-v1');
    const sigV2 = generateHybridSigningKeyPair('wt-sig-v2');

    const jwtV1 = new HybridJwtService(
      makeConfig({
        PQC_HYBRID_JWT_ENABLED: 'true',
        PQC_SIG_KEY_ID: 'wt-sig-v1',
        PQC_SIG_ED25519_PUBLIC_KEY: Buffer.from(sigV1.publicKeys.ed25519PublicKey).toString('base64'),
        PQC_SIG_MLDSA_PUBLIC_KEY: Buffer.from(sigV1.publicKeys.mlDsaPublicKey).toString('base64'),
        PQC_SIG_ED25519_PRIVATE_KEY: Buffer.from(sigV1.privateKeys.ed25519PrivateKey).toString('base64'),
        PQC_SIG_MLDSA_SECRET_KEY: Buffer.from(sigV1.privateKeys.mlDsaSecretKey).toString('base64'),
      }),
    );

    const tokenV1 = jwtV1.sign({ sub: 'u-1', role: 'Super_Admin', jti: 'jti-1' }, 3600);
    expect(jwtV1.isHybridToken(tokenV1)).toBe(true);
    expect(jwtV1.verify(tokenV1).sub).toBe('u-1');

    // Tampered token must fail closed
    const parts = tokenV1.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
    expect(() => jwtV1.verify(tampered)).toThrow();

    // Rotated service (wt-sig-v2 active + wt-sig-v1 in PQC_SIG_PUBLIC_KEYS_PREV_JSON) verifies v1
    const jwtV2 = new HybridJwtService(
      makeConfig({
        PQC_HYBRID_JWT_ENABLED: 'true',
        PQC_SIG_KEY_ID: 'wt-sig-v2',
        PQC_SIG_ED25519_PUBLIC_KEY: Buffer.from(sigV2.publicKeys.ed25519PublicKey).toString('base64'),
        PQC_SIG_MLDSA_PUBLIC_KEY: Buffer.from(sigV2.publicKeys.mlDsaPublicKey).toString('base64'),
        PQC_SIG_ED25519_PRIVATE_KEY: Buffer.from(sigV2.privateKeys.ed25519PrivateKey).toString('base64'),
        PQC_SIG_MLDSA_SECRET_KEY: Buffer.from(sigV2.privateKeys.mlDsaSecretKey).toString('base64'),
        PQC_SIG_PUBLIC_KEYS_PREV_JSON: JSON.stringify([
          {
            kid: 'wt-sig-v1',
            ed25519PublicKey: Buffer.from(sigV1.publicKeys.ed25519PublicKey).toString('base64'),
            mlDsaPublicKey: Buffer.from(sigV1.publicKeys.mlDsaPublicKey).toString('base64'),
          },
        ]),
      }),
    );

    expect(jwtV2.verify(tokenV1).jti).toBe('jti-1');
  });
});
