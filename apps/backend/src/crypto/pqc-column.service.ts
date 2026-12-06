import * as crypto from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import {
  HybridEncryptedEnvelope,
  HybridKemPrivateKeys,
  HybridKemPublicKeys,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  ML_KEM_768_SECRET_KEY_BYTES,
  X25519_RAW_KEY_BYTES,
  hybridDecrypt,
  hybridEncapsulate,
} from './pqc';

interface SerializedKemKeyEntry {
  kid: string;
  x25519PublicKey: string;
  mlKemPublicKey: string;
  x25519PrivateKey: string;
  mlKemSecretKey: string;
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
 * Column-level Hybrid PQC Envelope Encryption & Blind-Index Service.
 *
 * Key Custody Invariant:
 *   All X25519 + ML-KEM-768 private keys and the HMAC-SHA-256 blind-index key
 *   are loaded exclusively from environment / secrets manager — NEVER stored in PostgreSQL.
 */
@Injectable()
export class PqcColumnService {
  private readonly logger = new Logger(PqcColumnService.name);
  private readonly enabled: boolean;
  private readonly activeKid: string;
  private readonly activePubKeys: HybridKemPublicKeys | null = null;
  private readonly privateKeyRing = new Map<string, HybridKemPrivateKeys>();
  private readonly blindIndexKey: Buffer | null = null;

  constructor(private readonly config: ConfigService) {
    this.enabled =
      (this.config.get<string>('PQC_COLUMN_ENCRYPTION_ENABLED') ||
        process.env['PQC_COLUMN_ENCRYPTION_ENABLED'] ||
        'false') === 'true';

    this.activeKid = (
      this.config.get<string>('PQC_KEM_KEY_ID') ||
      process.env['PQC_KEM_KEY_ID'] ||
      'wt-kem-v1'
    ).trim();

    const x25519PubB64 = (
      this.config.get<string>('PQC_KEM_X25519_PUBLIC_KEY') ||
      process.env['PQC_KEM_X25519_PUBLIC_KEY'] ||
      ''
    ).trim();
    const mlKemPubB64 = (
      this.config.get<string>('PQC_KEM_MLKEM_PUBLIC_KEY') ||
      process.env['PQC_KEM_MLKEM_PUBLIC_KEY'] ||
      ''
    ).trim();
    const x25519PrivB64 = (
      this.config.get<string>('PQC_KEM_X25519_PRIVATE_KEY') ||
      process.env['PQC_KEM_X25519_PRIVATE_KEY'] ||
      ''
    ).trim();
    const mlKemPrivB64 = (
      this.config.get<string>('PQC_KEM_MLKEM_SECRET_KEY') ||
      process.env['PQC_KEM_MLKEM_SECRET_KEY'] ||
      ''
    ).trim();
    const blindKeyHex = (
      this.config.get<string>('PQC_BLIND_INDEX_KEY') ||
      process.env['PQC_BLIND_INDEX_KEY'] ||
      ''
    ).trim();

    if (blindKeyHex) {
      const keyBuf = Buffer.from(blindKeyHex, 'hex');
      if (keyBuf.length < 32) {
        throw new Error('PQC_BLIND_INDEX_KEY must be at least 32 bytes (64 hex chars)');
      }
      this.blindIndexKey = keyBuf;
    }

    if (x25519PubB64 && mlKemPubB64 && x25519PrivB64 && mlKemPrivB64) {
      const x25519Pub = Uint8Array.from(Buffer.from(x25519PubB64, 'base64'));
      const mlKemPub = Uint8Array.from(Buffer.from(mlKemPubB64, 'base64'));
      const x25519Priv = Uint8Array.from(Buffer.from(x25519PrivB64, 'base64'));
      const mlKemPriv = Uint8Array.from(Buffer.from(mlKemPrivB64, 'base64'));

      if (
        x25519Pub.length !== X25519_RAW_KEY_BYTES ||
        x25519Priv.length !== X25519_RAW_KEY_BYTES ||
        mlKemPub.length !== ML_KEM_768_PUBLIC_KEY_BYTES ||
        mlKemPriv.length !== ML_KEM_768_SECRET_KEY_BYTES
      ) {
        throw new Error('Invalid PQC_KEM_* key lengths in environment');
      }

      this.activePubKeys = {
        kid: this.activeKid,
        x25519PublicKey: x25519Pub,
        mlKemPublicKey: mlKemPub,
      };
      this.privateKeyRing.set(this.activeKid, {
        kid: this.activeKid,
        x25519PrivateKey: x25519Priv,
        mlKemSecretKey: mlKemPriv,
      });
    }

    // Load optional rotated previous KEM private keys for zero-downtime decryption
    const prevJson = (
      this.config.get<string>('PQC_KEM_KEYS_PREV_JSON') ||
      process.env['PQC_KEM_KEYS_PREV_JSON'] ||
      ''
    ).trim();
    if (prevJson) {
      const entries = safeJsonParse<SerializedKemKeyEntry[]>(prevJson);
      if (!Array.isArray(entries)) {
        throw new Error('PQC_KEM_KEYS_PREV_JSON must be a JSON array (fail-closed)');
      }
      for (const entry of entries) {
        if (!entry?.kid) continue;
        const x25519PrivateKey = Uint8Array.from(
          Buffer.from(entry.x25519PrivateKey || '', 'base64'),
        );
        const mlKemSecretKey = Uint8Array.from(
          Buffer.from(entry.mlKemSecretKey || '', 'base64'),
        );
        if (
          x25519PrivateKey.length !== X25519_RAW_KEY_BYTES ||
          mlKemSecretKey.length !== ML_KEM_768_SECRET_KEY_BYTES
        ) {
          throw new Error(
            `Invalid rotated KEM key lengths for kid "${entry.kid}" in PQC_KEM_KEYS_PREV_JSON (fail-closed)`,
          );
        }
        this.privateKeyRing.set(entry.kid, {
          kid: entry.kid,
          x25519PrivateKey,
          mlKemSecretKey,
        });
      }
    }

    if (this.enabled && (!this.activePubKeys || !this.blindIndexKey)) {
      throw new Error(
        'PQC_COLUMN_ENCRYPTION_ENABLED=true requires PQC_KEM_* keys and PQC_BLIND_INDEX_KEY in environment (fail-closed)',
      );
    }

    if (this.enabled) {
      this.logger.log(`🔐 PQC column-level encryption active (kid: ${this.activeKid})`);
    }
  }

