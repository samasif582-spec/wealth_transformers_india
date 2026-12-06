import { HttpStatus, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import * as fs from 'fs/promises';
import { HealthController, BullQueueLike } from './health.controller';
import { GracefulShutdownService } from '../common/lifecycle/graceful-shutdown.service';
import { WebhooksService } from '../webhooks/webhooks.service';

jest.mock('fs/promises', () => ({
  access: jest.fn(),
  statfs: jest.fn(),
}));

jest.mock('@sentry/node', () => ({
  close: jest.fn(),
}));

describe('B3 Deep Health Checks & B4 Graceful Shutdown', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('HealthController', () => {
    const createMockRes = () => {
      const res: any = { statusCode: 200 };
      res.status = jest.fn((code: number) => {
        res.statusCode = code;
        return res;
      });
      return res;
    };

    const createDeps = () => {
      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      } as any;

      const redis = {
        ping: jest.fn().mockResolvedValue(true),
        getCacheMetrics: jest.fn().mockReturnValue({ hits: 10, misses: 2, hitRate: 0.83 }),
      } as any;

      const config = {
        get: jest.fn((key: string) => {
          if (key === 'META_BASE_GRAPH_URL') return 'https://graph.facebook.com';
          if (key === 'META_GRAPH_API_VERSION') return 'v20.0';
          return undefined;
        }),
      } as any;

      const bullQueue: BullQueueLike = {
        getJobCounts: jest.fn().mockResolvedValue({
          waiting: 4,
          active: 2,
          delayed: 1,
          failed: 0,
        }),
        getJobs: jest.fn().mockResolvedValue([{ timestamp: Date.now() - 1500 }]),
        close: jest.fn().mockResolvedValue(undefined),
      };

      return { prisma, redis, config, bullQueue };
    };

    it('GET /health/live returns cheap liveness JSON without calling DB or Redis', () => {
      const { prisma, redis, config, bullQueue } = createDeps();
      const controller = new HealthController(prisma, redis, config, bullQueue);

      const res = controller.live();

      expect(res.status).toBe('ok');
      expect(typeof res.uptimeSec).toBe('number');
      expect(res.uptimeSec).toBeGreaterThanOrEqual(0);
      expect(typeof res.timestamp).toBe('string');
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(redis.ping).not.toHaveBeenCalled();
    });

    it('GET /health reports Postgres, Redis, BullMQ depth/oldestJobAgeMs, disk space, and 60s-cached Meta HEAD reachability with HTTP 200', async () => {
      const { prisma, redis, config, bullQueue } = createDeps();

      (fs.access as jest.Mock).mockResolvedValue(undefined);
      (fs.statfs as jest.Mock).mockResolvedValue({
        bsize: 4096,
        blocks: 1_000_000,
        bavail: 600_000,
      });

      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ status: 200 } as Response);

      const controller = new HealthController(prisma, redis, config, bullQueue);
      const res1 = createMockRes();

      const first = await controller.check(res1);

      expect(res1.status).toHaveBeenCalledWith(HttpStatus.OK);
      expect(first.status).toBe('ok');
      expect(first.database.status).toBe('ok');
      expect(typeof first.database.latencyMs).toBe('number');
      expect(first.redis).toEqual(expect.objectContaining({ status: 'ok', latencyMs: expect.any(Number) }));
      expect(first.bullmq).toEqual(
        expect.objectContaining({
          status: 'ok',
          latencyMs: expect.any(Number),
          depth: { waiting: 4, active: 2, delayed: 1, failed: 0 },
        }),
      );
      expect(first.bullmq.oldestJobAgeMs).toBeGreaterThanOrEqual(1400);
      expect(first.disk).toEqual(
        expect.objectContaining({
          status: 'ok',
          latencyMs: expect.any(Number),
          freeBytes: 600_000 * 4096,
          totalBytes: 1_000_000 * 4096,
          usedPct: 40,
        }),
      );
      expect(first.meta).toEqual(
        expect.objectContaining({
          status: 'ok',
          latencyMs: expect.any(Number),
          cached: false,
        }),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://graph.facebook.com/v20.0',
        expect.objectContaining({ method: 'HEAD' }),
      );

      // Second call within 60s should return cached Meta result without another fetch
      const res2 = createMockRes();
      const second = await controller.check(res2);
      expect(second.meta.cached).toBe(true);
      expect(second.meta.status).toBe('ok');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('GET /health returns HTTP 503 and status degraded when Postgres or Redis is down', async () => {
      const { prisma, redis, config, bullQueue } = createDeps();
      prisma.$queryRaw.mockRejectedValue(new Error('DB connection refused'));

      (fs.access as jest.Mock).mockResolvedValue(undefined);
      (fs.statfs as jest.Mock).mockResolvedValue({
        bsize: 4096,
        blocks: 1000,
        bavail: 500,
      });
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 200 } as Response);

      const controller = new HealthController(prisma, redis, config, bullQueue);
      const res = createMockRes();

      const body = await controller.check(res);

      expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
      expect(body.status).toBe('degraded');
      expect(body.database.status).toBe('error');
      expect(body.redis.status).toBe('ok');
    });

    it('GET /health returns HTTP 200 and status degraded when core is up but Meta is unreachable', async () => {
      const { prisma, redis, config, bullQueue } = createDeps();

      (fs.access as jest.Mock).mockResolvedValue(undefined);
      (fs.statfs as jest.Mock).mockResolvedValue({
        bsize: 4096,
        blocks: 1000,
        bavail: 500,
      });
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

      const controller = new HealthController(prisma, redis, config, bullQueue);
      const res = createMockRes();

      const body = await controller.check(res);

      expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
      expect(body.status).toBe('degraded');
      expect(body.meta.status).toBe('error');
      expect(body.meta.cached).toBe(false);
    });
  });

  describe('WebhooksService in-flight helpers', () => {
    it('tracks in-flight count and resolves waitForInFlight when drained', async () => {
      const webhooksService = new WebhooksService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      expect(webhooksService.getInFlightCount()).toBe(0);
      await expect(webhooksService.waitForInFlight(100)).resolves.toEqual({
        drained: true,
        remaining: 0,
      });

      await (webhooksService as any).acquireWebhookSlot();
      expect(webhooksService.getInFlightCount()).toBe(1);

      const drainPromise = webhooksService.waitForInFlight(1000);
      (webhooksService as any).releaseWebhookSlot();

      await expect(drainPromise).resolves.toEqual({
        drained: true,
        remaining: 0,
      });
      expect(webhooksService.getInFlightCount()).toBe(0);
    });
  });

  describe('GracefulShutdownService', () => {
    it('executes all 5 stages in order on SIGTERM without throwing', async () => {
      const order: string[] = [];

      const webhooksService = {
        waitForInFlight: jest.fn(async () => {
          order.push('webhooks');
          return { drained: true, remaining: 0 };
        }),
      } as any;

      const campaignWorker = {
        onModuleDestroy: jest.fn(async () => {
          order.push('campaignWorker');
        }),
      } as any;

      const redisService = {
        onModuleDestroy: jest.fn(async () => {
          order.push('redis');
        }),
      } as any;

      const chatEvents = {
        closeAll: jest.fn(() => {
          order.push('sse');
        }),
      } as any;

      const sentryCloseSpy = (Sentry.close as jest.Mock).mockImplementation(async () => {
        order.push('sentry');
        return true;
      });

      const logMessages: string[] = [];
      jest.spyOn(Logger.prototype, 'log').mockImplementation((msg: unknown) => {
        logMessages.push(String(msg));
      });

      const service = new GracefulShutdownService(
        webhooksService,
        campaignWorker,
        redisService,
        chatEvents,
      );

      await expect(service.onApplicationShutdown('SIGTERM')).resolves.toBeUndefined();

      expect(service.isShuttingDown()).toBe(true);
      expect(webhooksService.waitForInFlight).toHaveBeenCalledWith(5000);
      expect(campaignWorker.onModuleDestroy).toHaveBeenCalledTimes(1);
      expect(redisService.onModuleDestroy).toHaveBeenCalledTimes(1);
      expect(chatEvents.closeAll).toHaveBeenCalledTimes(1);
      expect(sentryCloseSpy).toHaveBeenCalledWith(2000);
      expect(order).toEqual(['webhooks', 'campaignWorker', 'redis', 'sse', 'sentry']);

      expect(logMessages.some((m) => m.includes('stop accepting new work'))).toBe(true);
      expect(logMessages.some((m) => m.includes('drain in-flight webhooks'))).toBe(true);
      expect(logMessages.some((m) => m.includes('close BullMQ queues/workers'))).toBe(true);
      expect(logMessages.some((m) => m.includes('close SSE connections'))).toBe(true);
      expect(logMessages.some((m) => m.includes('flush Sentry'))).toBe(true);
    });

    it('continues through all 5 stages without throwing even if individual stages fail', async () => {
      const webhooksService = {
        waitForInFlight: jest.fn().mockRejectedValue(new Error('drain error')),
      } as any;
      const campaignWorker = {
        onModuleDestroy: jest.fn().mockRejectedValue(new Error('worker error')),
      } as any;
      const redisService = {
        onModuleDestroy: jest.fn().mockRejectedValue(new Error('redis error')),
      } as any;
      const chatEvents = {
        closeAll: jest.fn(() => {
          throw new Error('sse error');
        }),
      } as any;
      const sentrySpy = (Sentry.close as jest.Mock).mockRejectedValue(
        new Error('sentry error'),
      );
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

      const service = new GracefulShutdownService(
        webhooksService,
        campaignWorker,
        redisService,
        chatEvents,
      );

      await expect(service.onApplicationShutdown('SIGTERM')).resolves.toBeUndefined();
      expect(webhooksService.waitForInFlight).toHaveBeenCalled();
      expect(campaignWorker.onModuleDestroy).toHaveBeenCalled();
      expect(redisService.onModuleDestroy).toHaveBeenCalled();
      expect(chatEvents.closeAll).toHaveBeenCalled();
      expect(sentrySpy).toHaveBeenCalledWith(2000);
    });
  });
});
