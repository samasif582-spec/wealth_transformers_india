import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ED25519_RAW_KEY_BYTES,
  HybridSignature,
  HybridSigningPrivateKeys,
  HybridSigningPublicKeys,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES,
  PQC_ENVELOPE_VERSION,
  hybridSign,
  hybridVerify,
} from '../crypto/pqc';

export const MAX_JWT_LENGTH = 16384;

export interface HybridJwtPayload {
  sub: string;
  role: string;
  jti: string;
  iat: number;
  exp: number;
  kid?: string;
  use?: 'access' | 'refresh';
}

interface SerializedSigningPubEntry {
  kid: string;
  ed25519PublicKey: string;
  mlDsaPublicKey: string;
}

function b64urlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function safeJsonParse<T = unknown>(raw: string): T {
  return JSON.parse(raw, (key, value) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return value;
  }) as T;
}

/**
 * Hybrid Ed25519 + ML-DSA-65 JWT Service.
 *
 * Format: base64url(header).base64url(payload).base64url(Ed25519 || ML-DSA-65)
 * Header: { alg: "Ed25519+ML-DSA-65", typ: "JWT", ver: 1, kid }
 *
 * Supports dual-verify window across rotated kids via PQC_SIG_PUBLIC_KEYS_PREV_JSON.
 */
@Injectable()
export class HybridJwtService {
  private readonly logger = new Logger(HybridJwtService.name);
  private readonly enabled: boolean;
  private readonly dualVerify: boolean;
  private readonly activeKid: string;
  private readonly signingKeys: HybridSigningPrivateKeys | null = null;
  private readonly verifyKeyRing = new Map<string, HybridSigningPublicKeys>();

  constructor(private readonly config: ConfigService) {
    this.enabled =
      (this.config.get<string>('PQC_HYBRID_JWT_ENABLED') ||
        process.env['PQC_HYBRID_JWT_ENABLED'] ||
        'false') === 'true';

    this.dualVerify =
      (this.config.get<string>('PQC_HYBRID_JWT_DUAL_VERIFY') ||
        process.env['PQC_HYBRID_JWT_DUAL_VERIFY'] ||
        'true') !== 'false';

    this.activeKid = (
      this.config.get<string>('PQC_SIG_KEY_ID') ||
      process.env['PQC_SIG_KEY_ID'] ||
      'wt-sig-v1'
    ).trim();

    const edPubB64 = (
      this.config.get<string>('PQC_SIG_ED25519_PUBLIC_KEY') ||
      process.env['PQC_SIG_ED25519_PUBLIC_KEY'] ||
      ''
    ).trim();
    const mlDsaPubB64 = (
      this.config.get<string>('PQC_SIG_MLDSA_PUBLIC_KEY') ||
      process.env['PQC_SIG_MLDSA_PUBLIC_KEY'] ||
      ''
    ).trim();
    const edPrivB64 = (
      this.config.get<string>('PQC_SIG_ED25519_PRIVATE_KEY') ||
      process.env['PQC_SIG_ED25519_PRIVATE_KEY'] ||
      ''
    ).trim();
    const mlDsaPrivB64 = (
      this.config.get<string>('PQC_SIG_MLDSA_SECRET_KEY') ||
      process.env['PQC_SIG_MLDSA_SECRET_KEY'] ||
      ''
    ).trim();

    if (edPubB64 && mlDsaPubB64 && edPrivB64 && mlDsaPrivB64) {
      const edPub = Uint8Array.from(Buffer.from(edPubB64, 'base64'));
      const mlDsaPub = Uint8Array.from(Buffer.from(mlDsaPubB64, 'base64'));
      const edPriv = Uint8Array.from(Buffer.from(edPrivB64, 'base64'));
      const mlDsaPriv = Uint8Array.from(Buffer.from(mlDsaPrivB64, 'base64'));

      if (
        edPub.length !== ED25519_RAW_KEY_BYTES ||
        edPriv.length !== ED25519_RAW_KEY_BYTES ||
        mlDsaPub.length !== ML_DSA_65_PUBLIC_KEY_BYTES ||
        mlDsaPriv.length !== ML_DSA_65_SECRET_KEY_BYTES
      ) {
        throw new Error('Invalid PQC_SIG_* key lengths in environment');
      }

      this.signingKeys = {
        kid: this.activeKid,
        ed25519PrivateKey: edPriv,
        mlDsaSecretKey: mlDsaPriv,
      };
      this.verifyKeyRing.set(this.activeKid, {
        kid: this.activeKid,
        ed25519PublicKey: edPub,
        mlDsaPublicKey: mlDsaPub,
      });
    }

    const prevJson = (
      this.config.get<string>('PQC_SIG_PUBLIC_KEYS_PREV_JSON') ||
      process.env['PQC_SIG_PUBLIC_KEYS_PREV_JSON'] ||
      ''
    ).trim();
    if (prevJson) {
      const entries = safeJsonParse<SerializedSigningPubEntry[]>(prevJson);
      if (!Array.isArray(entries)) {
        throw new Error('PQC_SIG_PUBLIC_KEYS_PREV_JSON must be a JSON array (fail-closed)');
      }
      for (const entry of entries) {
        if (!entry?.kid) continue;
        const ed25519PublicKey = Uint8Array.from(
          Buffer.from(entry.ed25519PublicKey || '', 'base64'),
        );
        const mlDsaPublicKey = Uint8Array.from(
          Buffer.from(entry.mlDsaPublicKey || '', 'base64'),
        );
        if (
          ed25519PublicKey.length !== ED25519_RAW_KEY_BYTES ||
          mlDsaPublicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES
        ) {
          throw new Error(
            `Invalid rotated signing public key lengths for kid "${entry.kid}" in PQC_SIG_PUBLIC_KEYS_PREV_JSON (fail-closed)`,
          );
        }
        this.verifyKeyRing.set(entry.kid, {
          kid: entry.kid,
          ed25519PublicKey,
          mlDsaPublicKey,
        });
      }
    }

    if (this.enabled && !this.signingKeys) {
      throw new Error(
        'PQC_HYBRID_JWT_ENABLED=true requires PQC_SIG_* keys in environment (fail-closed)',
      );
    }

    if (this.enabled) {
      this.logger.log(`🔏 Hybrid Ed25519+ML-DSA-65 JWT signing enabled (kid: ${this.activeKid})`);
    }
  }

