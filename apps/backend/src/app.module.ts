import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ClientsModule } from './clients/clients.module';
import { ConsentModule } from './consent/consent.module';
import { TemplatesModule } from './templates/templates.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AutomationModule } from './automation/automation.module';
import { AuditModule } from './audit/audit.module';
import { QueueModule } from './queue/queue.module';
import { QueueWorkerModule } from './queue/queue.worker.module';
import { SettingsModule } from './settings/settings.module';
import { HealthModule } from './health/health.module';
import { BillingModule } from './billing/billing.module';
import { ChatModule } from './chat/chat.module';
import { AdminModule } from './admin/admin.module';
import { CryptoModule } from './crypto/crypto.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { buildPinoHttpConfig } from './common/logging/pino-config';
import { runWithRequestContext } from './common/logging/request-context';

@Module({
  imports: [
    // ── Configuration (global) ──────────────────────────────────────────────
    ConfigModule.forRoot({
      isGlobal: true,
      expandVariables: true,
      envFilePath: ['.env.local', '.env'],
    }),

    // ── Structured logging (Pino) ───────────────────────────────────────────
    LoggerModule.forRootAsync({
      useFactory: () => buildPinoHttpConfig(),
    }),

    // ── Rate limiting ───────────────────────────────────────────────────────
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60000, // 1 minute
        limit: process.env['NODE_ENV'] === 'production' ? 100 : 1000,
      },
    ]),

    // ── Core infrastructure ─────────────────────────────────────────────────
    PrismaModule,
    RedisModule,
    CryptoModule,
    QueueModule,
    QueueWorkerModule,

    // ── Feature modules ─────────────────────────────────────────────────────
    AuthModule,
    UsersModule,
    ClientsModule,
    ConsentModule,
    TemplatesModule,
    CampaignsModule,
    WebhooksModule,
    AnalyticsModule,
    AutomationModule,
    AuditModule,
    SettingsModule,
    HealthModule,
    BillingModule,
    ChatModule,
    AdminModule,
  ],
  providers: [
    // Global throttler guard
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    // JWT auth guard (order: JWT → Roles → Permissions)
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // Role-based access guard
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    // Global exception filter
    {
      provide: APP_FILTER,
      useFactory: (): GlobalExceptionFilter => {
        const nodeEnv = process.env['NODE_ENV'] ?? 'development';
        return new GlobalExceptionFilter(nodeEnv);
      },
    },
    // Global audit interceptor
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((req: Request, _res: Response, next: NextFunction) => {
        const reqWithMeta = req as Request & {
          id?: string;
          __startTime?: number;
          user?: { id?: string; sub?: string };
        };
        reqWithMeta.__startTime = Date.now();
        const headerReqId = req.headers['x-request-id'];
        const reqId =
          (typeof reqWithMeta.id === 'string' && reqWithMeta.id.trim().length > 0
            ? reqWithMeta.id.trim()
            : undefined) ??
          (typeof headerReqId === 'string' && headerReqId.trim().length > 0
            ? headerReqId.trim()
            : undefined) ??
          randomUUID();
        if (!reqWithMeta.id) {
          reqWithMeta.id = reqId;
        }
        const userId = reqWithMeta.user?.id ?? reqWithMeta.user?.sub;
        runWithRequestContext({ reqId, userId }, () => next());
      })
      .forRoutes('*');
  }
}
