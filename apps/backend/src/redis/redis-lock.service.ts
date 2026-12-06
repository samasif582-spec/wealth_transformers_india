import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { RedisService } from './redis.service';

export interface LockAcquireResult {
  acquired: boolean;
  token?: string;
  fencingToken?: number;
}

const LOCK_PREFIX = 'wt:lock:';
const FENCE_PREFIX = 'wt:lock:fence:';

const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

@Injectable()
export class RedisLockService {
  private readonly logger = new Logger(RedisLockService.name);

  constructor(private readonly redis: RedisService) {}

  private lockKey(name: string): string {
    return `${LOCK_PREFIX}${name}`;
  }

  private fenceKey(name: string): string {
    return `${FENCE_PREFIX}${name}`;
  }

  /**
   * Attempts to acquire a distributed lock with a bounded TTL (`SET wt:lock:<name> <uuid> NX PX <ttlMs>`).
   * On success, also issues a monotonically increasing fencing token (`wt:lock:fence:<name>`) with an explicit TTL.
   */
  async acquire(name: string, ttlMs: number): Promise<LockAcquireResult> {
    if (!name || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      return { acquired: false };
    }

    const boundedTtlMs = Math.floor(ttlMs);
    const token = crypto.randomUUID();
    const key = this.lockKey(name);

    try {
      const client = this.redis.getClient();
      const result = await client.set(key, token, 'PX', boundedTtlMs, 'NX');
      if (result !== 'OK') {
        return { acquired: false };
      }

      const fenceKey = this.fenceKey(name);
      const fencingToken = await client.incr(fenceKey);
      const fenceTtlSec = Math.max(Math.ceil(boundedTtlMs / 1000) * 10, 86400);
      await client.expire(fenceKey, fenceTtlSec);

      return {
        acquired: true,
        token,
        fencingToken,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to acquire lock "${name}": ${msg}`);
      return { acquired: false };
    }
  }

  /**
   * Renews the TTL of an active lock only if the caller still owns it (atomic Lua compare-and-pexpire).
   */
  async renew(name: string, token: string, ttlMs: number): Promise<boolean> {
    if (!name || !token || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      return false;
    }

    const boundedTtlMs = Math.floor(ttlMs);
    try {
      const client = this.redis.getClient();
      const res = await client.eval(
        RENEW_SCRIPT,
        1,
        this.lockKey(name),
        token,
        String(boundedTtlMs),
      );
      return Number(res) === 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to renew lock "${name}": ${msg}`);
      return false;
    }
  }

  /**
   * Releases a lock only if the caller still owns it (atomic Lua compare-and-delete).
   */
  async release(name: string, token: string): Promise<boolean> {
    if (!name || !token) {
      return false;
    }

    try {
      const client = this.redis.getClient();
      const res = await client.eval(RELEASE_SCRIPT, 1, this.lockKey(name), token);
      return Number(res) === 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to release lock "${name}": ${msg}`);
      return false;
    }
  }
}
