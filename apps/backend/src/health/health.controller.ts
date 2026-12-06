import { Controller, Get, HttpCode, HttpStatus, Optional } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { CacheMetricsSnapshot, RedisService } from '../redis/redis.service';

interface HealthResponse {
  service: string;
  version: string;
  status: 'healthy' | 'degraded';
  database: { status: 'ok' | 'error'; latency_ms: number };
  redis: { status: 'ok' | 'error' };
  dispatchMode: string;
  n8nConfigured: boolean;
  cacheMetrics?: CacheMetricsSnapshot;
  timestamp: string;
}

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  @Public()
  @Get()
  @HttpCode(HttpStatus.OK)
  async check(): Promise<HealthResponse> {
    const start = Date.now();
    let dbStatus: 'ok' | 'error' = 'ok';
    let redisStatus: 'ok' | 'error' = 'error';

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      dbStatus = 'error';
    }

    const latency = Date.now() - start;

    if (this.redis) {
      try {
        const ok = await Promise.race([
          this.redis.ping(),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
        ]);
        redisStatus = ok ? 'ok' : 'error';
      } catch {
        redisStatus = 'error';
      }
    }

    const dispatchMode = (process.env.DISPATCH_MODE || (process.env.NODE_ENV === 'production' ? 'live' : 'mock')).toLowerCase();
    const n8nConfigured = Boolean(process.env.N8N_WEBHOOK_URL || process.env.N8N_BASE_URL || process.env.RENDER_N8N_SERVICE_ID);

    return {
      service: 'wt-whatsapp-api',
      version: '1.0.0',
      status: dbStatus === 'ok' && redisStatus === 'ok' ? 'healthy' : 'degraded',
      database: { status: dbStatus, latency_ms: latency },
      redis: { status: redisStatus },
      dispatchMode,
      n8nConfigured,
      ...(this.redis ? { cacheMetrics: this.redis.getCacheMetrics() } : {}),
      timestamp: new Date().toISOString(),
    };
  }
}
