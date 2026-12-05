import { ConfigService } from '@nestjs/config';
import { ConnectionOptions, DefaultJobOptions } from 'bullmq';

export const QUEUE_NAMES = {
  CAMPAIGN_MESSAGES: 'campaign-messages',
  WEBHOOK_PROCESSING: 'webhook-processing',
  CONSENT_DLQ: 'consent-dlq',
  TEMPLATE_STATUS_POLL: 'template-status-poll',
  TEMPLATE_QUALITY_SYNC: 'template-quality-sync',
  CLIENT_EXPORT: 'client-export',
  CAMPAIGN_REPORT_EXPORT: 'campaign-report-export',
  AUDIT_ARCHIVE: 'audit-archive',
  RETENTION_CLEANUP: 'retention-cleanup',
  DB_BACKUP: 'db-backup',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 5,
  backoff: {
    type: 'exponential',
    delay: 30000, // 30 seconds initial delay
  },
  removeOnComplete: { age: 86400 },   // Keep completed jobs for 24h
  removeOnFail: { age: 604800 },      // Keep failed jobs for 7d
};

/**
 * Returns true for private internal-network Redis hostnames (e.g. Render Key Value `red-*`
 * or Docker Compose service names without dots), where Render/Docker injects `redis://` over
 * an isolated private network. Public/external hosts (with dots) must use `rediss://`.
 */
export function isPrivateInternalRedisHost(hostname: string): boolean {
  if (!hostname) return false;
  return !hostname.includes('.') && hostname !== 'localhost';
}

export function getRedisConnection(config: ConfigService): ConnectionOptions {
  const isProd = config.get<string>('NODE_ENV') === 'production';
  const redisUrl = config.get<string>('REDIS_URL', 'redis://localhost:6379');
  let url: URL;
  try {
    url = new URL(redisUrl);
  } catch {
    if (isProd) {
      throw new Error('Invalid or missing REDIS_URL in production (fail-closed)');
    }
    return {
      host: 'localhost',
      port: 6379,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    };
  }

  if (isProd && url.protocol !== 'rediss:' && !isPrivateInternalRedisHost(url.hostname)) {
    throw new Error('REDIS_URL must use rediss:// (TLS) for external Redis hosts in production (fail-closed)');
  }

  return {
    host: url.hostname,
    port: parseInt(url.port || '6379', 10),
    password: url.password || config.get<string>('REDIS_PASSWORD'),
    tls: url.protocol === 'rediss:' ? { rejectUnauthorized: true } : undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}
