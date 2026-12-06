import * as crypto from 'crypto';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

export const PQC_ENVELOPE_VERSION = 1 as const;
export const HYBRID_KEM_ALGORITHM = 'X25519-ML-KEM-768-HKDF-SHA256-AES-256-GCM' as const;
export const HYBRID_SIG_ALGORITHM = 'Ed25519-ML-DSA-65' as const;

export const ML_KEM_768_PUBLIC_KEY_BYTES: number = ml_kem768.lengths.publicKey ?? 1184; // 1184
export const ML_KEM_768_SECRET_KEY_BYTES: number = ml_kem768.lengths.secretKey ?? 2400; // 2400
export const ML_KEM_768_CIPHERTEXT_BYTES: number = ml_kem768.lengths.cipherText ?? 1088; // 1088
export const ML_DSA_65_PUBLIC_KEY_BYTES: number = ml_dsa65.lengths.publicKey ?? 1952; // 1952
export const ML_DSA_65_SECRET_KEY_BYTES: number = ml_dsa65.lengths.secretKey ?? 4032; // 4032
export const ML_DSA_65_SIGNATURE_BYTES: number = ml_dsa65.lengths.signature ?? 3309; // 3309
export const ED25519_SIGNATURE_BYTES = 64;
export const X25519_RAW_KEY_BYTES = 32;
export const ED25519_RAW_KEY_BYTES = 32;

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface HybridKemPublicKeys {
  kid: string;
  x25519PublicKey: Uint8Array;
  mlKemPublicKey: Uint8Array;
}

export interface HybridKemPrivateKeys {
  kid: string;
  x25519PrivateKey: Uint8Array;
  mlKemSecretKey: Uint8Array;
}

export interface HybridKemKeyPair {
  publicKeys: HybridKemPublicKeys;
  privateKeys: HybridKemPrivateKeys;
}

export interface HybridSigningPublicKeys {
  kid: string;
  ed25519PublicKey: Uint8Array;
  mlDsaPublicKey: Uint8Array;
}

export interface HybridSigningPrivateKeys {
  kid: string;
  ed25519PrivateKey: Uint8Array;
  mlDsaSecretKey: Uint8Array;
}

export interface HybridSigningKeyPair {
  publicKeys: HybridSigningPublicKeys;
  privateKeys: HybridSigningPrivateKeys;
}

export interface HybridEncryptedEnvelope {
  version: number;
  alg: string;
  kid: string;
  x25519EphemeralPub: string;
  mlKemCiphertext: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface HybridSignature {
  version: number;
  alg: string;
  kid: string;
  /** Concatenated Ed25519 (64 B) || ML-DSA-65 (3309 B) signature encoded as base64 */
  signature: string;
}

const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeStrictBase64(field: unknown, fieldName: string): Buffer {
  if (
    typeof field !== 'string' ||
    field.length % 4 !== 0 ||
    !STRICT_BASE64_RE.test(field)
  ) {
    throw new Error(`Invalid base64 encoding for ${fieldName}`);
  }
  return Buffer.from(field, 'base64');
}

function toBuffer(input: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function x25519PublicKeyObject(rawPub: Uint8Array): crypto.KeyObject {
  if (rawPub.length !== X25519_RAW_KEY_BYTES) {
    throw new Error(`Invalid X25519 public key length: ${rawPub.length}`);
  }
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, toBuffer(rawPub)]),
    format: 'der',
    type: 'spki',
  });
}

function x25519PrivateKeyObject(rawPriv: Uint8Array): crypto.KeyObject {
  if (rawPriv.length !== X25519_RAW_KEY_BYTES) {
    throw new Error(`Invalid X25519 private key length: ${rawPriv.length}`);
  }
  return crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, toBuffer(rawPriv)]),
    format: 'der',
    type: 'pkcs8',
  });
}

function ed25519PublicKeyObject(rawPub: Uint8Array): crypto.KeyObject {
  if (rawPub.length !== ED25519_RAW_KEY_BYTES) {
    throw new Error(`Invalid Ed25519 public key length: ${rawPub.length}`);
  }
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, toBuffer(rawPub)]),
    format: 'der',
    type: 'spki',
  });
}

function ed25519PrivateKeyObject(rawPriv: Uint8Array): crypto.KeyObject {
  if (rawPriv.length !== ED25519_RAW_KEY_BYTES) {
    throw new Error(`Invalid Ed25519 private key length: ${rawPriv.length}`);
  }
  return crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, toBuffer(rawPriv)]),
    format: 'der',
    type: 'pkcs8',
  });
}

function generateRawX25519KeyPair(): { publicKey: Uint8Array; privateKey: Uint8Array } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    publicKey: new Uint8Array(spki.subarray(spki.length - X25519_RAW_KEY_BYTES)),
    privateKey: new Uint8Array(pkcs8.subarray(pkcs8.length - X25519_RAW_KEY_BYTES)),
  };
}

function generateRawEd25519KeyPair(): { publicKey: Uint8Array; privateKey: Uint8Array } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    publicKey: new Uint8Array(spki.subarray(spki.length - ED25519_RAW_KEY_BYTES)),
    privateKey: new Uint8Array(pkcs8.subarray(pkcs8.length - ED25519_RAW_KEY_BYTES)),
  };
}

