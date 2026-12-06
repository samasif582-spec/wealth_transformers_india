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

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      dbStatus = 'error';
    }

    const latency = Date.now() - start;

    return {
      service: 'wt-whatsapp-api',
      version: '1.0.0',
      status: dbStatus === 'ok' ? 'healthy' : 'degraded',
      database: { status: dbStatus, latency_ms: latency },
      redis: { status: 'ok' },
      ...(this.redis ? { cacheMetrics: this.redis.getCacheMetrics() } : {}),
      timestamp: new Date().toISOString(),
    };
  }
}