  isEnabled(): boolean {
    return this.enabled && Boolean(this.activePubKeys) && Boolean(this.blindIndexKey);
  }

  getActiveKid(): string {
    return this.activeKid;
  }

  /**
   * Deterministic HMAC-SHA-256 blind index for equality lookup (e.g. emailHash).
   * Never reveals plaintext; requires PQC_BLIND_INDEX_KEY from env/secrets manager.
   */
  computeBlindIndex(value: string): string | null {
    if (!this.blindIndexKey) {
      if (this.enabled) {
        throw new Error('PQC_BLIND_INDEX_KEY is missing (fail-closed)');
      }
      return null;
    }
    const normalized = value.trim().toLowerCase();
    return crypto.createHmac('sha256', this.blindIndexKey).update(normalized, 'utf8').digest('hex');
  }

  /**
   * E.164-normalized HMAC-SHA-256 blind index for phone numbers so local
   * (e.g. "9876543210") and international ("+919876543210") inputs hash identically.
   */
  computePhoneBlindIndex(phone: string): string | null {
    const trimmed = phone.trim();
    const parsed = parsePhoneNumberFromString(trimmed, 'IN');
    const normalized = parsed?.number ?? trimmed.replace(/[^\d+]/g, '');
    return this.computeBlindIndex(normalized);
  }

  private buildColumnAad(table: string, rowId: string, column?: string): string {
    if (!table || table.includes(':')) {
      throw new Error('Invalid AAD table component');
    }
    if (!rowId || rowId.includes(':')) {
      throw new Error('Invalid AAD rowId component');
    }
    if (column !== undefined) {
      if (!column || column.includes(':')) {
        throw new Error('Invalid AAD column component');
      }
      return `${table}:${column}:${rowId}`;
    }
    return `${table}:${rowId}`;
  }

  encryptColumn(
    plaintext: string,
    table: string,
    rowId: string,
    column?: string,
  ): { ciphertext: Buffer; kid: string } | null {
    if (!this.activePubKeys) {
      if (this.enabled) {
        throw new Error('PQC KEM public keys missing (fail-closed)');
      }
      return null;
    }
    const startMs = performance.now();
    const aad = this.buildColumnAad(table, rowId, column);
    const envelope = hybridEncapsulate(this.activePubKeys, plaintext, aad);
    this.logger.debug(
      `PQC column envelope encapsulated (table=${table}, kid=${envelope.kid}, durationMs=${(performance.now() - startMs).toFixed(2)})`,
    );
    return {
      ciphertext: Buffer.from(JSON.stringify(envelope), 'utf8'),
      kid: envelope.kid,
    };
  }

  decryptColumn(
    ciphertextBytes: Buffer | Uint8Array,
    table: string,
    rowId: string,
    column?: string,
  ): string {
    const startMs = performance.now();
    const rawJson = Buffer.from(ciphertextBytes).toString('utf8');
    const envelope = safeJsonParse<HybridEncryptedEnvelope>(rawJson);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new Error('Invalid encrypted envelope');
    }
    const privKeys = this.privateKeyRing.get(envelope.kid);
    if (!privKeys) {
      throw new Error(`No KEM private key loaded for kid "${envelope.kid}" (fail-closed)`);
    }
    const aad = this.buildColumnAad(table, rowId, column);
    const plaintext = hybridDecrypt(envelope, privKeys, aad).toString('utf8');
    this.logger.debug(
      `PQC column envelope decrypted (table=${table}, kid=${envelope.kid}, durationMs=${(performance.now() - startMs).toFixed(2)})`,
    );
    return plaintext;
  }
}
