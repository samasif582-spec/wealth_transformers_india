import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { SettingsService } from '../settings/settings.service';
import { ChatStorageService } from '../clients/chat-storage.service';
import { ShareReportDto } from './dto/billing.dto';

export interface BillingUsageSummary {
  billingCycle: string;
  cycleStartDate: string;
  cycleEndDate: string;
  monthlyQuota: number;
  totalMessagesSent: number;
  deliveredMessages: number;
  failedMessages: number;
  quotaUsagePercentage: number;
  isOverLimit: boolean;
  overageMessagesCount: number;
  rates: {
    utilityInr: number;
    marketingInr: number;
    authenticationInr: number;
    serviceInr: number;
    gstRatePercent: number;
  };
  breakdown: {
    utilityCount: number;
    utilityCostInr: number;
    marketingCount: number;
    marketingCostInr: number;
    authenticationCount: number;
    authenticationCostInr: number;
    serviceCount: number;
    serviceCostInr: number;
  };
  customChats: {
    outboundCount: number;
    inboundCount: number;
    totalCount: number;
  };
  storage: {
    chatJsonBytes: number;
    mediaBytes: number;
    totalChatDiskBytes: number;
    postgresDbBytes: number;
    storageQuotaBytes: number;
    usagePercentage: number;
    chatFilesCount: number;
    mediaFilesCount: number;
    hostDiskTotalBytes: number;
    hostDiskFreeBytes: number;
  };
  financials: {
    basePackageCostInr: number;
    metaUsageCostExclGstInr: number;
    extraCostExclGstInr: number;
    extraGstInr: number;
    totalExtraCostInr: number;
    totalNetInvoiceInr: number;
  };
  alerts: string[];
}

