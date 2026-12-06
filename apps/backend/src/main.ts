import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import * as Sentry from '@sentry/node';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';

function getAppRelease(): string {
  if (process.env['npm_package_version']) {
    return process.env['npm_package_version'];
  }
  for (const relPath of ['../package.json', '../../package.json']) {
    try {
      const raw = fs.readFileSync(path.resolve(__dirname, relPath), 'utf8');
      const pkg = JSON.parse(raw) as { version?: string };
      if (pkg?.version) return pkg.version;
    } catch {
      // Try next relative path
    }
  }
  return 'unknown';
}

const VERCEL_PREVIEW_ORIGIN_REGEX = /^https:\/\/[a-z0-9-]+\.vercel\.app$/i;

/**
 * Pure helper to validate CORS origins against an explicit allowlist,
 * Vercel preview regex, and (in non-production only) exact localhost / 127.0.0.1 hostnames.
 */
export function isAllowedCorsOrigin(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string> | readonly string[],
  isProd: boolean,
): boolean {
  if (!origin) return true;

  const allowedSet = allowedOrigins instanceof Set ? allowedOrigins : new Set(allowedOrigins);
  if (allowedSet.has(origin)) {
    return true;
  }

  if (VERCEL_PREVIEW_ORIGIN_REGEX.test(origin)) {
    return true;
  }

  if (!isProd) {
    try {
      const { hostname, protocol } = new URL(origin);
      if (
        (protocol === 'http:' || protocol === 'https:') &&
        (hostname === 'localhost' || hostname === '127.0.0.1')
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

async function bootstrap(): Promise<void> {
  // Raw body needed for HMAC webhook signature verification
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    bodyParser: true,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));

  const config = app.get(ConfigService);
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const port = config.get<number>('PORT', 3000);
  const apiBaseUrl = config.get<string>('VITE_API_BASE_URL', 'http://localhost:5173');
  const sentryDsn =
    config.get<string>('SENTRY_DSN_BACKEND') ||
    config.get<string>('SENTRY_DSN') ||
    process.env['SENTRY_DSN_BACKEND'] ||
    process.env['SENTRY_DSN'];

  // ── Sentry error monitoring ────────────────────────────────────────────────
  if (sentryDsn) {
    Sentry.init({
      dsn: sentryDsn,
      environment: nodeEnv,
      release: getAppRelease(),
      tracesSampleRate: 0.1,
      beforeSend(event: any) {
        // Scrub PII from Sentry payloads
        const eventStr = JSON.stringify(event);
        const scrubbed = eventStr
          .replace(/\+?[0-9]{10,15}/g, '[PHONE_REDACTED]')
          .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_REDACTED]');
        return JSON.parse(scrubbed);
      },
    });
  }

  // ── Body limits ────────────────────────────────────────────────────────────
  app.use(
    json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as any).rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ limit: '2mb', extended: true }));

  // ── Security headers (Helmet) ──────────────────────────────────────────────
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          connectSrc: ["'self'", 'https://sentry.io'],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          ...(nodeEnv === 'production' ? { upgradeInsecureRequests: [] } : {}),
        },
      },
      hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
      },
      frameguard: { action: 'deny' },
      noSniff: true,
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      xssFilter: true,
    }),
  );

  // ── CORS ──────────────────────────────────────────────────────────────────
  const frontendUrl = config.get<string>('FRONTEND_URL', 'https://wealthtransformersindia.vercel.app');
  const isProd = nodeEnv === 'production';
  const allowedOrigins = new Set([frontendUrl, apiBaseUrl].filter(Boolean));

  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (isAllowedCorsOrigin(origin, allowedOrigins, isProd)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Internal-Api-Key'],
  });

  // ── Global API prefix ─────────────────────────────────────────────────────
  app.setGlobalPrefix('api/v1');

  // ── Global validation pipe ────────────────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // ── Global exception filter ───────────────────────────────────────────────
  app.useGlobalFilters(new GlobalExceptionFilter(nodeEnv));

  // ── Graceful shutdown ─────────────────────────────────────────────────────
  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');
  const server = app.getHttpServer();
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 61_000;
  console.warn(`🚀 Backend running on http://localhost:${port}/api/v1`);
  console.warn(`📋 Environment: ${nodeEnv}`);
}

process.on('unhandledRejection', (reason: unknown) => {
  console.error('Unhandled Promise Rejection (prevented crash):', reason);
});

process.on('uncaughtException', (err: Error) => {
  console.error('Uncaught Exception:', err);
});

if (process.env.NODE_ENV !== 'test' && !process.env.JEST_WORKER_ID) {
  void bootstrap();
}