  isEnabled(): boolean {
    return this.enabled && Boolean(this.signingKeys);
  }

  isDualVerifyEnabled(): boolean {
    return this.dualVerify;
  }

  isHybridToken(token: string): boolean {
    if (typeof token !== 'string' || token.length > MAX_JWT_LENGTH) {
      return false;
    }
    try {
      const [headerPart] = token.split('.');
      if (!headerPart) return false;
      const header = safeJsonParse<{ alg?: unknown }>(b64urlDecode(headerPart).toString('utf8'));
      return header?.alg === 'Ed25519+ML-DSA-65';
    } catch {
      return false;
    }
  }

  sign(
    claims: { sub: string; role: string; jti: string; use?: 'access' | 'refresh' },
    ttlSeconds: number,
  ): string {
    if (!this.signingKeys) {
      throw new Error('Hybrid signing keys are not configured');
    }
    const now = Math.floor(Date.now() / 1000);
    const header = {
      alg: 'Ed25519+ML-DSA-65',
      typ: 'JWT',
      ver: PQC_ENVELOPE_VERSION,
      kid: this.activeKid,
    };
    const payload: HybridJwtPayload = {
      sub: claims.sub,
      role: claims.role,
      jti: claims.jti,
      iat: now,
      exp: now + ttlSeconds,
      kid: this.activeKid,
      ...(claims.use ? { use: claims.use } : {}),
    };
    const signingInput = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(JSON.stringify(payload))}`;
    const sig = hybridSign(signingInput, this.signingKeys);
    const rawSig = Buffer.from(sig.signature, 'base64');
    return `${signingInput}.${b64urlEncode(rawSig)}`;
  }

  verify(token: string): HybridJwtPayload {
    const startMs = performance.now();
    if (typeof token !== 'string' || token.length > MAX_JWT_LENGTH) {
      throw new Error('Token exceeds maximum allowed length');
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Malformed hybrid JWT');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const header = safeJsonParse<{ alg?: unknown; typ?: unknown; ver?: unknown; kid?: unknown }>(
      b64urlDecode(headerB64).toString('utf8'),
    );
    if (
      !header ||
      typeof header !== 'object' ||
      header.typ !== 'JWT' ||
      header.alg !== 'Ed25519+ML-DSA-65' ||
      header.ver !== PQC_ENVELOPE_VERSION
    ) {
      throw new Error('Unsupported hybrid JWT header');
    }
    const kid = typeof header.kid === 'string' ? header.kid : '';
    const verifyKeys = this.verifyKeyRing.get(kid);
    if (!verifyKeys) {
      throw new Error(`Unknown hybrid JWT kid "${kid}"`);
    }

    const sigObj: HybridSignature = {
      version: PQC_ENVELOPE_VERSION,
      alg: 'Ed25519-ML-DSA-65',
      kid,
      signature: b64urlDecode(sigB64).toString('base64'),
    };
    const signingInput = `${headerB64}.${payloadB64}`;
    if (!hybridVerify(signingInput, sigObj, verifyKeys)) {
      throw new Error('Invalid hybrid JWT signature');
    }

    const payload = safeJsonParse<HybridJwtPayload>(b64urlDecode(payloadB64).toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Invalid hybrid JWT payload');
    }
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(payload.exp) || payload.exp <= now) {
      throw new Error('Hybrid JWT expired');
    }
    if (
      typeof payload.sub !== 'string' ||
      payload.sub.trim().length === 0 ||
      typeof payload.role !== 'string' ||
      payload.role.trim().length === 0 ||
      typeof payload.jti !== 'string' ||
      payload.jti.trim().length === 0
    ) {
      throw new Error('Invalid hybrid JWT claims');
    }
    if (payload.use !== undefined && payload.use !== 'access' && payload.use !== 'refresh') {
      throw new Error('Invalid hybrid JWT use claim');
    }
    this.logger.debug(
      `Hybrid JWT verified (kid=${kid}, durationMs=${(performance.now() - startMs).toFixed(2)})`,
    );
    return payload;
  }
}
