import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  NotFoundException,
  BadRequestException,
  Logger,
  Inject,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Public } from '../common/decorators/public.decorator';
import { InternalApiKeyGuard } from '../common/guards/internal-api-key.guard';
import { PrismaService } from '../prisma/prisma.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import { ConsentService } from '../consent/consent.service';
import { AuditService } from '../audit/audit.service';
import { RedisService } from '../redis/redis.service';
import {
  CampaignStatus,
  CampaignType,
  ConsentStatus,
  DeliveryStatus,
  TemplateCategory,
  TemplateStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';
import { SettingsService } from '../settings/settings.service';
import * as crypto from 'crypto';

/**
 * Returns month and day in Asia/Kolkata timezone as "MM-DD".
 */
export function getISTDateMMDD(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${month}-${day}`;
}

/**
 * Returns current calendar year in Asia/Kolkata timezone (e.g. 2026).
 */
export function getISTYear(date: Date = new Date()): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
  });
  return parseInt(formatter.format(date), 10);
}

/**
 * Returns full date in Asia/Kolkata timezone as "YYYY-MM-DD".
 */
export function getISTDateString(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

@Public()
@UseGuards(InternalApiKeyGuard)
@Controller('internal')
export class InternalAutomationController {
  private readonly logger = new Logger(InternalAutomationController.name);
  private campaignQueue?: Queue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly campaignsService: CampaignsService,
    private readonly consentService: ConsentService,
    private readonly auditService: AuditService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    @Optional() @Inject('QUEUE_CONFIG') private readonly injectedQueueConfig?: any,
    @Optional() @Inject('CAMPAIGN_QUEUE') private readonly injectedQueue?: Queue,
    @Optional() private readonly settingsService?: SettingsService,
  ) {
    if (this.injectedQueue) {
      this.campaignQueue = this.injectedQueue;
    } else {
      try {
        const conn = this.injectedQueueConfig || getRedisConnection(this.config);
        this.campaignQueue = new Queue(QUEUE_NAMES.CAMPAIGN_MESSAGES, { connection: conn });
      } catch (err: any) {
        this.logger.warn(`Could not initialize campaign queue in InternalAutomationController: ${err.message}`);
      }
    }
  }

  /**
   * Returns clients whose date of birth matches today (or specified MM-DD) in Asia/Kolkata timezone.
   * Strictly enforces Property P1 (communication_consent = OPTED_IN) and Property P5 (deleted_at IS NULL).
   */
  @Get('automation/birthday-clients')
  async getBirthdayClients(@Query('date') date?: string) {
    const targetDate = date || getISTDateMMDD();
    if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(targetDate)) {
      throw new BadRequestException('Invalid date format: expected MM-DD');
    }
    const [monthStr, dayStr] = targetDate.split('-');
    const month = parseInt(monthStr, 10);
    const day = parseInt(dayStr, 10);

    const clients = await this.prisma.$queryRaw<
      Array<{ id: string; full_name: string; whatsapp_number: string; preferred_language: string }>
    >`
      SELECT id, full_name, whatsapp_number, preferred_language
      FROM clients
      WHERE date_of_birth IS NOT NULL
        AND EXTRACT(MONTH FROM date_of_birth)::int = ${month}
        AND EXTRACT(DAY FROM date_of_birth)::int = ${day}
        AND communication_consent = 'OPTED_IN'
        AND deleted_at IS NULL
        AND account_status = 'ACTIVE'
    `;

    return {
      date: targetDate,
      timezone: 'Asia/Kolkata',
      count: clients.length,
      clients,
    };
  }

  /**
   * Returns clients whose wedding anniversary matches today (or specified MM-DD) in Asia/Kolkata timezone.
   * Strictly enforces Property P1 & P5.
   */
  @Get('automation/anniversary-clients')
  async getAnniversaryClients(@Query('date') date?: string) {
    const targetDate = date || getISTDateMMDD();
    return {
      date: targetDate,
      timezone: 'Asia/Kolkata',
      count: 0,
      clients: [],
      note: 'Anniversary automation decommissioned in favor of Birthday & Festival workflows.',
    };
  }

  /**
   * Returns festival campaigns scheduled for today within Asia/Kolkata calendar day boundaries.
   * Called by n8n Workflow 03 (03-festival-dispatch.json).
   */
  @Get('automation/festival-scheduled-today')
  async getFestivalScheduledToday(@Query('date') dateQuery?: string) {
    const dateStr = dateQuery || getISTDateString();

    // Calculate start and end of calendar day in Asia/Kolkata converted to UTC
    const startOfDayUTC = new Date(`${dateStr}T00:00:00+05:30`);
    const endOfDayUTC = new Date(`${dateStr}T23:59:59.999+05:30`);

    const campaigns = await this.prisma.campaign.findMany({
      where: {
        campaignType: CampaignType.FESTIVAL,
        status: { in: [CampaignStatus.APPROVED, CampaignStatus.SCHEDULED] },
        dispatchedAt: null, // Only campaigns not yet executed
        scheduledAt: {
          gte: startOfDayUTC,
          lte: endOfDayUTC,
        },
      },
      select: {
        id: true,
        name: true,
        templateId: true,
        scheduledAt: true,
        resolvedRecipientCount: true,
      },
      orderBy: { scheduledAt: 'asc' },
    });

    this.logger.log(
      `Festival check for ${dateStr} (Asia/Kolkata): Found ${campaigns.length} eligible campaigns`,
    );

    return {
      date: dateStr,
      timezone: 'Asia/Kolkata',
      count: campaigns.length,
      campaigns,
    };
  }

  /**
   * Batch enqueues automated messages into the BullMQ pipeline with annual deduplication.
   * Resolves system approved templates, validates consent, creates MessageLog records,
   * and pushes to BullMQ with deterministic idempotency keys.
   */
  @Post('campaigns/batch-enqueue')
  @HttpCode(HttpStatus.OK)
  async batchEnqueue(
    @Body()
    body: {
      type: string;
      items?: any[];
      clients?: any[];
    },
  ) {
    const rawType = (body.type || '').toUpperCase();
    if (rawType !== 'BIRTHDAY' && rawType !== 'FESTIVAL') {
      throw new BadRequestException(
        `Invalid automation type: "${body.type}". Supported types: BIRTHDAY, FESTIVAL.`,
      );
    }

    // 1. Flatten and normalize client entries from various n8n payload forms
    const normalizedClients: Array<{
      id: string;
      fullName: string;
      whatsappNumber: string;
    }> = [];

    const sourceList = body.items || body.clients || [];
    for (const entry of sourceList) {
      if (!entry) continue;

      // Case A: Entry contains a nested 'clients' array (from HTTP response nodes)
      if (Array.isArray(entry.clients)) {
        for (const sub of entry.clients) {
          if (sub && (sub.id || sub.clientId)) {
            normalizedClients.push({
              id: sub.id || sub.clientId,
              fullName: sub.full_name || sub.fullName || 'Valued Client',
              whatsappNumber: sub.whatsapp_number || sub.whatsappNumber || '',
            });
          }
        }
      }
      // Case B: Entry is directly a client object
      else if (entry.id || entry.clientId) {
        normalizedClients.push({
          id: entry.id || entry.clientId,
          fullName: entry.full_name || entry.fullName || 'Valued Client',
          whatsappNumber: entry.whatsapp_number || entry.whatsappNumber || '',
        });
      }
    }

    // Deduplicate incoming client list by ID
    const uniqueClientsMap = new Map<string, { id: string; fullName: string; whatsappNumber: string }>();
    for (const c of normalizedClients) {
      if (!uniqueClientsMap.has(c.id)) {
        uniqueClientsMap.set(c.id, c);
      }
    }
    const clientsToProcess = Array.from(uniqueClientsMap.values());

    this.logger.log(
      `📥 Batch enqueue: ${rawType} wishes for ${clientsToProcess.length} clients`,
    );

    // 2. Resolve System Approved Template
    let template: any = null;
    if (rawType === 'BIRTHDAY') {
      template = await this.prisma.messageTemplate.findFirst({
        where: {
          OR: [
            { name: 'daily_birthday_wishes_v1' },
            { name: 'birthday_vip_wishes_v1' },
            { name: { contains: 'birthday', mode: 'insensitive' } },
          ],
          status: TemplateStatus.APPROVED,
        },
        include: {
          versions: {
            where: { status: TemplateStatus.APPROVED },
            orderBy: { versionNumber: 'desc' },
            take: 1,
          },
        },
      });
    } else if (rawType === 'FESTIVAL') {
      template = await this.prisma.messageTemplate.findFirst({
        where: {
          OR: [
            { name: 'diwali_special_greeting_v1' },
            { name: 'wealth_trade_diwali_2024' },
            { name: { contains: 'festival', mode: 'insensitive' } },
            { category: TemplateCategory.MARKETING },
          ],
          status: TemplateStatus.APPROVED,
        },
        include: {
          versions: {
            where: { status: TemplateStatus.APPROVED },
            orderBy: { versionNumber: 'desc' },
            take: 1,
          },
        },
      });
    }

    // Fallback if named template isn't seeded yet
    if (!template) {
      template = await this.prisma.messageTemplate.findFirst({
        where: {
          status: TemplateStatus.APPROVED,
        },
        include: {
          versions: {
            where: { status: TemplateStatus.APPROVED },
            orderBy: { versionNumber: 'desc' },
            take: 1,
          },
        },
      });
    }

    if (!template) {
      throw new BadRequestException(
        `No approved ${rawType} message template found in database.`,
      );
    }

    const currentYear = getISTYear();
    let enqueuedCount = 0;
    let skippedCount = 0;
    let rejectedCount = 0;

    // 3. Batch-preload clients, Redis suppression, and annual idempotency keys
    const clientIds = clientsToProcess.map((c) => c.id);
    const dbClients = await this.prisma.client.findMany({
      where: { id: { in: clientIds } },
    });
    const dbClientMap = new Map(dbClients.map((dc) => [dc.id, dc]));

    const suppressedByIdKeys = clientsToProcess.map((c) => `consent:suppressed:${c.id}`);
    const suppressedPhoneKeys = clientsToProcess.map((c) => {
      const dbClient = dbClientMap.get(c.id);
      const phone = dbClient?.whatsappNumber || c.whatsappNumber;
      return `suppression:${phone}`;
    });
    const allSuppressionVals = await this.redis.mget([
      ...suppressedByIdKeys,
      ...suppressedPhoneKeys,
    ]);

    const candidateEntries: Array<{
      client: { id: string; fullName: string; whatsappNumber: string };
      dbClient: any;
      phone: string;
      idempotencyKey: string;
    }> = [];

    for (let idx = 0; idx < clientsToProcess.length; idx++) {
      const client = clientsToProcess[idx];
      const dbClient = dbClientMap.get(client.id);

      if (
        !dbClient ||
        dbClient.deletedAt !== null ||
        dbClient.accountStatus !== 'ACTIVE' ||
        dbClient.communicationConsent !== ConsentStatus.OPTED_IN
      ) {
        rejectedCount++;
        continue;
      }

      const isSuppressed =
        allSuppressionVals[idx] || allSuppressionVals[clientsToProcess.length + idx];
      if (isSuppressed) {
        rejectedCount++;
        continue;
      }

      const phone = dbClient.whatsappNumber || client.whatsappNumber;
      const idempotencyKey = crypto
        .createHash('sha256')
        .update(`${rawType}:${client.id}:${currentYear}`)
        .digest('hex');

      candidateEntries.push({ client, dbClient, phone, idempotencyKey });
    }

    if (candidateEntries.length > 0) {
      const existingLogs = await this.prisma.messageLog.findMany({
        where: { idempotencyKey: { in: candidateEntries.map((e) => e.idempotencyKey) } },
        select: { idempotencyKey: true },
      });
      const existingKeySet = new Set(existingLogs.map((l) => l.idempotencyKey));

      const toInsert = candidateEntries.filter((e) => !existingKeySet.has(e.idempotencyKey));
      skippedCount += candidateEntries.length - toInsert.length;

      if (toInsert.length > 0) {
        const pricing = this.settingsService?.getMetaPricing() ?? {
          utilityInr: 0.1258,
          marketingInr: 0.7854,
        };
        const rate = rawType === 'FESTIVAL' ? pricing.marketingInr : pricing.utilityInr;
        const CHUNK_SIZE = 500;
        for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
          const chunk = toInsert.slice(i, i + CHUNK_SIZE);
          const created = await this.prisma.messageLog.createMany({
            data: chunk.map((e) => ({
              clientId: e.client.id,
              templateId: template.id,
              templateCategory: template.category,
              idempotencyKey: e.idempotencyKey,
              deliveryStatus: DeliveryStatus.QUEUED,
              variableValues: { '1': e.dbClient.fullName },
              pricingRateInr: rate,
            })),
            skipDuplicates: true,
          });
          enqueuedCount += created.count;

          if (this.campaignQueue) {
            await this.campaignQueue.addBulk(
              chunk.map((e) => ({
                name: 'send-message',
                data: {
                  clientId: e.client.id,
                  phone: e.phone,
                  clientName: e.dbClient.fullName,
                  templateId: template.id,
                  idempotencyKey: e.idempotencyKey,
                },
                opts: {
                  jobId: e.idempotencyKey,
                  attempts: 5,
                  backoff: { type: 'exponential', delay: 30000 },
                },
              })),
            );
          }
        }
      }
    }

    // 4. Record Automation Execution log if rule exists
    try {
      const rule = await this.prisma.automationRule.findFirst({
        where: { ruleType: rawType as any },
      });

      if (rule) {
        await this.prisma.automationExecution.create({
          data: {
            ruleId: rule.id,
            status: 'COMPLETED',
            clientsProcessed: clientsToProcess.length,
            messagesQueued: enqueuedCount,
            startedAt: new Date(),
            completedAt: new Date(),
          },
        });
      }
    } catch (err: any) {
      this.logger.warn(`Could not record AutomationExecution: ${err.message}`);
    }

    this.logger.log(
      `✅ Batch enqueue completed: ${enqueuedCount} queued, ${skippedCount} skipped (already sent this year), ${rejectedCount} rejected`,
    );

    return {
      status: 'QUEUED',
      type: rawType,
      year: currentYear,
      processed: clientsToProcess.length,
      enqueued: enqueuedCount,
      skipped: skippedCount,
      rejected: rejectedCount,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Triggers execution of a scheduled or festival campaign from n8n.
   */
  @Post('campaigns/:id/execute')
  @HttpCode(HttpStatus.OK)
  async executeCampaign(@Param('id') campaignId: string) {
    return this.campaignsService.dispatch(campaignId);
  }

  /**
   * Inbound STOP / Opt-Out triggered by n8n keyword matching.
   */
  @Post('clients/opt-out-by-phone')
  @HttpCode(HttpStatus.OK)
  async optOutByPhone(
    @Body() body: { phone: string; reason: string; source?: string },
  ) {
    const res = await this.consentService.handleInboundOptOut({
      whatsappNumber: body.phone,
      keyword: body.reason || 'STOP',
      messageText: body.reason || 'Opt-out keyword received via WhatsApp',
    });

    if (!res.success) {
      throw new NotFoundException(`Client with WhatsApp number ${body.phone} not found`);
    }

    return {
      clientId: res.clientId,
      phone: body.phone,
      status: 'OPTED_OUT',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Inbound error report from n8n Global Error Handler (Workflow 08).
   */
  @Post('automation/execution-error')
  @HttpCode(HttpStatus.OK)
  async recordExecutionError(@Body() body: any) {
    this.logger.error(`🚨 n8n Execution Error: ${JSON.stringify(body)}`);

    await this.auditService.log({
      actionType: 'UPDATE',
      resourceType: 'AutomationWorkflow',
      metadata: body,
    });

    return { success: true, loggedAt: new Date().toISOString() };
  }
}
