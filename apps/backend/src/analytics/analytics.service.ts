import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';

/**
 * Formats a list of message logs into Recharts-compatible daily time-series data.
 */
export function buildRechartsTimeSeries(
  logs: Array<{ dispatchedAt: Date; deliveryStatus: string; costInr?: any }>,
  startDate: Date,
  daysCount = 7,
): Array<{
  date: string;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  costInr: number;
  deliveryRate: number;
  readRate: number;
}> {
  const map = new Map<string, { sent: number; delivered: number; read: number; failed: number; costInr: number }>();

  // Initialize continuous daily intervals
  for (let i = 0; i < daysCount; i++) {
    const d = new Date(startDate.getTime() + i * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    map.set(key, { sent: 0, delivered: 0, read: 0, failed: 0, costInr: 0 });
  }

  // Populate from logs
  for (const log of logs) {
    if (!log.dispatchedAt) continue;
    const key = (typeof log.dispatchedAt === 'string' ? new Date(log.dispatchedAt) : log.dispatchedAt)
      .toISOString()
      .slice(0, 10);
    if (map.has(key)) {
      const entry = map.get(key)!;
      if (log.deliveryStatus === 'SENT' || log.deliveryStatus === 'DELIVERED' || log.deliveryStatus === 'READ') {
        entry.sent++;
      }
      if (log.deliveryStatus === 'DELIVERED' || log.deliveryStatus === 'READ') {
        entry.delivered++;
      }
      if (log.deliveryStatus === 'READ') {
        entry.read++;
      }
      if (log.deliveryStatus === 'FAILED' || log.deliveryStatus === 'UNDELIVERABLE') {
        entry.failed++;
      }
      if (log.costInr) {
        entry.costInr += Number(log.costInr);
      }
    }
  }

  return Array.from(map.entries()).map(([date, counts]) => {
    const totalSent = counts.sent;
    const deliveryRate = totalSent > 0 ? Math.round((counts.delivered / totalSent) * 10000) / 100 : 0;
    const readRate = totalSent > 0 ? Math.round((counts.read / totalSent) * 10000) / 100 : 0;
    return {
      date,
      ...counts,
      costInr: Math.round(counts.costInr * 100) / 100,
      deliveryRate,
      readRate,
    };
  });
}

/**
 * Generates an RFC 4180 compliant CSV string from campaign summary rows.
 */
export function generateCampaignsCsv(rows: Array<{
  campaignId: string;
  campaignName: string;
  campaignType: string;
  status: string;
  totalRecipients: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  failedCount: number;
  totalCostInr: number;
}>): string {
  const headers = [
    'Campaign ID',
    'Campaign Name',
    'Type',
    'Status',
    'Total Recipients',
    'Sent',
    'Delivered',
    'Read',
    'Failed',
    'Total Cost (INR)',
  ];

  const escapeField = (val: any): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        escapeField(r.campaignId),
        escapeField(r.campaignName),
        escapeField(r.campaignType),
        escapeField(r.status),
        escapeField(r.totalRecipients),
        escapeField(r.sentCount),
        escapeField(r.deliveredCount),
        escapeField(r.readCount),
        escapeField(r.failedCount),
        escapeField(Number(r.totalCostInr).toFixed(2)),
      ].join(','),
    );
  }
  return lines.join('\r\n');
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * Non-sensitive daily delivery & cost aggregates (ZERO PII).
   * Cache key: wt:cache:analytics:timeseries:<daysCount>:<campaignId|'all'> | TTL: 30s
   * Invalidated on: retryFailedLog, retryAllFailedLogs, CampaignWorker dispatch, WebhooksService status transitions.
   */
  async getTimeSeries(startDate: Date, daysCount = 7, campaignId?: string) {
    const cacheKey = `wt:cache:analytics:timeseries:${daysCount}:${campaignId || 'all'}`;
    const loader = async () => {
      const where: any = { dispatchedAt: { gte: startDate } };
      if (campaignId) where.campaignId = campaignId;

      const logs = await this.prisma.messageLog.findMany({
        where,
        select: { dispatchedAt: true, deliveryStatus: true, costInr: true },
      });

      return buildRechartsTimeSeries(logs as any, startDate, daysCount);
    };

    if (!this.redis) {
      return loader();
    }
    return this.redis.getOrSetCache(cacheKey, 30, loader);
  }

  async exportCampaignCsv(campaignId: string): Promise<string> {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
    });

    if (!campaign) {
      throw new NotFoundException(`Campaign ${campaignId} not found`);
    }

    const [totalRecipients, sentCount, deliveredCount, readCount, failedCount, costAgg] = await Promise.all([
      this.prisma.campaignRecipient.count({ where: { campaignId } }),
      this.prisma.messageLog.count({
        where: { campaignId, deliveryStatus: { in: ['SENT', 'DELIVERED', 'READ'] } },
      }),
      this.prisma.messageLog.count({
        where: { campaignId, deliveryStatus: { in: ['DELIVERED', 'READ'] } },
      }),
      this.prisma.messageLog.count({
        where: { campaignId, deliveryStatus: 'READ' },
      }),
      this.prisma.messageLog.count({
        where: { campaignId, deliveryStatus: { in: ['FAILED', 'UNDELIVERABLE'] } },
      }),
      this.prisma.messageLog.aggregate({
        where: { campaignId },
        _sum: { costInr: true },
      }),
    ]);

    return generateCampaignsCsv([
      {
        campaignId: campaign.id,
        campaignName: campaign.name,
        campaignType: campaign.campaignType,
        status: campaign.status,
        totalRecipients: totalRecipients || campaign.resolvedRecipientCount || 0,
        sentCount,
        deliveredCount,
        readCount,
        failedCount,
        totalCostInr: Number(costAgg._sum.costInr || campaign.actualCostInr || 0),
      },
    ]);
  }

  async getFailedLogs() {
    return this.prisma.messageLog.findMany({
      where: { deliveryStatus: { in: ['FAILED', 'UNDELIVERABLE'] } },
      take: 50,
      orderBy: { createdAt: 'desc' },
      include: {
        client: { select: { id: true, fullName: true, whatsappNumber: true } },
        campaign: { select: { id: true, name: true } },
      },
    });
  }

  /**
   * Non-sensitive queue & webhook processing status counts (ZERO PII).
   * Cache key: wt:cache:analytics:queue-stats | TTL: 15s
   * Invalidated on: retryFailedLog, retryAllFailedLogs, CampaignWorker dispatch, WebhooksService status transitions.
   */
  async getQueueStats() {
    const loader = async () => {
      const [statusGroups, webhookGroups] = await Promise.all([
        this.prisma.messageLog.groupBy({
          by: ['deliveryStatus'],
          _count: true,
        }),
        this.prisma.webhookEvent.groupBy({
          by: ['processingStatus'],
          _count: true,
        }),
      ]);

      const messageStatusMap: Record<string, number> = {
        QUEUED: 0,
        SENT: 0,
        DELIVERED: 0,
        READ: 0,
        FAILED: 0,
        UNDELIVERABLE: 0,
      };
      statusGroups.forEach((g) => {
        messageStatusMap[g.deliveryStatus] = g._count;
      });

      const webhookStatusMap: Record<string, number> = {
        PENDING: 0,
        PROCESSED: 0,
        FAILED: 0,
      };
      webhookGroups.forEach((g) => {
        webhookStatusMap[g.processingStatus] = g._count;
      });

      return {
        messages: messageStatusMap,
        webhooks: webhookStatusMap,
      };
    };

    if (!this.redis) {
      return loader();
    }
    return this.redis.getOrSetCache('wt:cache:analytics:queue-stats', 15, loader);
  }

  async retryFailedLog(id: string) {
    const log = await this.prisma.messageLog.findUnique({
      where: { id },
      include: {
        client: { select: { id: true, fullName: true, whatsappNumber: true } },
      },
    });
    if (!log) throw new NotFoundException(`Message log ${id} not found`);

    const updated = await this.prisma.messageLog.update({
      where: { id },
      data: {
        deliveryStatus: 'QUEUED',
        errorMessage: null,
        errorCode: null,
        retryCount: { increment: 1 },
      },
    });

    await this.enqueueRetryJobs([
      {
        logId: updated.id,
        retryCount: updated.retryCount,
        campaignId: updated.campaignId,
        clientId: updated.clientId,
        phone: log.client?.whatsappNumber || '',
        clientName: log.client?.fullName || '',
        templateId: updated.templateId,
        idempotencyKey: updated.idempotencyKey,
      },
    ]);

    await this.redis?.invalidateCachePrefix('wt:cache:analytics:');
    return updated;
  }

  async retryAllFailedLogs() {
    const failedLogs = await this.prisma.messageLog.findMany({
      where: { deliveryStatus: { in: ['FAILED', 'UNDELIVERABLE'] } },
      include: {
        client: { select: { id: true, fullName: true, whatsappNumber: true } },
      },
    });

    if (failedLogs.length === 0) {
      return { count: 0 };
    }

    const res = await this.prisma.messageLog.updateMany({
      where: { id: { in: failedLogs.map((l) => l.id) } },
      data: {
        deliveryStatus: 'QUEUED',
        errorMessage: null,
        errorCode: null,
        retryCount: { increment: 1 },
      },
    });

    await this.enqueueRetryJobs(
      failedLogs.map((log) => ({
        logId: log.id,
        retryCount: log.retryCount + 1,
        campaignId: log.campaignId,
        clientId: log.clientId,
        phone: log.client?.whatsappNumber || '',
        clientName: log.client?.fullName || '',
        templateId: log.templateId,
        idempotencyKey: log.idempotencyKey,
      })),
    );

    await this.redis?.invalidateCachePrefix('wt:cache:analytics:');
    return res;
  }

  private async enqueueRetryJobs(
    jobs: Array<{
      logId: string;
      retryCount: number;
      campaignId: string | null;
      clientId: string;
      phone: string;
      clientName: string;
      templateId: string;
      idempotencyKey: string;
    }>,
  ): Promise<void> {
    if (jobs.length === 0) return;
    if (!this.config) return;
    if (!process.env.REDIS_URL && !process.env.REDIS_PASSWORD) return;

    const queue = new Queue(QUEUE_NAMES.CAMPAIGN_MESSAGES, {
      connection: getRedisConnection(this.config),
    });
    try {
      const CHUNK = 500;
      for (let i = 0; i < jobs.length; i += CHUNK) {
        const chunk = jobs.slice(i, i + CHUNK);
        await queue.addBulk(
          chunk.map((j) => ({
            name: 'send-message',
            data: {
              campaignId: j.campaignId,
              clientId: j.clientId,
              phone: j.phone,
              clientName: j.clientName,
              templateId: j.templateId,
              idempotencyKey: j.idempotencyKey,
            },
            opts: {
              jobId: `retry:${j.logId}:${j.retryCount}`,
              attempts: 5,
              backoff: { type: 'exponential', delay: 30000 },
            },
          })),
        );
      }
    } finally {
      await queue.close().catch(() => {});
    }
  }
}
