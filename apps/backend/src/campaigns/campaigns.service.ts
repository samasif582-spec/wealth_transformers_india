import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  Inject,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import {
  Campaign,
  CampaignStatus,
  CampaignType,
  CategoryTier,
  ConsentStatus,
  DeliveryStatus,
  Prisma,
  TemplateStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';
import { getISTDateMMDD, getISTYear } from '../common/utils/ist-date.util';
import { SettingsService } from '../settings/settings.service';
import * as crypto from 'crypto';
import { CreateCampaignDto } from './dto/create-campaign.dto';

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);
  private campaignQueue?: Queue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly auditService: AuditService,
    private readonly config: ConfigService,
    @Optional() @Inject('QUEUE_CONFIG') private readonly injectedQueueConfig?: any,
    @Optional() private readonly settingsService?: SettingsService,
  ) {
    try {
      const conn = this.injectedQueueConfig || getRedisConnection(this.config);
      this.campaignQueue = new Queue(QUEUE_NAMES.CAMPAIGN_MESSAGES, { connection: conn });
    } catch (err: any) {
      this.logger.warn(`Could not initialize campaign BullMQ queue: ${err.message}`);
    }
  }

  /**
   * Builds the Prisma where clause for audience segmentation.
   * STRICTLY enforces Property P1 (consentStatus = OPTED_IN) and Property P5 (deleted_at IS NULL).
   */
  private async getTodayBirthdayClientIds(): Promise<string[]> {
    const mmdd = getISTDateMMDD();
    const year = getISTYear();
    const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const matchDates = mmdd === '02-28' && !isLeapYear ? ['02-28', '02-29'] : [mmdd];
    const months = matchDates.map((d) => Number(d.slice(0, 2)));
    const days = matchDates.map((d) => Number(d.slice(3, 5)));

    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM clients
      WHERE date_of_birth IS NOT NULL
        AND EXTRACT(MONTH FROM date_of_birth)::int = ANY(${months})
        AND EXTRACT(DAY FROM date_of_birth)::int = ANY(${days})
        AND communication_consent = 'OPTED_IN'
        AND deleted_at IS NULL
        AND account_status = 'ACTIVE'
    `;
    return rows.map((r) => r.id);
  }

  private buildAudienceFilter(audienceFilters?: any): Prisma.ClientWhereInput {
    const where: Prisma.ClientWhereInput = {
      communicationConsent: ConsentStatus.OPTED_IN,
      deletedAt: null,
      accountStatus: 'ACTIVE',
    };

    if (audienceFilters) {
      if (audienceFilters.category && audienceFilters.category.length > 0) {
        where.categoryTier = { in: audienceFilters.category };
      }
      if (audienceFilters.language && audienceFilters.language.length > 0) {
        where.preferredLanguage = { in: audienceFilters.language };
      }
    }

    return where;
  }

  /**
   * Creates a new campaign with immediate audience resolution (<3s).
   * Calculates statutory pricing with 18% GST (Property P8).
   */
  async create(dto: CreateCampaignDto, actorId: string): Promise<Campaign> {
    const template = await this.prisma.messageTemplate.findUnique({
      where: { id: dto.template_id },
    });

    if (!template) {
      throw new NotFoundException(`Message template ${dto.template_id} not found`);
    }

    if (template.status !== TemplateStatus.APPROVED) {
      throw new BadRequestException(
        `Template "${template.name}" must be APPROVED before creating a campaign (current status: ${template.status})`,
      );
    }

    // Resolve initial audience count strictly checking OPTED_IN (Property P1)
    const audienceWhere = this.buildAudienceFilter(dto.audience_filters);
    if (dto.type === CampaignType.BIRTHDAY) {
      const birthdayIds = await this.getTodayBirthdayClientIds();
      audienceWhere.id = { in: birthdayIds };
    }
    const resolvedRecipientCount = await this.prisma.client.count({ where: audienceWhere });

    // Determine initial status: Promotional & Festival requires approval
    const requiresApproval =
      dto.type === CampaignType.PROMOTIONAL || dto.type === CampaignType.FESTIVAL;
    let initialStatus: CampaignStatus = CampaignStatus.DRAFT;

    if (requiresApproval) {
      initialStatus = CampaignStatus.PENDING_APPROVAL;
    } else if (dto.scheduled_at) {
      initialStatus = CampaignStatus.SCHEDULED;
    }

    // Pricing calculation with configured GST
    const pricing = this.settingsService?.getMetaPricing() ?? {
      utilityInr: 0.1258,
      marketingInr: 0.7854,
      authenticationInr: 0.1258,
      serviceInr: 0,
      gstRatePercent: 18,
    };
    const isMarketing = template.category === 'MARKETING';
    const baseRate = isMarketing ? pricing.marketingInr : pricing.utilityInr;
    const gstMultiplier = 1 + pricing.gstRatePercent / 100;
    const estimatedCostInr = new Prisma.Decimal(
      (resolvedRecipientCount * baseRate * gstMultiplier).toFixed(4),
    );

    const campaign = await this.prisma.campaign.create({
      data: {
        name: dto.name,
        campaignType: dto.type,
        status: initialStatus,
        templateId: dto.template_id,
        segmentFilter: dto.audience_filters ? (dto.audience_filters as any) : undefined,
        resolvedRecipientCount,
        scheduledAt: dto.scheduled_at ? new Date(dto.scheduled_at) : null,
        estimatedCostInr,
        createdByUserId: actorId,
        stateTransitions: {
          create: {
            fromStatus: CampaignStatus.DRAFT,
            toStatus: initialStatus,
            actorId,
            note: 'Initial campaign creation and audience resolution',
          },
        },
      },
      include: {
        template: true,
      },
    });

    await this.auditService.log({
      actorId,
      actionType: 'CREATE',
      resourceType: 'Campaign',
      resourceId: campaign.id,
      afterState: { id: campaign.id, name: campaign.name, status: campaign.status, count: resolvedRecipientCount },
    });

    return campaign;
  }

  /**
   * Retrieves paginated campaigns with live delivery summaries.
   */
  async findAll(query: {
    page?: number;
    limit?: number;
    status?: CampaignStatus;
    type?: CampaignType;
    search?: string;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.CampaignWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.type) where.campaignType = query.type;
    if (query.search) {
      where.name = { contains: query.search, mode: 'insensitive' };
    }

    const [total, rawData] = await Promise.all([
      this.prisma.campaign.count({ where }),
      this.prisma.campaign.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          template: { select: { id: true, name: true, category: true, qualityRating: true } },
          createdBy: { select: { id: true, fullName: true, email: true } },
          _count: {
            select: {
              recipients: true,
              messageLogs: true,
            },
          },
        },
      }),
    ]);

    const data = await Promise.all(
      rawData.map(async (c) => {
        if (c.status === CampaignStatus.EXECUTING) {
          const reconciled = await this.reconcileExecutingCampaign(c.id, c.dispatchedAt);
          if (reconciled) {
            return { ...c, status: CampaignStatus.COMPLETED, completedAt: new Date() };
          }
        }
        return c;
      }),
    );

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async reconcileExecutingCampaign(id: string, dispatchedAt?: Date | null): Promise<boolean> {
    if (dispatchedAt && Date.now() - new Date(dispatchedAt).getTime() < 5000) {
      return false;
    }
    const [queuedCount, totalCount] = await Promise.all([
      this.prisma.messageLog.count({
        where: { campaignId: id, deliveryStatus: DeliveryStatus.QUEUED },
      }),
      this.prisma.messageLog.count({ where: { campaignId: id } }),
    ]);
    if (totalCount > 0 && queuedCount === 0) {
      const res = await this.prisma.campaign.updateMany({
        where: { id, status: CampaignStatus.EXECUTING },
        data: { status: CampaignStatus.COMPLETED, completedAt: new Date() },
      });
      if (res.count > 0) {
        await this.prisma.campaignStateTransition
          .create({
            data: {
              campaignId: id,
              fromStatus: CampaignStatus.EXECUTING,
              toStatus: CampaignStatus.COMPLETED,
              note: 'All recipients processed',
            },
          })
          .catch(() => {});
      }
      return true;
    }
    return false;
  }

  /**
   * Retrieves single campaign with delivery stats, actor-enriched stateTransitions, and AuditLogs.
   */
  async findOne(id: string) {
    let campaign = await this.prisma.campaign.findUnique({
      where: { id },
      include: {
        template: true,
        createdBy: { select: { id: true, fullName: true, email: true } },
        approvedBy: { select: { id: true, fullName: true, email: true } },
        stateTransitions: { orderBy: { transitionedAt: 'desc' } },
      },
    });

    if (!campaign) {
      throw new NotFoundException(`Campaign ${id} not found`);
    }

    if (campaign.status === CampaignStatus.EXECUTING) {
      const reconciled = await this.reconcileExecutingCampaign(id, campaign.dispatchedAt);
      if (reconciled) {
        campaign = (await this.prisma.campaign.findUnique({
          where: { id },
          include: {
            template: true,
            createdBy: { select: { id: true, fullName: true, email: true } },
            approvedBy: { select: { id: true, fullName: true, email: true } },
            stateTransitions: { orderBy: { transitionedAt: 'desc' } },
          },
        }))!;
      }
    }

    // Aggregate message logs by delivery status + fetch AuditLog entries
    const actorIds = Array.from(
      new Set(
        campaign.stateTransitions
          .map((t) => t.actorId)
          .filter((aid): aid is string => Boolean(aid)),
      ),
    );

    const [deliverySummary, auditLogs, actors] = await Promise.all([
      this.prisma.messageLog.groupBy({
        by: ['deliveryStatus'],
        where: { campaignId: id },
        _count: true,
      }),
      this.prisma.auditLog.findMany({
        where: {
          resourceType: { in: ['Campaign', 'campaign'] },
          resourceId: id,
        },
        include: {
          actor: { select: { id: true, fullName: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      actorIds.length > 0
        ? this.prisma.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, fullName: true, email: true },
          })
        : Promise.resolve([]),
    ]);

    const actorMap = new Map(actors.map((u) => [u.id, u]));
    const enrichedTransitions = campaign.stateTransitions.map((t) => ({
      ...t,
      actor: t.actorId ? actorMap.get(t.actorId) || null : null,
    }));

    const statusCounts: Record<string, number> = {
      QUEUED: 0,
      SENT: 0,
      DELIVERED: 0,
      READ: 0,
      FAILED: 0,
      UNDELIVERABLE: 0,
    };

    deliverySummary.forEach((s) => {
      statusCounts[s.deliveryStatus] = s._count;
    });

    return {
      ...campaign,
      stateTransitions: enrichedTransitions,
      auditLogs,
      statusCounts,
      deliverySummary: statusCounts,
    };
  }

  /**
   * Paginated Per-Recipient Delivery Progression logs for /campaigns/:id.
   */
  async getCampaignLogs(
    id: string,
    query: { page?: number; limit?: number; status?: string; search?: string },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const skip = (page - 1) * limit;

    const where: Prisma.MessageLogWhereInput = { campaignId: id };
    if (query.status && query.status !== 'ALL') {
      where.deliveryStatus = query.status as DeliveryStatus;
    }
    if (query.search && query.search.trim()) {
      const q = query.search.trim();
      where.OR = [
        { metaMessageId: { contains: q, mode: 'insensitive' } },
        { client: { fullName: { contains: q, mode: 'insensitive' } } },
        { client: { whatsappNumber: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [total, data] = await Promise.all([
      this.prisma.messageLog.count({ where }),
      this.prisma.messageLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ dispatchedAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          deliveryStatus: true,
          metaMessageId: true,
          dispatchedAt: true,
          sentAt: true,
          deliveredAt: true,
          readAt: true,
          failedAt: true,
          errorMessage: true,
          client: {
            select: {
              id: true,
              fullName: true,
              whatsappNumber: true,
              categoryTier: true,
            },
          },
        },
      }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Approves a campaign pending supervisory review.
   */
  async approve(id: string, actorId: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    if (campaign.status !== CampaignStatus.PENDING_APPROVAL) {
      throw new BadRequestException(
        `Campaign cannot be approved from status ${campaign.status} (must be PENDING_APPROVAL)`,
      );
    }

    const nextStatus = campaign.scheduledAt && campaign.scheduledAt > new Date()
      ? CampaignStatus.SCHEDULED
      : CampaignStatus.APPROVED;

    const updated = await this.prisma.campaign.update({
      where: { id },
      data: {
        status: nextStatus,
        approvedByUserId: actorId,
        approvedAt: new Date(),
        stateTransitions: {
          create: {
            fromStatus: CampaignStatus.PENDING_APPROVAL,
            toStatus: nextStatus,
            actorId,
            note: 'Campaign approved by supervisory administrator',
          },
        },
      },
    });

    await this.auditService.log({
      actorId,
      actionType: 'UPDATE',
      resourceType: 'Campaign',
      resourceId: id,
      beforeState: { status: campaign.status },
      afterState: { status: nextStatus },
    });

    // If immediate dispatch, execute now
    if (nextStatus === CampaignStatus.APPROVED) {
      await this.dispatch(id, actorId);
    }

    return updated;
  }

  /**
   * Rejects a campaign with mandatory reason.
   */
  async reject(id: string, reason: string, actorId: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    if (campaign.status !== CampaignStatus.PENDING_APPROVAL) {
      throw new BadRequestException(`Cannot reject campaign with status ${campaign.status}`);
    }

    const updated = await this.prisma.campaign.update({
      where: { id },
      data: {
        status: CampaignStatus.REJECTED,
        rejectedByUserId: actorId,
        rejectionReason: reason,
        stateTransitions: {
          create: {
            fromStatus: CampaignStatus.PENDING_APPROVAL,
            toStatus: CampaignStatus.REJECTED,
            actorId,
            note: `Rejected: ${reason}`,
          },
        },
      },
    });

    await this.auditService.log({
      actorId,
      actionType: 'UPDATE',
      resourceType: 'Campaign',
      resourceId: id,
      beforeState: { status: campaign.status },
      afterState: { status: CampaignStatus.REJECTED, reason },
    });

    return updated;
  }

  /**
   * Dispatches the campaign audience into BullMQ queue.
   * Strictly enforces Property P1 (OPTED_IN only), P2 (SHA256 Idempotency), and P5 (no soft-deleted).
   */
  async dispatch(id: string, actorId?: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id },
      include: { template: true },
    });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    if (campaign.template.status !== TemplateStatus.APPROVED) {
      throw new BadRequestException(
        `Template "${campaign.template.name}" is not APPROVED (current status: ${campaign.template.status})`,
      );
    }

    if (campaign.status === CampaignStatus.PENDING_APPROVAL) {
      throw new BadRequestException(
        'Campaign requires Executive Approval on the Dashboard before it can be dispatched',
      );
    }

    const requiresApproval =
      campaign.campaignType === CampaignType.PROMOTIONAL ||
      campaign.campaignType === CampaignType.FESTIVAL;

    if (requiresApproval && campaign.status !== CampaignStatus.APPROVED) {
      throw new BadRequestException(
        `Promotional/Festival campaign must be APPROVED before dispatch (current status: ${campaign.status})`,
      );
    }

    if (
      campaign.status === CampaignStatus.REJECTED ||
      campaign.status === CampaignStatus.CANCELLED ||
      campaign.status === CampaignStatus.EXECUTING ||
      campaign.status === CampaignStatus.COMPLETED
    ) {
      throw new BadRequestException(
        `Campaign cannot be dispatched from status ${campaign.status}`,
      );
    }

    // Lock audience snapshot
    const audienceWhere = this.buildAudienceFilter(campaign.segmentFilter);
    if (campaign.campaignType === CampaignType.BIRTHDAY) {
      const birthdayIds = await this.getTodayBirthdayClientIds();
      audienceWhere.id = { in: birthdayIds };
    }
    const eligibleClients = await this.prisma.client.findMany({
      where: audienceWhere,
      select: { id: true, fullName: true, whatsappNumber: true, preferredLanguage: true },
    });

    const now = new Date();
    const pricingRate = campaign.template.category === 'MARKETING' ? 0.7854 : 0.1258;

    const preparedJobs = eligibleClients.map((client) => {
      const idempotencyKey = crypto
        .createHash('sha256')
        .update(`${id}:${client.id}:${campaign.templateId}`)
        .digest('hex');
      return {
        client,
        idempotencyKey,
      };
    });

    // Fast bulk transaction (<200ms for thousands of clients) — avoids 5s Prisma interactive tx timeout
    const updated = await this.prisma.$transaction(async (tx) => {
      const camp = await tx.campaign.update({
        where: { id },
        data: {
          status: CampaignStatus.EXECUTING,
          dispatchedAt: now,
          resolvedRecipientCount: eligibleClients.length,
          stateTransitions: {
            create: {
              fromStatus: campaign.status,
              toStatus: CampaignStatus.EXECUTING,
              actorId,
              note: `Dispatched to ${eligibleClients.length} verified opted-in recipients`,
            },
          },
        },
      });

      if (preparedJobs.length > 0) {
        await tx.campaignRecipient.createMany({
          data: preparedJobs.map(({ client }) => ({
            campaignId: id,
            clientId: client.id,
            consentVerified: true,
          })),
          skipDuplicates: true,
        });

        await tx.messageLog.createMany({
          data: preparedJobs.map(({ client, idempotencyKey }) => ({
            campaignId: id,
            clientId: client.id,
            templateId: campaign.templateId,
            templateCategory: campaign.template.category,
            idempotencyKey,
            deliveryStatus: DeliveryStatus.QUEUED,
            variableValues: { '1': client.fullName },
            pricingRateInr: pricingRate,
          })),
          skipDuplicates: true,
        });
      }

      return camp;
    });

    // Bulk-enqueue all jobs outside the DB transaction in chunks of 500 with deterministic jobId
    if (this.campaignQueue && preparedJobs.length > 0) {
      const CHUNK_SIZE = 500;
      for (let i = 0; i < preparedJobs.length; i += CHUNK_SIZE) {
        const chunk = preparedJobs.slice(i, i + CHUNK_SIZE);
        await this.campaignQueue.addBulk(
          chunk.map(({ client, idempotencyKey }) => ({
            name: 'send-message',
            data: {
              campaignId: id,
              clientId: client.id,
              phone: client.whatsappNumber,
              clientName: client.fullName,
              templateId: campaign.templateId,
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

    this.logger.log(
      `🚀 Campaign ${campaign.name} (${id}) dispatched to ${eligibleClients.length} opted-in clients`,
    );

    return updated;
  }

  /**
   * Pauses an actively executing campaign.
   */
  async pause(id: string, actorId?: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    const updated = await this.prisma.campaign.update({
      where: { id },
      data: {
        status: CampaignStatus.PAUSED,
        stateTransitions: {
          create: {
            fromStatus: campaign.status,
            toStatus: CampaignStatus.PAUSED,
            actorId,
            note: 'Outbound dispatch paused by operator',
          },
        },
      },
    });

    return updated;
  }

  /**
   * Resumes a paused campaign.
   */
  async resume(id: string, actorId?: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    const updated = await this.prisma.campaign.update({
      where: { id },
      data: {
        status: CampaignStatus.EXECUTING,
        stateTransitions: {
          create: {
            fromStatus: campaign.status,
            toStatus: CampaignStatus.EXECUTING,
            actorId,
            note: 'Outbound dispatch resumed by operator',
          },
        },
      },
    });

    return updated;
  }

  /**
   * Cancels a campaign.
   */
  async cancel(id: string, reason?: string, actorId?: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException(`Campaign ${id} not found`);

    const updated = await this.prisma.campaign.update({
      where: { id },
      data: {
        status: CampaignStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelledByUserId: actorId,
        stateTransitions: {
          create: {
            fromStatus: campaign.status,
            toStatus: CampaignStatus.CANCELLED,
            actorId,
            note: reason || 'Campaign cancelled by operator',
          },
        },
      },
    });

    return updated;
  }

  async getQueueStatus(): Promise<{ paused: boolean }> {
    if (!this.campaignQueue) return { paused: false };
    const paused = await this.campaignQueue.isPaused();
    return { paused };
  }

  async pauseQueue(): Promise<{ paused: boolean }> {
    if (this.campaignQueue) {
      await this.campaignQueue.pause();
    }
    return { paused: true };
  }

  async resumeQueue(): Promise<{ paused: boolean }> {
    if (this.campaignQueue) {
      await this.campaignQueue.resume();
    }
    return { paused: false };
  }
}