export function generateHybridKemKeyPair(kid: string): HybridKemKeyPair {
  if (!kid || !kid.trim()) {
    throw new Error('Key identifier (kid) is required');
  }
  const x25519 = generateRawX25519KeyPair();
  const mlKem = ml_kem768.keygen();
  return {
    publicKeys: {
      kid: kid.trim(),
      x25519PublicKey: x25519.publicKey,
      mlKemPublicKey: mlKem.publicKey,
    },
    privateKeys: {
      kid: kid.trim(),
      x25519PrivateKey: x25519.privateKey,
      mlKemSecretKey: mlKem.secretKey,
    },
  };
}

export function generateHybridSigningKeyPair(kid: string): HybridSigningKeyPair {
  if (!kid || !kid.trim()) {
    throw new Error('Key identifier (kid) is required');
  }
  const ed25519 = generateRawEd25519KeyPair();
  const mlDsa = ml_dsa65.keygen();
  return {
    publicKeys: {
      kid: kid.trim(),
      ed25519PublicKey: ed25519.publicKey,
      mlDsaPublicKey: mlDsa.publicKey,
    },
    privateKeys: {
      kid: kid.trim(),
      ed25519PrivateKey: ed25519.privateKey,
      mlDsaSecretKey: mlDsa.secretKey,
    },
  };
}

function deriveHybridAesKey(
  ssX25519: Buffer,
  ssMlKem: Uint8Array,
  ephX25519Pub: Uint8Array,
  mlKemCiphertext: Uint8Array,
  kid: string,
): Buffer {
  const ikm = Buffer.concat([ssX25519, toBuffer(ssMlKem)]);
  const salt = Buffer.concat([toBuffer(ephX25519Pub), toBuffer(mlKemCiphertext)]);
  const info = Buffer.from(`wt-pqc-hybrid-kem-v1:${kid}`, 'utf8');
  try {
    const derived = crypto.hkdfSync('sha256', ikm, salt, info, 32);
    return Buffer.from(derived);
  } finally {
    ikm.fill(0);
  }
}

/**
 * Hybrid encapsulation + AES-256-GCM encryption:
 * Ephemeral X25519 + ML-KEM-768 -> HKDF-SHA-256 -> AES-256-GCM (with mandatory AAD e.g. "table:rowId").
 */
