import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { isPrivateInternalRedisHost } from '../queue/queue.constants';

export interface CacheMetricsSnapshot {
  hits: number;
  misses: number;
  hitRate: number;
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;
  private cacheHits = 0;
  private cacheMisses = 0;

  constructor(private readonly config: ConfigService) {
    const isProd = this.config.get<string>('NODE_ENV') === 'production';
    const redisUrl = this.config.get<string>('REDIS_URL');
    const redisPassword = this.config.get<string>('REDIS_PASSWORD');

    if (redisUrl) {
      const parsed = new URL(redisUrl);
      if (isProd && parsed.protocol !== 'rediss:' && !isPrivateInternalRedisHost(parsed.hostname)) {
        throw new Error('REDIS_URL must use rediss:// (TLS) for external Redis hosts in production (fail-closed)');
      }
      this.client = new Redis(redisUrl, {
        ...(parsed.protocol === 'rediss:' ? { tls: { rejectUnauthorized: true } } : {}),
        lazyConnect: true,
        maxRetriesPerRequest: 3,
        commandTimeout: 2000,
        connectTimeout: 3000,
      });
    } else {
      if (isProd) {
        throw new Error('REDIS_URL with rediss:// is required in production (fail-closed)');
      }
      if (!redisPassword) {
        throw new Error('REDIS_URL or REDIS_PASSWORD environment variable is required (fail-closed)');
      }
      this.client = new Redis({
        host: this.config.get<string>('REDIS_HOST', 'localhost'),
        port: this.config.get<number>('REDIS_PORT', 6379),
        password: redisPassword,
        lazyConnect: true,
        maxRetriesPerRequest: 3,
        commandTimeout: 2000,
        connectTimeout: 3000,
      });
    }

    this.client.on('error', (err: Error) => {
      this.logger.error(`Redis client error: ${err.message}`, err.stack);
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.connect();
      this.logger.log('Connected to Redis successfully');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to connect to Redis: ${msg}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Error disconnecting Redis: ${msg}`);
    }
  }

  getClient(): Redis {
    return this.client;
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.client.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      return await this.client.mget(...keys);
    } catch {
      return keys.map(() => null);
    }
  }

  // ─── Lockout Counter ────────────────────────────────────────────────────────
  // Key: auth:lockout:{userId}
  // 5 failed attempts in 15m locks account for 900s
  private static readonly LOCKOUT_INCR_LUA = `
    local c = redis.call('INCR', KEYS[1])
    if c == 1 then
      redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
    end
    return c
  `;

  private static readonly GETDEL_LUA = `
    local v = redis.call('GET', KEYS[1])
    if v then
      redis.call('DEL', KEYS[1])
    end
    return v
  `;

  async incrementLockout(userId: string, ttlSeconds = 900): Promise<number> {
    const key = `auth:lockout:${userId}`;
    const ttl = Math.max(1, Math.floor(ttlSeconds));
    const res = await this.client.eval(
      RedisService.LOCKOUT_INCR_LUA,
      1,
      key,
      ttl,
    );
    return Number(res);
  }

  /**
   * Atomically sets a key only if it does not exist, with a millisecond TTL.
   * Returns true if the key was acquired, false if it already existed.
   */
  async setNxPx(key: string, value: string, ttlMs: number): Promise<boolean> {
    const res = await this.client.set(
      key,
      value,
      'PX',
      Math.max(1, Math.floor(ttlMs)),
      'NX',
    );
    return res === 'OK';
  }

  /**
   * Atomically sets a key only if it does not exist, with a second TTL.
   * Returns true if the key was acquired, false if it already existed.
   */
  async setNxEx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const res = await this.client.set(
      key,
      value,
      'EX',
      Math.max(1, Math.floor(ttlSeconds)),
      'NX',
    );
    return res === 'OK';
  }

  /**
   * Atomically gets and deletes a key (single-use ticket redemption).
   */
  async getDel(key: string): Promise<string | null> {
    if (typeof (this.client as unknown as { getdel?: (k: string) => Promise<string | null> }).getdel === 'function') {
      return (this.client as unknown as { getdel: (k: string) => Promise<string | null> }).getdel(key);
    }
    const res = await this.client.eval(RedisService.GETDEL_LUA, 1, key);
    return typeof res === 'string' ? res : null;
  }

  async getLockout(userId: string): Promise<number> {
    const key = `auth:lockout:${userId}`;
    const val = await this.client.get(key);
    return val ? parseInt(val, 10) : 0;
  }

  async clearLockout(userId: string): Promise<void> {
    const key = `auth:lockout:${userId}`;
    await this.client.del(key);
  }

  // ─── Token Denylist ─────────────────────────────────────────────────────────
  // Key: auth:denylist:{jti}
  async denylistToken(jti: string, ttlSeconds: number): Promise<void> {
    if (!jti || ttlSeconds <= 0) return;
    const key = `auth:denylist:${jti}`;
    await this.client.set(key, 'revoked', 'EX', ttlSeconds);
  }

  async isTokenDenylisted(jti: string): Promise<boolean> {
    if (!jti) return false;
    const key = `auth:denylist:${jti}`;
    const exists = await this.client.exists(key);
    return exists === 1;
  }

  // ─── Activity Tracking ──────────────────────────────────────────────────────
  // Key: auth:activity:{userId}
  async setActivity(userId: string, ttlSeconds = 3600): Promise<void> {
    const key = `auth:activity:${userId}`;
    const now = Math.floor(Date.now() / 1000);
    await this.client.set(key, now.toString(), 'EX', ttlSeconds);
  }

  async getActivity(userId: string): Promise<number | null> {
    const key = `auth:activity:${userId}`;
    const val = await this.client.get(key);
    return val ? parseInt(val, 10) : null;
  }

  async clearActivity(userId: string): Promise<void> {
    const key = `auth:activity:${userId}`;
    await this.client.del(key);
  }

  async isSessionExpired(userId: string, maxInactivitySeconds = 3600): Promise<boolean> {
    const lastActivity = await this.getActivity(userId);
    if (!lastActivity) {
      // Key expired or never set
      return true;
    }
    const now = Math.floor(Date.now() / 1000);
    return now - lastActivity > maxInactivitySeconds;
  }

  // ─── Role Invalidation ──────────────────────────────────────────────────────
  // Key: auth:invalidate:{userId} & PubSub 'auth:invalidate'
  async invalidateUserTokens(userId: string, ttlSeconds = 900): Promise<void> {
    const key = `auth:invalidate:${userId}`;
    const now = Math.floor(Date.now() / 1000);
    await this.client.set(key, now.toString(), 'EX', ttlSeconds);
    await this.client.publish(
      'auth:invalidate',
      JSON.stringify({ userId, timestamp: now }),
    );
  }

  async getUserInvalidationTime(userId: string): Promise<number | null> {
    const key = `auth:invalidate:${userId}`;
    const val = await this.client.get(key);
    return val ? parseInt(val, 10) : null;
  }

  async isTokenRevokedByRoleChange(userId: string, tokenIat?: number): Promise<boolean> {
    if (!tokenIat) return false;
    const invalidationTime = await this.getUserInvalidationTime(userId);
    if (!invalidationTime) return false;
    return tokenIat <= invalidationTime;
  }

  // ─── Generic Key-Value Helpers ──────────────────────────────────────────────
  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, mode?: 'EX', duration?: number): Promise<string | null> {
    if (mode === 'EX' && duration) {
      return this.client.set(key, value, 'EX', duration);
    }
    return this.client.set(key, value);
  }

  // ─── Workstream 2: Cache-Aside Helpers (Non-Sensitive Aggregates Only) ──────
  getCacheMetrics(): CacheMetricsSnapshot {
    const total = this.cacheHits + this.cacheMisses;
    return {
      hits: this.cacheHits,
      misses: this.cacheMisses,
      hitRate: total > 0 ? Math.round((this.cacheHits / total) * 10000) / 100 : 0,
    };
  }

  /**
   * Read-through cache-aside helper for non-sensitive aggregates only.
   * Enforces `wt:cache:*` namespace and bounded positive TTL (no immortal keys).
   */
  async getOrSetCache<T>(
    key: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    if (!key.startsWith('wt:cache:')) {
      throw new Error(`Cache key "${key}" must use the wt:cache:* namespace`);
    }
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new Error(`Cache key "${key}" must specify a bounded positive TTL`);
    }

    try {
      const cached = await this.client.get(key);
      if (cached !== null) {
        this.cacheHits++;
        this.logger.debug(`Cache HIT ${key}`);
        return JSON.parse(cached) as T;
      }
    } catch (err: any) {
      this.logger.debug(`Cache GET fallback for ${key}: ${err?.message || 'error'}`);
    }

    this.cacheMisses++;
    this.logger.debug(`Cache MISS ${key}`);
    const fresh = await loader();

    try {
      await this.client.set(key, JSON.stringify(fresh), 'EX', Math.floor(ttlSeconds));
    } catch (err: any) {
      this.logger.debug(`Cache SET skipped for ${key}: ${err?.message || 'error'}`);
    }

    return fresh;
  }

  async invalidateCache(...keys: string[]): Promise<void> {
    const validKeys = keys.filter((k) => k.startsWith('wt:cache:'));
    if (validKeys.length === 0) return;
    try {
      await this.client.del(...validKeys);
      this.logger.debug(`Cache INVALIDATE ${validKeys.join(', ')}`);
    } catch (err: any) {
      this.logger.debug(`Cache INVALIDATE skipped: ${err?.message || 'error'}`);
    }
  }

  async invalidateCachePrefix(prefix: string): Promise<void> {
    if (!prefix.startsWith('wt:cache:')) {
      throw new Error(`Cache prefix "${prefix}" must use the wt:cache:* namespace`);
    }
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.client.del(...keys);
          this.logger.debug(`Cache INVALIDATE prefix=${prefix} count=${keys.length}`);
        }
      } while (cursor !== '0');
    } catch (err: any) {
      this.logger.debug(`Cache prefix INVALIDATE skipped for ${prefix}: ${err?.message || 'error'}`);
    }
  }

  async del(key: string): Promise<number> {
    return this.client.del(key);
  }

  async exists(key: string): Promise<number> {
    return this.client.exists(key);
  }
}
