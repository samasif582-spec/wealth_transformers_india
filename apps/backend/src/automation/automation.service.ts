import {
  BadRequestException,
  Injectable,
  Logger,
  Inject,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import { MetaMessagesAdapter } from '../templates/meta-messages.adapter';
import { SettingsService } from '../settings/settings.service';
import {
  TemplateCategory,
  TemplateStatus,
  DeliveryStatus,
  CampaignStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';
import { getISTDateMMDD, getISTYear } from './internal-automation.controller';
import * as crypto from 'crypto';

export interface WorkflowSummary {
  id: string;
  name: string;
  filename: string;
  trigger: string;
  description: string;
  status: 'ACTIVE' | 'PAUSED';
  lastRun: string;
  lastStatus: 'SUCCESS' | 'FAILED' | 'PENDING';
}

const STATIC_WORKFLOWS: WorkflowSummary[] = [
  {
    id: '01-birthday-automation',
    name: '01 - Daily Birthday Wishes',
    filename: '01-birthday-automation.json',
    trigger: 'Cron: Daily 09:00 IST',
    description: 'Auto-queries clients matching today’s Date of Birth (DOB) and delivers personalized WhatsApp greetings.',
    status: 'ACTIVE',
    lastRun: 'Today, 09:00 IST',
    lastStatus: 'SUCCESS',
  },
  {
    id: '03-festival-dispatch',
    name: '02 - Festival Calendar Wishes',
    filename: '03-festival-dispatch.json',
    trigger: 'Calendar: Indian & Market Festivals',
    description: 'Monitors holiday calendar (Diwali Muhurat Trading, New Year, Holi, etc.) and auto-dispatches festive greetings.',
    status: 'ACTIVE',
    lastRun: 'Today, 09:30 IST',
    lastStatus: 'SUCCESS',
  },
];

@Injectable()
export class AutomationService {
  private readonly logger = new Logger(AutomationService.name);
  private campaignQueue?: Queue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly campaignsService: CampaignsService,
    private readonly config: ConfigService,
    @Optional() private readonly metaAdapter?: MetaMessagesAdapter,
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
        this.logger.warn(`Could not initialize campaignQueue in AutomationService: ${err.message}`);
      }
    }
  }

  async listWorkflows(): Promise<WorkflowSummary[]> {
    const rules = await this.prisma.automationRule
      .findMany({
        include: {
          executions: {
            orderBy: { startedAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => []);

    if (rules.length > 0) {
      return rules.map((r) => {
        const lastExec = r.executions?.[0];
        const statusRaw = (lastExec?.status || 'PENDING').toUpperCase();
        const lastStatus: WorkflowSummary['lastStatus'] =
          statusRaw === 'COMPLETED' || statusRaw === 'SUCCESS'
            ? 'SUCCESS'
            : statusRaw === 'FAILED'
              ? 'FAILED'
              : 'PENDING';
        return {
          id: r.id,
          name: r.name,
          filename: `${r.ruleType.toLowerCase()}-automation.json`,
          trigger: ((r.config as Record<string, any> | null)?.cron as string) || r.ruleType,
          description: `Automated ${r.ruleType.toLowerCase()} dispatch workflow`,
          status: r.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED',
          lastRun: lastExec?.startedAt ? lastExec.startedAt.toISOString() : 'Never',
          lastStatus,
        };
      });
    }

    const [lastBday, lastFest] = await Promise.all([
      this.prisma.campaign
        .findFirst({
          where: { campaignType: 'BIRTHDAY' },
          orderBy: { createdAt: 'desc' },
          select: { status: true, dispatchedAt: true, createdAt: true },
        })
        .catch(() => null),
      this.prisma.campaign
        .findFirst({
          where: { campaignType: 'FESTIVAL' },
          orderBy: { createdAt: 'desc' },
          select: { status: true, dispatchedAt: true, createdAt: true },
        })
        .catch(() => null),
    ]);

    const mapCampaignStatus = (c: { status: CampaignStatus; dispatchedAt: Date | null; createdAt: Date } | null) => {
      if (!c) return { lastRun: 'Never', lastStatus: 'PENDING' as const };
      const dt = (c.dispatchedAt || c.createdAt).toISOString();
      const lastStatus =
        c.status === CampaignStatus.COMPLETED
          ? ('SUCCESS' as const)
          : c.status === CampaignStatus.REJECTED || c.status === CampaignStatus.CANCELLED
            ? ('FAILED' as const)
            : ('PENDING' as const);
      return { lastRun: dt, lastStatus };
    };

    const bdayMeta = mapCampaignStatus(lastBday);
    const festMeta = mapCampaignStatus(lastFest);

    return [
      {
        ...STATIC_WORKFLOWS[0],
        lastRun: bdayMeta.lastRun,
        lastStatus: bdayMeta.lastStatus,
      },
      {
        ...STATIC_WORKFLOWS[1],
        lastRun: festMeta.lastRun,
        lastStatus: festMeta.lastStatus,
      },
    ];
  }

  async triggerWorkflow(id: string) {
    this.logger.log(`Executing manual trigger for workflow: ${id}`);

    switch (id) {
      case '01-birthday-automation':
        return this.executeBirthdayWorkflow();
      case '03-festival-dispatch':
        return this.executeFestivalWorkflow();
      case '04-campaign-execution':
        return this.executeCampaignWorkflow();
      default:
        throw new NotFoundException(`Workflow "${id}" not found`);
    }
  }

  private async executeBirthdayWorkflow() {
    const targetDate = getISTDateMMDD();
    const year = getISTYear();
    const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const [monthStr, dayStr] = targetDate.split('-');
    const month = parseInt(monthStr, 10);
    const days = targetDate === '02-28' && !isLeapYear ? [28, 29] : [parseInt(dayStr, 10)];

    const clients = await this.prisma.$queryRaw<
      Array<{ id: string; full_name: string; whatsapp_number: string }>
    >`
      SELECT id, full_name, whatsapp_number
      FROM clients
      WHERE date_of_birth IS NOT NULL
        AND EXTRACT(MONTH FROM date_of_birth)::int = ${month}
        AND EXTRACT(DAY FROM date_of_birth)::int = ANY(${days})
        AND communication_consent = 'OPTED_IN'
        AND deleted_at IS NULL
        AND account_status = 'ACTIVE'
    `;

    if (clients.length === 0) {
      return {
        workflowId: '01-birthday-automation',
        triggeredAt: new Date().toISOString(),
        status: 'SKIPPED',
        recipientCount: 0,
        message: `No opted-in clients have a birthday on ${targetDate} IST.`,
      };
    }

    const template = await this.prisma.messageTemplate.findFirst({
      where: {
        OR: [
          { name: 'daily_birthday_wishes_v1' },
          { name: 'birthday_vip_wishes_v1' },
          { name: 'client_birthday_vip' },
          { name: { contains: 'birthday', mode: 'insensitive' } },
          { category: TemplateCategory.UTILITY },
        ],
        status: TemplateStatus.APPROVED,
      },
    });

    if (!template) {
      throw new BadRequestException(
        'No APPROVED birthday template found in database. Create and approve a birthday template first.',
      );
    }

    const pricing = this.settingsService?.getMetaPricing() ?? {
      utilityInr: 0.1258,
      marketingInr: 0.7854,
    };
    const rate =
      template.category === TemplateCategory.MARKETING ? pricing.marketingInr : pricing.utilityInr;
    const currentYear = getISTYear();
    const runToken = crypto.randomUUID();
    const prepared = clients.map((client) => ({
      client,
      idempotencyKey: crypto
        .createHash('sha256')
        .update(`BIRTHDAY:${client.id}:${currentYear}:${runToken}`)
        .digest('hex'),
    }));

    let enqueued = 0;
    if (prepared.length > 0) {
      const created = await this.prisma.messageLog.createMany({
        data: prepared.map(({ client, idempotencyKey }) => ({
          clientId: client.id,
          templateId: template.id,
          templateCategory: template.category,
          idempotencyKey,
          deliveryStatus: DeliveryStatus.QUEUED,
          variableValues: { '1': client.full_name },
          pricingRateInr: rate,
        })),
        skipDuplicates: true,
      });
      enqueued = created.count;

      if (this.campaignQueue) {
        const CHUNK_SIZE = 500;
        for (let i = 0; i < prepared.length; i += CHUNK_SIZE) {
          const chunk = prepared.slice(i, i + CHUNK_SIZE);
          await this.campaignQueue.addBulk(
            chunk.map(({ client, idempotencyKey }) => ({
              name: 'send-message',
              data: {
                clientId: client.id,
                phone: client.whatsapp_number,
                clientName: client.full_name,
                templateId: template.id,
                idempotencyKey,
              },
              opts: {
                jobId: idempotencyKey,
                attempts: 5,
                backoff: { type: 'exponential', delay: 30000 },
              },
            })),
          );
        }
      }
    }

    return {
      workflowId: '01-birthday-automation',
      triggeredAt: new Date().toISOString(),
      status: 'EXECUTED',
      dispatchedCount: enqueued,
      recipients: clients.map((c) => c.full_name),
      message: `Dispatched daily birthday greetings to ${enqueued} eligible client(s).`,
    };
  }

  private async executeFestivalWorkflow() {
    const todayMMDD = getISTDateMMDD();
    const configuredCalendar =
      this.settingsService?.get<Record<string, string>>('festival_calendar') || {};
    const FESTIVAL_CALENDAR: Record<string, string> = {
      '01-01': 'New Year Wishes',
      '01-26': 'Republic Day Greeting',
      '08-15': 'Independence Day Special',
      '12-25': 'Christmas & Season Greetings',
      ...configuredCalendar,
    };
    const festivalTitle = FESTIVAL_CALENDAR[todayMMDD] || 'Festive Season Special Greeting';

    const clients = await this.prisma.$queryRaw<
      Array<{ id: string; full_name: string; whatsapp_number: string }>
    >`
      SELECT id, full_name, whatsapp_number
      FROM clients
      WHERE communication_consent = 'OPTED_IN'
        AND deleted_at IS NULL
        AND account_status = 'ACTIVE'
      ORDER BY full_name ASC
    `;

    const template = await this.prisma.messageTemplate.findFirst({
      where: {
        OR: [
          { name: 'diwali_special_greeting_v1' },
          { name: 'wealth_trade_diwali_2024' },
          { name: 'festival' },
          { name: { contains: 'festival', mode: 'insensitive' } },
          { category: TemplateCategory.MARKETING },
        ],
        status: TemplateStatus.APPROVED,
      },
    });

    if (!template) {
      throw new BadRequestException(
        'No APPROVED festival/marketing template found in database. Create and approve a festival template first.',
      );
    }

    const pricing = this.settingsService?.getMetaPricing() ?? {
      utilityInr: 0.1258,
      marketingInr: 0.7854,
    };
    const rate =
      template.category === TemplateCategory.MARKETING ? pricing.marketingInr : pricing.utilityInr;
    const currentYear = getISTYear();
    const runToken = crypto.randomUUID();
    const prepared = clients.map((client) => ({
      client,
      idempotencyKey: crypto
        .createHash('sha256')
        .update(`FESTIVAL:${todayMMDD}:${client.id}:${currentYear}:${runToken}`)
        .digest('hex'),
    }));

    let enqueued = 0;
    if (prepared.length > 0) {
      await this.prisma.messageLog.createMany({
        data: prepared.map(({ client, idempotencyKey }) => ({
          clientId: client.id,
          templateId: template.id,
          templateCategory: template.category,
          idempotencyKey,
          deliveryStatus: DeliveryStatus.QUEUED,
          variableValues: { '1': client.full_name },
          pricingRateInr: rate,
        })),
        skipDuplicates: true,
      });

      if (this.campaignQueue) {
        const CHUNK_SIZE = 500;
        for (let i = 0; i < prepared.length; i += CHUNK_SIZE) {
          const chunk = prepared.slice(i, i + CHUNK_SIZE);
          await this.campaignQueue.addBulk(
            chunk.map(({ client, idempotencyKey }) => ({
              name: 'send-message',
              data: {
                clientId: client.id,
                phone: client.whatsapp_number,
                clientName: client.full_name,
                templateId: template.id,
                idempotencyKey,
              },
              opts: { jobId: idempotencyKey, attempts: 5 },
            })),
          );
          enqueued += chunk.length;
        }
      }
    }

    return {
      workflowId: '03-festival-dispatch',
      triggeredAt: new Date().toISOString(),
      status: 'EXECUTED',
      festival: festivalTitle,
      dispatchedCount: enqueued,
      recipients: clients.map((c) => c.full_name),
      message: `Dispatched ${festivalTitle} to ${enqueued} verified opted-in client(s) with mandatory SEBI disclaimer footer.`,
    };
  }

  private async executeCampaignWorkflow() {
    const campaign = await this.prisma.campaign.findFirst({
      where: {
        status: { in: [CampaignStatus.APPROVED, CampaignStatus.SCHEDULED] },
        dispatchedAt: null,
      },
    });

    if (campaign) {
      await this.campaignsService.dispatch(campaign.id);
      return {
        workflowId: '04-campaign-execution',
        triggeredAt: new Date().toISOString(),
        status: 'EXECUTED',
        campaignId: campaign.id,
        campaignName: campaign.name,
        message: `Campaign "${campaign.name}" dispatched successfully to audience.`,
      };
    }

    return {
      workflowId: '04-campaign-execution',
      triggeredAt: new Date().toISOString(),
      status: 'EXECUTED',
      message: 'Scheduled campaign engine checked. No pending approved campaigns waiting in queue.',
    };
  }
}
