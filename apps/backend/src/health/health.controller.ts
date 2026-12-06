import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  OnModuleDestroy,
  Optional,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { Response } from 'express';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Public } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';
import { CacheMetricsSnapshot, RedisService } from '../redis/redis.service';

export interface LivenessResponse {
  status: 'ok';
  uptimeSec: number;
  timestamp: string;
}

export interface PostgresCheckResult {
  status: 'ok' | 'error';
  latencyMs: number;
  latency_ms: number;
}

export interface RedisCheckResult {
  status: 'ok' | 'error';
  latencyMs: number;
}

export interface BullMqDepth {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

export interface BullMqCheckResult {
  status: 'ok' | 'error';
  latencyMs: number;
  depth: BullMqDepth;
  oldestJobAgeMs: number;
}

export interface DiskCheckResult {
  status: 'ok' | 'degraded' | 'error';
  latencyMs: number;
  freeBytes: number;
  totalBytes: number;
  usedPct: number;
}

export interface MetaCheckResult {
  status: 'ok' | 'error';
  latencyMs: number;
  cached: boolean;
}

export interface HealthResponse {
  service: string;
  version: string;
  status: 'ok' | 'degraded';
  database: PostgresCheckResult;
  redis: RedisCheckResult;
  bullmq: BullMqCheckResult;
  disk: DiskCheckResult;
  meta: MetaCheckResult;
  dispatchMode: string;
  n8nConfigured: boolean;
  cacheMetrics?: CacheMetricsSnapshot;
  timestamp: string;
}

export interface BullQueueLike {
  getJobCounts(
    ...types: Array<'waiting' | 'active' | 'delayed' | 'failed'>
  ): Promise<Record<string, number>>;
  getJobs(
    types: Array<'waiting' | 'active' | 'delayed' | 'failed'>,
    start?: number,
    end?: number,
    asc?: boolean,
  ): Promise<Array<{ timestamp?: number }>>;
  close?: () => Promise<void>;
}

const META_CACHE_TTL_MS = 60_000;
const CHECK_TIMEOUT_MS = 2_000;

@SkipThrottle()
@Controller('health')
export class HealthController implements OnModuleDestroy {
  private metaCache: { status: 'ok' | 'error'; latencyMs: number; checkedAt: number } | null = null;
  private ownedQueue: Queue | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly config?: ConfigService,
    @Optional() @Inject('HEALTH_BULL_QUEUE') private readonly injectedQueue?: BullQueueLike,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.ownedQueue) {
      await this.ownedQueue.close().catch(() => {});
      this.ownedQueue = null;
    }
  }

  @Public()
  @Get('live')
  @HttpCode(HttpStatus.OK)
  live(): LivenessResponse {
    return {
      status: 'ok',
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  @Public()
  @Get()
  async check(@Res({ passthrough: true }) res?: Response): Promise<HealthResponse> {
    const [database, redis, bullmq, disk, meta] = await Promise.all([
      this.checkPostgres(),
      this.checkRedis(),
      this.checkBullMq(),
      this.checkDisk(),
      this.checkMeta(),
    ]);

    const coreUp = database.status === 'ok' && redis.status === 'ok';
    const allOk =
      coreUp &&
      bullmq.status === 'ok' &&
      disk.status === 'ok' &&
      meta.status === 'ok';

    if (res) {
      res.status(coreUp ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    }

    const dispatchMode = (
      process.env.DISPATCH_MODE ||
      (process.env.NODE_ENV === 'production' ? 'live' : 'mock')
    ).toLowerCase();
    const n8nConfigured = Boolean(
      process.env.N8N_WEBHOOK_URL ||
        process.env.N8N_BASE_URL ||
        process.env.RENDER_N8N_SERVICE_ID,
    );

    return {
      service: 'wt-whatsapp-api',
      version: '1.0.0',
      status: allOk ? 'ok' : 'degraded',
      database,
      redis,
      bullmq,
      disk,
      meta,
      dispatchMode,
      n8nConfigured,
      ...(this.redis ? { cacheMetrics: this.redis.getCacheMetrics() } : {}),
      timestamp: new Date().toISOString(),
    };
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Check timed out')), timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async checkPostgres(): Promise<PostgresCheckResult> {
    const start = Date.now();
    let status: 'ok' | 'error' = 'ok';
    try {
      await this.withTimeout(this.prisma.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS);
    } catch {
      status = 'error';
    }
    const latencyMs = Date.now() - start;
    return { status, latencyMs, latency_ms: latencyMs };
  }

  private async checkRedis(): Promise<RedisCheckResult> {
    const start = Date.now();
    let status: 'ok' | 'error' = 'error';
    if (this.redis) {
      try {
        const ok = await this.withTimeout(this.redis.ping(), CHECK_TIMEOUT_MS);
        status = ok ? 'ok' : 'error';
      } catch {
        status = 'error';
      }
    }
    return { status, latencyMs: Date.now() - start };
  }

  private getBullQueue(): BullQueueLike | null {
    if (this.injectedQueue) return this.injectedQueue;
    if (this.ownedQueue) return this.ownedQueue;
    if (!this.config) return null;
    if (!process.env.REDIS_URL && !process.env.REDIS_PASSWORD) return null;
    this.ownedQueue = new Queue(QUEUE_NAMES.CAMPAIGN_MESSAGES, {
      connection: getRedisConnection(this.config),
    });
    return this.ownedQueue;
  }

  private async checkBullMq(): Promise<BullMqCheckResult> {
    const start = Date.now();
    const emptyDepth: BullMqDepth = { waiting: 0, active: 0, delayed: 0, failed: 0 };
    const queue = this.getBullQueue();
    if (!queue) {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        depth: emptyDepth,
        oldestJobAgeMs: 0,
      };
    }

    try {
      const [counts, oldestJobs] = await this.withTimeout(
        Promise.all([
          queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
          queue.getJobs(['waiting', 'delayed'], 0, 0, true),
        ]),
        CHECK_TIMEOUT_MS,
      );

      const depth: BullMqDepth = {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        delayed: counts.delayed ?? 0,
        failed: counts.failed ?? 0,
      };

      const oldestTs = oldestJobs?.[0]?.timestamp;
      const oldestJobAgeMs =
        typeof oldestTs === 'number' ? Math.max(0, Date.now() - oldestTs) : 0;

      return {
        status: 'ok',
        latencyMs: Date.now() - start,
        depth,
        oldestJobAgeMs,
      };
    } catch {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        depth: emptyDepth,
        oldestJobAgeMs: 0,
      };
    }
  }

  private async checkDisk(): Promise<DiskCheckResult> {
    const start = Date.now();
    const configuredDir =
      process.env.CHAT_STORAGE_DIR || path.resolve(process.cwd(), 'data', 'chats');

    try {
      let targetDir = configuredDir;
      try {
        await fs.access(targetDir);
      } catch {
        targetDir = process.cwd();
      }

      const stats = await fs.statfs(targetDir);
      const bsize = Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * bsize;
      const freeBytes = Number(stats.bavail) * bsize;
      const usedPct =
        totalBytes > 0
          ? Math.round(((totalBytes - freeBytes) / totalBytes) * 10000) / 100
          : 0;

      return {
        status: usedPct >= 95 ? 'degraded' : 'ok',
        latencyMs: Date.now() - start,
        freeBytes,
        totalBytes,
        usedPct,
      };
    } catch {
      return {
        status: 'error',
        latencyMs: Date.now() - start,
        freeBytes: 0,
        totalBytes: 0,
        usedPct: 0,
      };
    }
  }

  private async checkMeta(): Promise<MetaCheckResult> {
    const now = Date.now();
    if (this.metaCache && now - this.metaCache.checkedAt < META_CACHE_TTL_MS) {
      return {
        status: this.metaCache.status,
        latencyMs: this.metaCache.latencyMs,
        cached: true,
      };
    }

    const start = Date.now();
    const baseUrl =
      this.config?.get<string>('META_BASE_GRAPH_URL') ||
      process.env.META_BASE_GRAPH_URL ||
      'https://graph.facebook.com';
    const version =
      this.config?.get<string>('META_GRAPH_API_VERSION') ||
      process.env.META_GRAPH_API_VERSION ||
      'v20.0';
    const metaUrl = `${baseUrl.replace(/\/$/, '')}/${version}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    timer.unref?.();

    let status: 'ok' | 'error' = 'error';
    try {
      const response = await fetch(metaUrl, {
        method: 'HEAD',
        signal: controller.signal,
      });
      status = response.status < 500 ? 'ok' : 'error';
    } catch {
      status = 'error';
    } finally {
      clearTimeout(timer);
    }

    const latencyMs = Date.now() - start;
    this.metaCache = { status, latencyMs, checkedAt: Date.now() };
    return { status, latencyMs, cached: false };
  }
}
