import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';

/**
 * RFC 9106 high-resistance Argon2id profile:
 * m = 64 MiB (65536 KiB), t = 3 iterations, p = 4 lanes.
 * Chosen over the 19 MiB minimum because operator logins are low-volume
 * and stronger memory hardness raises offline GPU/ASIC cracking cost.
 */
export const ARGON2ID_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
} as const;

export async function hashPassword(plainPassword: string): Promise<string> {
  return argon2.hash(plainPassword, ARGON2ID_OPTIONS);
}

export async function verifyPassword(
  plainPassword: string,
  storedHash: string,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!plainPassword || !storedHash) {
    return { valid: false, needsRehash: false };
  }

  if (storedHash.startsWith('$argon2id$')) {
    try {
      const valid = await argon2.verify(storedHash, plainPassword);
      if (!valid) return { valid: false, needsRehash: false };
      const needsRehash = argon2.needsRehash(storedHash, ARGON2ID_OPTIONS);
      return { valid: true, needsRehash };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // Legacy bcrypt hash: verify and signal transparent upgrade to Argon2id on login
  if (/^\$2[aby]\$\d{2}\$/.test(storedHash)) {
    try {
      const valid = await bcrypt.compare(plainPassword, storedHash);
      return { valid, needsRehash: valid };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  return { valid: false, needsRehash: false };
}

/**
 * High-entropy JWT refresh tokens are hashed with SHA-256 (never bcrypt, which truncates at 72 bytes).
 */
export function hashRefreshToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export async function verifyRefreshTokenHash(
  rawToken: string,
  storedHash: string,
): Promise<boolean> {
  if (!rawToken || !storedHash) return false;

  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    const computed = Buffer.from(hashRefreshToken(rawToken), 'hex');
    const expected = Buffer.from(storedHash, 'hex');
    if (computed.length !== expected.length) return false;
    return crypto.timingSafeEqual(computed, expected);
  }

  // Transitional grace support for in-flight legacy bcrypt-hashed refresh tokens
  if (/^\$2[aby]\$\d{2}\$/.test(storedHash)) {
    try {
      return await bcrypt.compare(rawToken, storedHash);
    } catch {
      return false;
    }
  }

  return false;
}
