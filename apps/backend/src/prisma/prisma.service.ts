import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Normalizes a PostgreSQL connection string by appending Prisma connection pool
 * parameters (`connection_limit` and `pool_timeout`) if they are not already
 * present, while preserving all existing query parameters (e.g. `sslmode=require`).
 */
export function buildPooledDatabaseUrl(
  rawUrl: string,
  connectionLimit?: number,
  poolTimeoutSec?: number,
): string {
  if (!rawUrl || !rawUrl.trim()) {
    return rawUrl;
  }

  const envLimit = Number(process.env.PRISMA_CONNECTION_LIMIT);
  const envTimeout = Number(process.env.PRISMA_POOL_TIMEOUT);

  const resolvedLimit =
    connectionLimit !== undefined && Number.isFinite(connectionLimit) && connectionLimit > 0
      ? Math.floor(connectionLimit)
      : Number.isFinite(envLimit) && envLimit > 0
        ? Math.floor(envLimit)
        : 10;

  const resolvedTimeout =
    poolTimeoutSec !== undefined && Number.isFinite(poolTimeoutSec) && poolTimeoutSec > 0
      ? Math.floor(poolTimeoutSec)
      : Number.isFinite(envTimeout) && envTimeout > 0
        ? Math.floor(envTimeout)
        : 10;

  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('connection_limit')) {
      parsed.searchParams.set('connection_limit', String(resolvedLimit));
    }
    if (!parsed.searchParams.has('pool_timeout')) {
      parsed.searchParams.set('pool_timeout', String(resolvedTimeout));
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const isProd = process.env.NODE_ENV === 'production';
    const rawUrl = process.env.DATABASE_URL;
    const pooledUrl = rawUrl ? buildPooledDatabaseUrl(rawUrl) : undefined;

    super({
      ...(pooledUrl ? { datasources: { db: { url: pooledUrl } } } : {}),
      log: isProd
        ? [
            { emit: 'stdout', level: 'warn' },
            { emit: 'stdout', level: 'error' },
          ]
        : [
            { emit: 'event', level: 'query' },
            { emit: 'stdout', level: 'info' },
            { emit: 'stdout', level: 'warn' },
            { emit: 'stdout', level: 'error' },
          ],
    });

    if (!isProd) {
      const slowMs = Number(process.env.SLOW_QUERY_THRESHOLD_MS || 100);
      this.$on('query' as never, (e: { duration: number; query: string }) => {
        if (e.duration >= slowMs) {
          // Never log e.params to avoid leaking PII in logs
          this.logger.warn(`🐢 Slow query (${e.duration}ms): ${e.query}`);
        }
      });
    }
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('✅ Database connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Database disconnected');
  }

  /**
   * Soft-delete scope helper — always filter out deleted records.
   * Usage: prisma.client.findMany({ where: { ...prisma.softDeleteFilter() } })
   */
  softDeleteFilter(): { deletedAt: null } {
    return { deletedAt: null };
  }
}
