import { RedisLockService } from './redis-lock.service';
import { RedisService } from './redis.service';

interface StoredEntry {
  value: string;
  expiresAtMs: number | null;
}

/**
 * In-memory fake ioredis client supporting atomic SET NX PX, INCR, EXPIRE,
 * and the exact Lua compare-and-pexpire / compare-and-delete scripts used by RedisLockService.
 */
class FakeRedisClient {
  private store = new Map<string, StoredEntry>();
  public nowMs = 1_000_000;

  private pruneIfExpired(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAtMs !== null && this.nowMs >= entry.expiresAtMs) {
      this.store.delete(key);
    }
  }

  async set(
    key: string,
    value: string,
    pxFlag?: string,
    ttlMs?: number,
    nxFlag?: string,
  ): Promise<'OK' | null> {
    this.pruneIfExpired(key);
    if (nxFlag === 'NX' && this.store.has(key)) {
      return null;
    }
    const expiresAtMs = pxFlag === 'PX' && typeof ttlMs === 'number' ? this.nowMs + ttlMs : null;
    this.store.set(key, { value, expiresAtMs });
    return 'OK';
  }

  async incr(key: string): Promise<number> {
    this.pruneIfExpired(key);
    const current = this.store.get(key);
    const next = (current ? parseInt(current.value, 10) : 0) + 1;
    this.store.set(key, { value: String(next), expiresAtMs: current?.expiresAtMs ?? null });
    return next;
  }

  async expire(key: string, ttlSec: number): Promise<number> {
    this.pruneIfExpired(key);
    const current = this.store.get(key);
    if (!current) return 0;
    current.expiresAtMs = this.nowMs + ttlSec * 1000;
    return 1;
  }

  async eval(script: string, _numKeys: number, key: string, token: string, ttlArg?: string): Promise<number> {
    this.pruneIfExpired(key);
    const current = this.store.get(key);
    if (!current || current.value !== token) {
      return 0;
    }

    if (script.includes('PEXPIRE')) {
      const ttlMs = Number(ttlArg);
      current.expiresAtMs = this.nowMs + ttlMs;
      return 1;
    }

    if (script.includes('DEL')) {
      this.store.delete(key);
      return 1;
    }

    return 0;
  }

  peek(key: string): StoredEntry | undefined {
    this.pruneIfExpired(key);
    return this.store.get(key);
  }
}

describe('RedisLockService', () => {
  let fakeClient: FakeRedisClient;
  let service: RedisLockService;

  beforeEach(() => {
    fakeClient = new FakeRedisClient();
    const mockRedisService = {
      getClient: () => fakeClient,
    } as unknown as RedisService;
    service = new RedisLockService(mockRedisService);
  });

  it('(a) two concurrent contenders -> exactly 1 wins', async () => {
    const [resA, resB] = await Promise.all([
      service.acquire('n8n:daily-birthday-cycle', 30_000),
      service.acquire('n8n:daily-birthday-cycle', 30_000),
    ]);

    const winners = [resA, resB].filter((r) => r.acquired);
    const losers = [resA, resB].filter((r) => !r.acquired);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(winners[0].token).toBeDefined();
    expect(winners[0].fencingToken).toBe(1);
    expect(losers[0].token).toBeUndefined();
    expect(fakeClient.peek('wt:lock:n8n:daily-birthday-cycle')?.value).toBe(winners[0].token);
    expect(fakeClient.peek('wt:lock:fence:n8n:daily-birthday-cycle')?.expiresAtMs).not.toBeNull();
  });

  it('(b) expired-lock takeover works and increments fencing token', async () => {
    const first = await service.acquire('campaign:dispatch', 5_000);
    expect(first.acquired).toBe(true);
    expect(first.fencingToken).toBe(1);

    // Before expiry, a second contender cannot acquire
    fakeClient.nowMs += 4_000;
    const blocked = await service.acquire('campaign:dispatch', 5_000);
    expect(blocked.acquired).toBe(false);

    // Advance past TTL -> lock expires, second contender takes over
    fakeClient.nowMs += 1_500;
    const second = await service.acquire('campaign:dispatch', 5_000);
    expect(second.acquired).toBe(true);
    expect(second.token).toBeDefined();
    expect(second.token).not.toBe(first.token);
    expect(second.fencingToken).toBe(2);
  });

  it('(c) release-by-owner-only (wrong token cannot delete)', async () => {
    const owner = await service.acquire('webhook:sync', 10_000);
    expect(owner.acquired).toBe(true);

    // Wrong token cannot release
    const wrongRelease = await service.release('webhook:sync', 'wrong-token-uuid');
    expect(wrongRelease).toBe(false);
    expect(fakeClient.peek('wt:lock:webhook:sync')?.value).toBe(owner.token);

    // Correct owner token releases cleanly
    const ownerRelease = await service.release('webhook:sync', owner.token!);
    expect(ownerRelease).toBe(true);
    expect(fakeClient.peek('wt:lock:webhook:sync')).toBeUndefined();

    // Subsequent release returns false
    const duplicateRelease = await service.release('webhook:sync', owner.token!);
    expect(duplicateRelease).toBe(false);
  });

  it('renew extends TTL only for the active owner', async () => {
    const owner = await service.acquire('job:leader', 5_000);
    expect(owner.acquired).toBe(true);

    fakeClient.nowMs += 3_000;

    // Wrong token cannot renew
    expect(await service.renew('job:leader', 'intruder-token', 10_000)).toBe(false);

    // Owner renews for another 10_000ms
    expect(await service.renew('job:leader', owner.token!, 10_000)).toBe(true);

    // Advance 6_000ms (past original 5_000ms TTL, within renewed 10_000ms TTL)
    fakeClient.nowMs += 6_000;
    const contender = await service.acquire('job:leader', 5_000);
    expect(contender.acquired).toBe(false);
  });

  it('rejects invalid lock names or non-positive TTLs safely', async () => {
    expect(await service.acquire('', 5_000)).toEqual({ acquired: false });
    expect(await service.acquire('valid', 0)).toEqual({ acquired: false });
    expect(await service.acquire('valid', -100)).toEqual({ acquired: false });
    expect(await service.renew('valid', '', 5_000)).toBe(false);
    expect(await service.release('valid', '')).toBe(false);
  });
});