export function hybridEncapsulate(
  recipientPubKeys: HybridKemPublicKeys,
  plaintext: Buffer | Uint8Array | string,
  aad: string,
): HybridEncryptedEnvelope {
  if (!aad || !aad.trim()) {
    throw new Error('GCM AAD (e.g., table:rowId) is required');
  }
  if (!recipientPubKeys.kid || !recipientPubKeys.kid.trim()) {
    throw new Error('Recipient key identifier (kid) is required');
  }
  if (recipientPubKeys.mlKemPublicKey.length !== ML_KEM_768_PUBLIC_KEY_BYTES) {
    throw new Error(`Invalid ML-KEM-768 public key length: ${recipientPubKeys.mlKemPublicKey.length}`);
  }

  const ephX25519 = generateRawX25519KeyPair();
  const recipientX25519Obj = x25519PublicKeyObject(recipientPubKeys.x25519PublicKey);
  const ephPrivObj = x25519PrivateKeyObject(ephX25519.privateKey);

  const ssX25519 = crypto.diffieHellman({
    privateKey: ephPrivObj,
    publicKey: recipientX25519Obj,
  });
  const mlKemEnc = ml_kem768.encapsulate(recipientPubKeys.mlKemPublicKey);

  let aesKey: Buffer | null = null;
  try {
    aesKey = deriveHybridAesKey(
      ssX25519,
      mlKemEnc.sharedSecret,
      ephX25519.publicKey,
      mlKemEnc.cipherText,
      recipientPubKeys.kid,
    );

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));

    const ptBuf = toBuffer(plaintext);
    const ct = Buffer.concat([cipher.update(ptBuf), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      version: PQC_ENVELOPE_VERSION,
      alg: HYBRID_KEM_ALGORITHM,
      kid: recipientPubKeys.kid,
      x25519EphemeralPub: Buffer.from(ephX25519.publicKey).toString('base64'),
      mlKemCiphertext: Buffer.from(mlKemEnc.cipherText).toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ct.toString('base64'),
    };
  } finally {
    ssX25519.fill(0);
    mlKemEnc.sharedSecret.fill(0);
    ephX25519.privateKey.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

/**
 * Hybrid decapsulation + AES-256-GCM decryption (fail-closed on version, kid, AAD, tag, or key mismatch).
 */
export function hybridDecrypt(
  envelope: HybridEncryptedEnvelope,
  recipientPrivKeys: HybridKemPrivateKeys,
  expectedAad: string,
): Buffer {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('Invalid encrypted envelope');
  }
  if (envelope.version !== PQC_ENVELOPE_VERSION) {
    throw new Error(`Unsupported envelope version: ${String(envelope.version)}`);
  }
  if (envelope.alg !== HYBRID_KEM_ALGORITHM) {
    throw new Error(`Unsupported envelope algorithm: ${String(envelope.alg)}`);
  }
  if (!expectedAad || !expectedAad.trim()) {
    throw new Error('Expected GCM AAD is required');
  }
  if (envelope.kid !== recipientPrivKeys.kid) {
    throw new Error(`Envelope kid "${envelope.kid}" does not match key "${recipientPrivKeys.kid}"`);
  }
  if (recipientPrivKeys.mlKemSecretKey.length !== ML_KEM_768_SECRET_KEY_BYTES) {
    throw new Error('Invalid ML-KEM-768 secret key length');
  }

  const ephPub = decodeStrictBase64(envelope.x25519EphemeralPub, 'x25519EphemeralPub');
  const mlKemCt = decodeStrictBase64(envelope.mlKemCiphertext, 'mlKemCiphertext');
  const iv = decodeStrictBase64(envelope.iv, 'iv');
  const tag = decodeStrictBase64(envelope.tag, 'tag');
  const ct = decodeStrictBase64(envelope.ciphertext, 'ciphertext');

  if (ephPub.length !== X25519_RAW_KEY_BYTES) {
    throw new Error('Invalid ephemeral X25519 public key length');
  }
  if (mlKemCt.length !== ML_KEM_768_CIPHERTEXT_BYTES) {
    throw new Error('Invalid ML-KEM-768 ciphertext length');
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid AES-256-GCM IV or auth tag length');
  }

  const ephPubObj = x25519PublicKeyObject(ephPub);
  const recipientPrivObj = x25519PrivateKeyObject(recipientPrivKeys.x25519PrivateKey);

  const ssX25519 = crypto.diffieHellman({
    privateKey: recipientPrivObj,
    publicKey: ephPubObj,
  });
  const ssMlKem = ml_kem768.decapsulate(mlKemCt, recipientPrivKeys.mlKemSecretKey);

  let aesKey: Buffer | null = null;
  try {
    aesKey = deriveHybridAesKey(ssX25519, ssMlKem, ephPub, mlKemCt, recipientPrivKeys.kid);
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAAD(Buffer.from(expectedAad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } finally {
    ssX25519.fill(0);
    ssMlKem.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

/**
 * Hybrid signature: Ed25519 (64 B) || ML-DSA-65 (3309 B), both bound to kid.
 */
export function hybridSign(
  payload: Buffer | Uint8Array | string,
  signingKeys: HybridSigningPrivateKeys,
): HybridSignature {
  if (!signingKeys.kid || !signingKeys.kid.trim()) {
    throw new Error('Signing key identifier (kid) is required');
  }
  if (signingKeys.mlDsaSecretKey.length !== ML_DSA_65_SECRET_KEY_BYTES) {
    throw new Error(`Invalid ML-DSA-65 secret key length: ${signingKeys.mlDsaSecretKey.length}`);
  }

  const msg = toBuffer(payload);
  const edPrivObj = ed25519PrivateKeyObject(signingKeys.ed25519PrivateKey);
  const edSig = crypto.sign(null, msg, edPrivObj);
  const mlDsaSig = ml_dsa65.sign(msg, signingKeys.mlDsaSecretKey);

  const concatSig = Buffer.concat([edSig, toBuffer(mlDsaSig)]);
  return {
    version: PQC_ENVELOPE_VERSION,
    alg: HYBRID_SIG_ALGORITHM,
    kid: signingKeys.kid,
    signature: concatSig.toString('base64'),
  };
}

/**
 * Hybrid signature verification: BOTH Ed25519 and ML-DSA-65 must verify (fail-closed).
 */
export function hybridVerify(
  payload: Buffer | Uint8Array | string,
  hybridSig: HybridSignature,
  verifyKeys: HybridSigningPublicKeys,
): boolean {
  try {
    if (!hybridSig || typeof hybridSig !== 'object' || Array.isArray(hybridSig)) return false;
    if (hybridSig.version !== PQC_ENVELOPE_VERSION) return false;
    if (hybridSig.alg !== HYBRID_SIG_ALGORITHM) return false;
    if (hybridSig.kid !== verifyKeys.kid) return false;
    if (verifyKeys.mlDsaPublicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES) return false;

    const rawConcat = decodeStrictBase64(hybridSig.signature, 'signature');
    if (rawConcat.length !== ED25519_SIGNATURE_BYTES + ML_DSA_65_SIGNATURE_BYTES) {
      return false;
    }

    const edSig = rawConcat.subarray(0, ED25519_SIGNATURE_BYTES);
    const mlDsaSig = rawConcat.subarray(ED25519_SIGNATURE_BYTES);
    const msg = toBuffer(payload);

    const edPubObj = ed25519PublicKeyObject(verifyKeys.ed25519PublicKey);
    const edOk = crypto.verify(null, msg, edPubObj, edSig);
    if (!edOk) return false;

    return ml_dsa65.verify(mlDsaSig, msg, verifyKeys.mlDsaPublicKey);
  } catch {
    return false;
  }
}
