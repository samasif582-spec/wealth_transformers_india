import { ConfigService } from '@nestjs/config';
import { ConsentStatus, TemplateCategory, TemplateStatus } from '@prisma/client';
import { RedisService } from './redis.service';
import { ClientsService } from '../clients/clients.service';
import { TemplatesService } from '../templates/templates.service';
import { AnalyticsService } from '../analytics/analytics.service';

/**
 * In-memory Redis mock supporting get, set(EX), del, ttl, and scan for cache-aside tests.
 */
function createMockRedisClient() {
  const store = new Map<string, { value: string; ttl: number }>();
  return {
    store,
    get: jest.fn(async (key: string) => store.get(key)?.value ?? null),
    set: jest.fn(async (key: string, value: string, mode?: string, ttl?: number) => {
      store.set(key, { value, ttl: mode === 'EX' && typeof ttl === 'number' ? ttl : -1 });
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted++;
      }
      return deleted;
    }),
    ttl: jest.fn(async (key: string) => store.get(key)?.ttl ?? -2),
    scan: jest.fn(async (_cursor: string, _m: string, pattern: string) => {
      const prefix = pattern.replace(/\*$/, '');
      const matched = Array.from(store.keys()).filter((k) => k.startsWith(prefix));
      return ['0', matched];
    }),
    quit: jest.fn(async () => 'OK'),
  };
}

function makeRedisService() {
  const config = {
    get: (k: string, d?: any) => (k === 'REDIS_PASSWORD' ? 'test-pass' : d),
  } as ConfigService;
  const svc = new RedisService(config);
  const mockClient = createMockRedisClient();
  (svc as any).client = mockClient;
  return { svc, mockClient };
}

describe('Workstream 2 — Redis Cache-Aside (Non-Sensitive Aggregates)', () => {
  it('enforces wt:cache:* namespace and bounded positive TTL (no immortal keys)', async () => {
    const { svc } = makeRedisService();

    await expect(
      svc.getOrSetCache('clients:stats', 60, async () => ({ total: 1 })),
    ).rejects.toThrow(/wt:cache:/);

    await expect(
      svc.getOrSetCache('wt:cache:clients:stats', 0, async () => ({ total: 1 })),
    ).rejects.toThrow(/TTL/);
  });

  it('caches read-through miss with explicit TTL and records hit/miss metrics', async () => {
    const { svc, mockClient } = makeRedisService();
    let dbCalls = 0;
    const loader = async () => {
      dbCalls++;
      return { total: 42 };
    };

    const first = await svc.getOrSetCache('wt:cache:clients:stats', 60, loader);
    const second = await svc.getOrSetCache('wt:cache:clients:stats', 60, loader);

    expect(first).toEqual({ total: 42 });
    expect(second).toEqual({ total: 42 });
    expect(dbCalls).toBe(1);
    expect(await mockClient.ttl('wt:cache:clients:stats')).toBe(60);
    expect(svc.getCacheMetrics()).toEqual({ hits: 1, misses: 1, hitRate: 50 });
  });

  it('invalidates wt:cache:clients:stats on client write', async () => {
    const { svc, mockClient } = makeRedisService();
    const prisma: any = {
      client: {
        groupBy: jest
          .fn()
          .mockResolvedValueOnce([{ communicationConsent: ConsentStatus.OPTED_IN, _count: { _all: 10 } }])
          .mockResolvedValueOnce([{ categoryTier: 'HNI', _count: { _all: 10 } }])
          .mockResolvedValueOnce([{ communicationConsent: ConsentStatus.OPTED_IN, _count: { _all: 11 } }])
          .mockResolvedValueOnce([{ categoryTier: 'HNI', _count: { _all: 11 } }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const clientsSvc = new ClientsService(
      prisma,
      svc,
      {} as any,
      {} as any,
      { get: () => undefined } as any,
      {} as any,
      {} as any,
    );

    const s1 = await clientsSvc.getStats();
    expect(s1.total).toBe(10);
    expect(await mockClient.ttl('wt:cache:clients:stats')).toBe(60);

    await clientsSvc.bulkDelete(['client-1']);
    expect(await mockClient.ttl('wt:cache:clients:stats')).toBe(-2);

    const s2 = await clientsSvc.getStats();
    expect(s2.total).toBe(11);
  });

  it('invalidates wt:cache:templates:counts on template mutation', async () => {
    const { svc, mockClient } = makeRedisService();
    const prisma: any = {
      messageTemplate: {
        groupBy: jest
          .fn()
          .mockResolvedValueOnce([{ status: TemplateStatus.APPROVED, _count: { _all: 3 } }])
          .mockResolvedValueOnce([{ category: TemplateCategory.MARKETING, _count: { _all: 3 } }])
          .mockResolvedValueOnce([{ status: TemplateStatus.APPROVED, _count: { _all: 2 } }])
          .mockResolvedValueOnce([{ category: TemplateCategory.MARKETING, _count: { _all: 2 } }]),
        findFirst: jest.fn().mockResolvedValue({ id: 't1', name: 'diwali', versions: [] }),
        update: jest.fn().mockResolvedValue({ id: 't1' }),
      },
    };
    const templatesSvc = new TemplatesService(prisma, {} as any, svc);

    const c1 = await templatesSvc.getStatusCounts();
    expect(c1.byStatus[0].count).toBe(3);
    expect(await mockClient.ttl('wt:cache:templates:counts')).toBe(120);

    await templatesSvc.archive('t1');
    expect(await mockClient.ttl('wt:cache:templates:counts')).toBe(-2);

    const c2 = await templatesSvc.getStatusCounts();
    expect(c2.byStatus[0].count).toBe(2);
  });

  it('invalidates wt:cache:analytics:* on retryFailedLog and sets TTLs on queue/timeseries', async () => {
    const { svc, mockClient } = makeRedisService();
    const prisma: any = {
      messageLog: {
        groupBy: jest.fn().mockResolvedValue([{ deliveryStatus: 'SENT', _count: 5 }]),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({ id: 'log-1' }),
        update: jest.fn().mockResolvedValue({ id: 'log-1', deliveryStatus: 'QUEUED' }),
      },
      webhookEvent: {
        groupBy: jest.fn().mockResolvedValue([{ processingStatus: 'PROCESSED', _count: 4 }]),
      },
    };
    const analyticsSvc = new AnalyticsService(prisma, svc);

    await analyticsSvc.getQueueStats();
    await analyticsSvc.getTimeSeries(new Date('2026-12-01T00:00:00Z'), 7);

    expect(await mockClient.ttl('wt:cache:analytics:queue-stats')).toBe(15);
    expect(await mockClient.ttl('wt:cache:analytics:timeseries:7:all')).toBe(30);

    await analyticsSvc.retryFailedLog('log-1');
    expect(await mockClient.ttl('wt:cache:analytics:queue-stats')).toBe(-2);
    expect(await mockClient.ttl('wt:cache:analytics:timeseries:7:all')).toBe(-2);
  });

  it('handles concurrent read-while-invalidating safely without errors', async () => {
    const { svc } = makeRedisService();
    let version = 1;
    const ops: Array<Promise<unknown>> = [];

    for (let i = 0; i < 40; i++) {
      ops.push(
        svc.getOrSetCache('wt:cache:analytics:queue-stats', 15, async () => ({
          version,
          sent: 100 + version,
        })),
      );
      if (i % 5 === 0) {
        ops.push(
          (async () => {
            version++;
            await svc.invalidateCache('wt:cache:analytics:queue-stats');
          })(),
        );
      }
    }

    const results = await Promise.all(ops);
    expect(results.length).toBe(48);
  });
});