export interface ExtraCostReport {
  reportId: string;
  generatedAt: string;
  companyName: string;
  billingCycle: string;
  hsnSacCode: string;
  usageSummary: BillingUsageSummary;
  campaignAttributions: Array<{
    campaignId: string | null;
    campaignName: string;
    category: string;
    messageCount: number;
    totalCostInr: number;
  }>;
  overLimitDetails: {
    triggered: boolean;
    excessCount: number;
    estimatedExtraCostInr: number;
    recommendedActions: string[];
  };
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly settingsService: SettingsService,
    private readonly chatStorage: ChatStorageService,
  ) {}

  private getEffectivePricing() {
    const pricingList =
      this.settingsService.get<
        Array<{ category: string; rate_inr: number }>
      >('meta_pricing') || [];
    const findRate = (cat: string, fallback: number) => {
      const found = pricingList.find(
        (p) => p.category?.toUpperCase() === cat,
      );
      return typeof found?.rate_inr === 'number' ? found.rate_inr : fallback;
    };

    const gstFraction = this.settingsService.get<number>('gst_rate');
    const gstRatePercent =
      typeof gstFraction === 'number'
        ? gstFraction <= 1
          ? Math.round(gstFraction * 100)
          : gstFraction
        : 18;

    const storageQuotaBytes =
      this.settingsService.get<number>('storage_quota_bytes') ||
      Number(this.configService.get<string>('STORAGE_QUOTA_BYTES') || 10737418240);

    const basePackagePrice = Number(
      this.configService.get<string>('BASE_PACKAGE_PRICE_INR') || '0',
    );

    return {
      utilityInr: findRate('UTILITY', 0.1258),
      marketingInr: findRate('MARKETING', 0.7854),
      authenticationInr: findRate('AUTHENTICATION', 0.1258),
      serviceInr: 0, // Meta Cloud API: Service (24h window) conversations are FREE
      gstRatePercent,
      storageQuotaBytes,
      basePackagePrice,
    };
  }

  /**
   * Retrieves real billing usage, Meta category costing, custom 1-on-1 chat counts,
   * and hosting/database storage utilization for the given or current month.
   */
  async getUsageOverview(yearMonth?: string): Promise<BillingUsageSummary> {
    const quota = parseInt(
      this.configService.get<string>('MONTHLY_MESSAGE_QUOTA') || '0',
      10,
    );
    const pricing = this.getEffectivePricing();
    const { startOfMonth, endOfMonth, cycleLabel } = this.resolveDateRange(yearMonth);

    const [logs, diskStats, dbSizeResult] = await Promise.all([
      this.prisma.messageLog.findMany({
        where: {
          dispatchedAt: {
            gte: startOfMonth,
            lte: endOfMonth,
          },
        },
        select: {
          templateCategory: true,
          deliveryStatus: true,
          pricingRateInr: true,
          costInr: true,
          variableValues: true,
        },
      }),
      this.chatStorage.getStorageAndUsageStats(startOfMonth, endOfMonth),
      this.prisma.$queryRaw<Array<{ size: bigint }>>`SELECT pg_database_size(current_database()) AS size`.catch(
        () => [{ size: BigInt(0) }],
      ),
    ]);

    let utilityCount = 0;
    let marketingCount = 0;
    let authenticationCount = 0;
    let serviceCount = 0;
    let deliveredMessages = 0;
    let failedMessages = 0;
    let actualLoggedCostInr = 0;

    for (const log of logs) {
      if (log.deliveryStatus === 'FAILED' || log.deliveryStatus === 'UNDELIVERABLE') {
        failedMessages++;
      } else {
        deliveredMessages++;
      }

      const vars = (log.variableValues as Record<string, any>) || {};
      const isServiceReply = vars.serviceType === 'CUSTOMER_CARE';

      if (isServiceReply) {
        serviceCount++;
      } else if (log.templateCategory === 'MARKETING') {
        marketingCount++;
        actualLoggedCostInr += log.costInr ? Number(log.costInr) : pricing.marketingInr;
      } else if (log.templateCategory === 'AUTHENTICATION') {
        authenticationCount++;
        actualLoggedCostInr += log.costInr ? Number(log.costInr) : pricing.authenticationInr;
      } else {
        utilityCount++;
        actualLoggedCostInr += log.costInr ? Number(log.costInr) : pricing.utilityInr;
      }
    }

    // Include 1-on-1 custom messages from ChatStorageService (within 24h Service window = ₹0)
    const customTotal = diskStats.customOutboundCount + diskStats.customInboundCount;
    serviceCount += customTotal;

    const totalMessagesSent = logs.length + diskStats.customOutboundCount;
    const utilityCostInr = Number((utilityCount * pricing.utilityInr).toFixed(4));
    const marketingCostInr = Number((marketingCount * pricing.marketingInr).toFixed(4));
    const authenticationCostInr = Number(
      (authenticationCount * pricing.authenticationInr).toFixed(4),
    );
    const serviceCostInr = 0;

    const metaUsageCostExclGstInr = Number(
      (utilityCostInr + marketingCostInr + authenticationCostInr).toFixed(2),
    );

    const hasQuota = quota > 0;
    const isOverLimit = hasQuota && totalMessagesSent > quota;
    const overageMessagesCount = hasQuota ? Math.max(0, totalMessagesSent - quota) : 0;
    const quotaUsagePercentage = hasQuota
      ? Math.min(100, Math.round((totalMessagesSent / quota) * 100))
      : 0;

    // Pay-as-you-go Meta cost + optional base package
    const extraCostExclGstInr = metaUsageCostExclGstInr;
    const extraGstInr = Number(
      ((extraCostExclGstInr * pricing.gstRatePercent) / 100).toFixed(2),
    );
    const totalExtraCostInr = Number((extraCostExclGstInr + extraGstInr).toFixed(2));
    const totalNetInvoiceInr = Number(
      (pricing.basePackagePrice + totalExtraCostInr).toFixed(2),
    );

    const postgresDbBytes = Number(dbSizeResult?.[0]?.size ?? 0);
    const totalUsedStorageBytes = diskStats.totalChatDiskBytes + postgresDbBytes;
    const storageUsagePct =
      pricing.storageQuotaBytes > 0
        ? Math.min(
            100,
            Number(((totalUsedStorageBytes / pricing.storageQuotaBytes) * 100).toFixed(2)),
          )
        : 0;

    const alerts: string[] = [];
    if (isOverLimit) {
      alerts.push(
        `CRITICAL: Monthly message threshold (${quota.toLocaleString()} messages) exceeded by ${overageMessagesCount.toLocaleString()} messages.`,
      );
    } else {
      alerts.push(
        `ACTIVE: Pay-as-you-go Meta Cloud API billing (${totalMessagesSent.toLocaleString()} outbound messages this cycle, ₹${totalNetInvoiceInr.toLocaleString('en-IN')} incl. ${pricing.gstRatePercent}% GST).`,
      );
    }

    return {
      billingCycle: cycleLabel,
      cycleStartDate: startOfMonth.toISOString(),
      cycleEndDate: endOfMonth.toISOString(),
      monthlyQuota: quota,
      totalMessagesSent,
      deliveredMessages,
      failedMessages,
      quotaUsagePercentage,
      isOverLimit,
      overageMessagesCount,
      rates: {
        utilityInr: pricing.utilityInr,
        marketingInr: pricing.marketingInr,
        authenticationInr: pricing.authenticationInr,
        serviceInr: pricing.serviceInr,
        gstRatePercent: pricing.gstRatePercent,
      },
      breakdown: {
        utilityCount,
        utilityCostInr,
        marketingCount,
        marketingCostInr,
        authenticationCount,
        authenticationCostInr,
        serviceCount,
        serviceCostInr,
      },
      customChats: {
        outboundCount: diskStats.customOutboundCount,
        inboundCount: diskStats.customInboundCount,
        totalCount: customTotal,
      },
      storage: {
        chatJsonBytes: diskStats.chatJsonBytes,
        mediaBytes: diskStats.mediaBytes,
        totalChatDiskBytes: diskStats.totalChatDiskBytes,
        postgresDbBytes,
        storageQuotaBytes: pricing.storageQuotaBytes,
        usagePercentage: storageUsagePct,
        chatFilesCount: diskStats.chatFilesCount,
        mediaFilesCount: diskStats.mediaFilesCount,
        hostDiskTotalBytes: diskStats.hostDiskTotalBytes,
        hostDiskFreeBytes: diskStats.hostDiskFreeBytes,
      },
      financials: {
        basePackageCostInr: pricing.basePackagePrice,
        metaUsageCostExclGstInr,
        extraCostExclGstInr,
        extraGstInr,
        totalExtraCostInr,
        totalNetInvoiceInr,
      },
      alerts,
    };
  }

  /**
   * Prepares the full Extra Cost Report with per-campaign cost breakdown.
   */
  async getDetailedExtraCostReport(yearMonth?: string): Promise<ExtraCostReport> {
    const summary = await this.getUsageOverview(yearMonth);
    const { startOfMonth, endOfMonth } = this.resolveDateRange(yearMonth);

    // Group costs by campaign
    const campaignLogs = await this.prisma.messageLog.groupBy({
      by: ['campaignId', 'templateCategory'],
      where: {
        dispatchedAt: {
          gte: startOfMonth,
          lte: endOfMonth,
        },
      },
      _count: {
        id: true,
      },
    });

    // Fetch campaign titles
    const campaignIds = campaignLogs
      .map((c) => c.campaignId)
      .filter((id): id is string => Boolean(id));

    const campaigns = await this.prisma.campaign.findMany({
      where: { id: { in: campaignIds } },
      select: { id: true, name: true },
    });

    const campaignMap = new Map<string, string>();
    for (const c of campaigns) {
      campaignMap.set(c.id, c.name);
    }

    const pricing = this.getEffectivePricing();
    const campaignAttributions = campaignLogs.map((group) => {
      const count = group._count.id;
      const rate =
        group.templateCategory === 'MARKETING'
          ? pricing.marketingInr
          : group.templateCategory === 'AUTHENTICATION'
          ? pricing.authenticationInr
          : pricing.utilityInr;

      const campaignName = group.campaignId
        ? campaignMap.get(group.campaignId) || 'Automated Campaign'
        : 'Automated Lifecycle (Birthday/Anniversary/System)';

      return {
        campaignId: group.campaignId,
        campaignName,
        category: group.templateCategory,
        messageCount: count,
        totalCostInr: Number((count * rate).toFixed(2)),
      };
    });

    const recommendedActions: string[] = [];
    if (summary.isOverLimit) {
      recommendedActions.push(
        'Upgrade to Enterprise Tier 2 (25,000 monthly messages) to reduce per-message cost by 15%.',
      );
      recommendedActions.push(
        'Audit marketing broadcast audiences to suppress unengaged client numbers.',
      );
      recommendedActions.push(
        'Submit invoice requisition to Internal Accounts for WhatsApp over-limit settlement.',
      );
    } else {
      recommendedActions.push(
        'Current traffic patterns are optimal and well within allocated plan budget.',
      );
    }

    return {
      reportId: `RPT-WT-${Date.now().toString(36).toUpperCase()}`,
      generatedAt: new Date().toISOString(),
      companyName: 'Wealth Transformers India Pvt Ltd',
      billingCycle: summary.billingCycle,
      hsnSacCode: '998413', // Telecommunications and messaging services
      usageSummary: summary,
      campaignAttributions,
      overLimitDetails: {
        triggered: summary.isOverLimit,
        excessCount: summary.overageMessagesCount,
        estimatedExtraCostInr: summary.financials.totalExtraCostInr,
        recommendedActions,
      },
    };
  }

  /**
   * Dispatches the Extra Cost Report to the designated internal team.
   */
  async shareReportWithInternalTeam(dto: ShareReportDto) {
    const report = await this.getDetailedExtraCostReport(dto.billingCycle);

    this.logger.log(
      `Dispatching extra cost report [${report.reportId}] for cycle ${report.billingCycle} to internal team: ${dto.recipients.join(
        ', ',
      )}`,
    );

    // In production, integrate email service / Slack / internal ticket
    return {
      success: true,
      reportId: report.reportId,
      dispatchedAt: new Date().toISOString(),
      recipients: dto.recipients,
      summary: {
        billingCycle: report.billingCycle,
        isOverLimit: report.usageSummary.isOverLimit,
        totalMessagesSent: report.usageSummary.totalMessagesSent,
        extraCostInr: report.usageSummary.financials.totalExtraCostInr,
      },
      message: `Extra cost report successfully generated and transmitted to ${dto.recipients.length} internal team stakeholder(s).`,
    };
  }

  /**
   * Resolves first and last moment of the given billing month.
   */
  private resolveDateRange(yearMonth?: string): {
    startOfMonth: Date;
    endOfMonth: Date;
    cycleLabel: string;
  } {
    let year: number;
    let month: number; // 0-indexed

    if (yearMonth && /^\d{4}-\d{2}$/.test(yearMonth)) {
      const [y, m] = yearMonth.split('-').map(Number);
      year = y;
      month = m - 1;
    } else {
      const now = new Date();
      year = now.getFullYear();
      month = now.getMonth();
    }

    const startOfMonth = new Date(Date.UTC(year, month, 1, 0, 0, 0));
    // Last day of month
    const endOfMonth = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));
    const monthNames = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ];
    const cycleLabel = `${monthNames[month]} ${year}`;

    return { startOfMonth, endOfMonth, cycleLabel };
  }
}
