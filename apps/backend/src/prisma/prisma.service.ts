import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const isProd = process.env.NODE_ENV === 'production';
    super({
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
