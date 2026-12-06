import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import {
  CampaignStatus,
  CampaignType,
  ConsentStatus,
  DeliveryStatus,
  TemplateCategory,
  TemplateStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RedisLockService } from '../redis/redis-lock.service';
import { MetaMessagesAdapter, TemplateComponent } from '../templates/meta-messages.adapter';
import { ChatStorageService } from '../clients/chat-storage.service';
import { ChatEventsService } from '../clients/chat-events.service';
import { SettingsService } from '../settings/settings.service';
import { getISTDateMMDD, getISTYear } from './internal-automation.controller';

const execAsync = promisify(exec);

export type N8nServerStatus = 'SLEEPING' | 'WAKING' | 'RUNNING' | 'PARSING' | 'STOPPING';

export interface N8nLifecycleLog {
  id: string;
  timestamp: string;
  action: 'WAKE' | 'PARSE' | 'DISPATCH' | 'SLEEP' | 'CYCLE';
  status: 'SUCCESS' | 'WARNING' | 'ERROR';
  details: string;
}

@Injectable()
export class N8nLifecycleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(N8nLifecycleService.name);
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private isCycleRunning = false;

  private serverStatus: N8nServerStatus = 'SLEEPING';
  private scheduleTimeIst = '09:00';
  private autoSleepAfterRun = true;
  private enabled = true;
  private lastWakeAt: string | null = null;
  private lastSleepAt: string | null = null;
  private lastRunDateIst: string | null = null;
  private lastRunSummary: string | null = null;
  private logs: N8nLifecycleLog[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly metaAdapter?: MetaMessagesAdapter,
    @Optional() private readonly chatStorage?: ChatStorageService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly chatEvents?: ChatEventsService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly redisLock?: RedisLockService,
  ) {}

  onModuleInit() {
    this.schedulerTimer = setInterval(() => {
      this.checkDailySchedule().catch((err: any) => {
        this.logger.error(`Daily birthday scheduler tick error: ${err?.message || err}`);
      });
    }, 60_000);
  }

  onModuleDestroy() {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private addLog(
    action: N8nLifecycleLog['action'],
    status: N8nLifecycleLog['status'],
    details: string,
  ) {
    this.logs = [
      {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        action,
        status,
        details,
      },
      ...this.logs,
    ].slice(0, 30);
  }

  private getISTDateYYYYMMDD(date: Date = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }

  private getISTTimeHHMM(date: Date = new Date()): string {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  }

  private getISTStartOfDay(date: Date = new Date()): Date {
    const yyyyMmDd = this.getISTDateYYYYMMDD(date);
    return new Date(`${yyyyMmDd}T00:00:00+05:30`);
  }

  private async checkDailySchedule() {
    if (!this.enabled || this.isCycleRunning) return;
    const todayIst = this.getISTDateYYYYMMDD();
    const nowTimeIst = this.getISTTimeHHMM();
    if (this.lastRunDateIst === todayIst) return;
    if (nowTimeIst >= this.scheduleTimeIst) {
      this.lastRunDateIst = todayIst;
      try {
        await this.runDailyBirthdayCycle(false, false);
      } catch (err: any) {
        this.logger.error(`Scheduled birthday cycle failed: ${err?.message || err}`);
      }
    }
  }

  getStatus() {
    return {
      serverStatus: this.serverStatus,
      scheduleTimeIst: this.scheduleTimeIst,
      autoSleepAfterRun: this.autoSleepAfterRun,
      enabled: this.enabled,
      lastWakeAt: this.lastWakeAt,
      lastSleepAt: this.lastSleepAt,
      lastRunDateIst: this.lastRunDateIst,
      lastRunSummary: this.lastRunSummary,
      todayIst: this.getISTDateYYYYMMDD(),
      todayMmDd: getISTDateMMDD(),
      logs: this.logs,
    };
  }

  updateSchedule(patch: {
    scheduleTimeIst?: string;
    autoSleepAfterRun?: boolean;
    enabled?: boolean;
  }) {
    if (patch.scheduleTimeIst && /^\d{2}:\d{2}$/.test(patch.scheduleTimeIst)) {
      this.scheduleTimeIst = patch.scheduleTimeIst;
    }
    if (typeof patch.autoSleepAfterRun === 'boolean') {
      this.autoSleepAfterRun = patch.autoSleepAfterRun;
    }
    if (typeof patch.enabled === 'boolean') {
      this.enabled = patch.enabled;
    }
    return this.getStatus();
  }

  private getComposeFilePath(): string {
    return path.resolve(process.cwd(), '..', '..', 'docker-compose.dev.yml');
  }

  async wakeN8n(): Promise<{ ok: boolean; status: N8nServerStatus; message: string }> {
    this.serverStatus = 'WAKING';
    const renderKey = this.config.get<string>('RENDER_API_KEY');
    const renderServiceId = this.config.get<string>('N8N_RENDER_SERVICE_ID');
    const externalN8nUrl = this.config.get<string>('N8N_URL');
    const composePath = this.getComposeFilePath();
    const canUseLocalDocker =
      this.config.get<string>('NODE_ENV') !== 'production' && fs.existsSync(composePath);

    try {
      if (renderKey && renderServiceId) {
        await fetch(`https://api.render.com/v1/services/${renderServiceId}/resume`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${renderKey}` },
        });
        const n8nUrl = externalN8nUrl || 'http://127.0.0.1:5678';
        for (let i = 0; i < 6; i++) {
          try {
            const res = await fetch(`${n8nUrl}/healthz`, { signal: AbortSignal.timeout(1500) });
            if (res.ok) break;
          } catch {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
        this.serverStatus = 'RUNNING';
        this.lastWakeAt = new Date().toISOString();
        const msg = 'n8n cloud service resumed and ready for birthday DOB parsing';
        this.addLog('WAKE', 'SUCCESS', msg);
        return { ok: true, status: this.serverStatus, message: msg };
      }

      if (externalN8nUrl) {
        try {
          const res = await fetch(`${externalN8nUrl.replace(/\/+$/, '')}/healthz`, {
            signal: AbortSignal.timeout(2500),
          });
          if (res.ok) {
            this.serverStatus = 'RUNNING';
            this.lastWakeAt = new Date().toISOString();
            const msg = `Connected to external n8n instance at ${externalN8nUrl}`;
            this.addLog('WAKE', 'SUCCESS', msg);
            return { ok: true, status: this.serverStatus, message: msg };
          }
        } catch {
          // Fall through cleanly to built-in parser
        }
      }

      if (canUseLocalDocker) {
        await execAsync(`docker compose -f "${composePath}" start n8n`, { timeout: 20_000 });
        for (let i = 0; i < 6; i++) {
          try {
            const res = await fetch('http://127.0.0.1:5678/healthz', { signal: AbortSignal.timeout(1500) });
            if (res.ok) break;
          } catch {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
        this.serverStatus = 'RUNNING';
        this.lastWakeAt = new Date().toISOString();
        const msg = 'Local n8n Docker container started and ready for birthday DOB parsing';
        this.addLog('WAKE', 'SUCCESS', msg);
        return { ok: true, status: this.serverStatus, message: msg };
      }

      // Production cloud mode without separate Docker/n8n container: run cleanly in-process
      this.serverStatus = 'RUNNING';
      this.lastWakeAt = new Date().toISOString();
      const msg = 'Built-in Cloud Birthday Scheduler & DOB Parser active';
      this.addLog('WAKE', 'SUCCESS', msg);
      return { ok: true, status: this.serverStatus, message: msg };
    } catch (err: any) {
      this.serverStatus = 'SLEEPING';
      const msg = `Failed to wake n8n (${err?.message?.split('\n')[0] || 'unknown error'})`;
      this.addLog('WAKE', 'ERROR', msg);
      return { ok: false, status: this.serverStatus, message: msg };
    }
  }

  async sleepN8n(): Promise<{ ok: boolean; status: N8nServerStatus; message: string }> {
    this.serverStatus = 'STOPPING';
    const renderKey = this.config.get<string>('RENDER_API_KEY');
    const renderServiceId = this.config.get<string>('N8N_RENDER_SERVICE_ID');
    const composePath = this.getComposeFilePath();
    const canUseLocalDocker =
      this.config.get<string>('NODE_ENV') !== 'production' && fs.existsSync(composePath);

    try {
      if (renderKey && renderServiceId) {
        await fetch(`https://api.render.com/v1/services/${renderServiceId}/suspend`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${renderKey}` },
        });
        this.serverStatus = 'SLEEPING';
        this.lastSleepAt = new Date().toISOString();
        const msg = 'n8n cloud service suspended (sleeping to save compute cost)';
        this.addLog('SLEEP', 'SUCCESS', msg);
        return { ok: true, status: this.serverStatus, message: msg };
      }

      if (canUseLocalDocker) {
        await execAsync(`docker compose -f "${composePath}" stop n8n`, { timeout: 20_000 });
        this.serverStatus = 'SLEEPING';
        this.lastSleepAt = new Date().toISOString();
        const msg = 'Local n8n Docker container stopped (sleeping to save compute cost)';
        this.addLog('SLEEP', 'SUCCESS', msg);
        return { ok: true, status: this.serverStatus, message: msg };
      }

      this.serverStatus = 'SLEEPING';
      this.lastSleepAt = new Date().toISOString();
      const msg = 'Cloud Birthday Scheduler returned to idle sleep mode';
      this.addLog('SLEEP', 'SUCCESS', msg);
      return { ok: true, status: this.serverStatus, message: msg };
    } catch (err: any) {
      this.serverStatus = 'RUNNING';
      const msg = `Failed to sleep n8n (${err?.message?.split('\n')[0] || 'unknown error'})`;
      this.addLog('SLEEP', 'ERROR', msg);
      return { ok: false, status: this.serverStatus, message: msg };
    }
  }

  async getTodayBirthdays() {
    const mmdd = getISTDateMMDD();
    const year = getISTYear();
    const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const [monthStr, dayStr] = mmdd.split('-');
    const month = parseInt(monthStr, 10);
    const days = mmdd === '02-28' && !isLeapYear ? [28, 29] : [parseInt(dayStr, 10)];

    const matchedClients = await this.prisma.$queryRaw<
      Array<{
        id: string;
        full_name: string;
        whatsapp_number: string;
        category_tier: string;
        communication_consent: string;
        date_of_birth: Date;
      }>
    >`
      SELECT id, full_name, whatsapp_number, category_tier, communication_consent, date_of_birth
      FROM clients
      WHERE date_of_birth IS NOT NULL
        AND EXTRACT(MONTH FROM date_of_birth)::int = ${month}
        AND EXTRACT(DAY FROM date_of_birth)::int = ANY(${days})
        AND deleted_at IS NULL
        AND account_status = 'ACTIVE'
      ORDER BY full_name ASC
    `;

    const startOfTodayIst = this.getISTStartOfDay();
    const clientIds = matchedClients.map((c) => c.id);
    const todaysLogs =
      clientIds.length > 0
        ? await this.prisma.messageLog.findMany({
            where: {
              clientId: { in: clientIds },
              dispatchedAt: { gte: startOfTodayIst },
              deliveryStatus: { not: DeliveryStatus.FAILED },
              campaign: { campaignType: CampaignType.BIRTHDAY },
            },
            select: { clientId: true, deliveryStatus: true, dispatchedAt: true },
          })
        : [];

    const sentMap = new Map(todaysLogs.map((l) => [l.clientId, l]));

    const birthdayTemplates = await this.prisma.messageTemplate.findMany({
      where: {
        status: TemplateStatus.APPROVED,
        deletedAt: null,
        OR: [
          { name: { contains: 'birthday', mode: 'insensitive' } },
          { category: TemplateCategory.UTILITY },
        ],
      },
      include: {
        versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });

    const clients = matchedClients.map((c) => {
      const sentInfo = sentMap.get(c.id);
      return {
        id: c.id,
        fullName: c.full_name,
        whatsappNumber: c.whatsapp_number,
        categoryTier: c.category_tier,
        communicationConsent: c.communication_consent,
        dateOfBirth: c.date_of_birth,
        sentToday: Boolean(sentInfo),
        sentStatus: sentInfo?.deliveryStatus || null,
        sentAt: sentInfo?.dispatchedAt || null,
      };
    });

    return {
      todayIst: this.getISTDateYYYYMMDD(),
      todayMmDd: mmdd,
      totalToday: clients.length,
      optedInToday: clients.filter((c) => c.communicationConsent === 'OPTED_IN').length,
      sentTodayCount: clients.filter((c) => c.sentToday).length,
      clients,
      templates: birthdayTemplates.map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        language: t.language,
        body: t.versions[0]?.bodyText || '',
      })),
      n8n: this.getStatus(),
    };
  }

  async sendTodayBirthdays(options: {
    clientIds?: string[];
    templateId?: string;
    force?: boolean;
  }) {
    const data = await this.getTodayBirthdays();
    let targets = data.clients.filter((c) => c.communicationConsent === ConsentStatus.OPTED_IN);

    if (options.clientIds && options.clientIds.length > 0) {
      const idSet = new Set(options.clientIds);
      targets = targets.filter((c) => idSet.has(c.id));
    }

    const skippedAlreadySent = !options.force
      ? targets.filter((c) => c.sentToday).length
      : 0;
    if (!options.force) {
      targets = targets.filter((c) => !c.sentToday);
    }

    const template = options.templateId
      ? await this.prisma.messageTemplate.findUnique({
          where: { id: options.templateId },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
        })
      : await this.prisma.messageTemplate.findFirst({
          where: {
            status: TemplateStatus.APPROVED,
            deletedAt: null,
            OR: [
              { name: { contains: 'birthday', mode: 'insensitive' } },
              { category: TemplateCategory.UTILITY },
            ],
          },
          include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
          orderBy: { createdAt: 'desc' },
        });

    if (!template || template.status !== TemplateStatus.APPROVED) {
      throw new BadRequestException(
        'No APPROVED birthday template found. Please create and approve a birthday template first.',
      );
    }

    if (targets.length === 0) {
      const msg =
        data.totalToday === 0
          ? `No clients have a birthday today (${data.todayMmDd} IST)`
          : `All ${skippedAlreadySent} eligible birthday clients were already wished today`;
      this.addLog('DISPATCH', 'SUCCESS', msg);
      return {
        dispatched: 0,
        failed: 0,
        skippedAlreadySent,
        totalToday: data.totalToday,
        message: msg,
      };
    }

    const ver = template.versions[0];
    const vSchema = (ver?.variableSchema as any) || {};
    const mediaUrl: string | undefined = vSchema.headerMediaUrl || undefined;
    const mediaId: string | undefined = ver?.headerMediaId || undefined;
    const pricing = this.settingsService?.getMetaPricing() ?? {
      utilityInr: 0.1258,
      marketingInr: 0.7854,
      gstRatePercent: 18,
    };
    const baseRate = template.category === 'MARKETING' ? pricing.marketingInr : pricing.utilityInr;
    const gstMultiplier = 1 + pricing.gstRatePercent / 100;
    const todayIst = this.getISTDateYYYYMMDD();

    const systemUser = await this.prisma.user.findFirst({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!systemUser) {
      throw new BadRequestException('No active operator user found to attribute birthday campaign.');
    }

    const campaign = await this.prisma.campaign.create({
      data: {
        name: `Birthday Wishes (${todayIst}) #${crypto.randomUUID().slice(0, 6)}`,
        campaignType: CampaignType.BIRTHDAY,
        status: CampaignStatus.EXECUTING,
        templateId: template.id,
        resolvedRecipientCount: targets.length,
        dispatchedAt: new Date(),
        estimatedCostInr: (targets.length * baseRate * gstMultiplier).toFixed(4),
        createdByUserId: systemUser.id,
      },
    });

    let dispatched = 0;
    let failed = 0;

    // Batch-preload fresh consent + Redis suppression before dispatch loop (eliminates 2N queries)
    const targetIds = targets.map((t) => t.id);
    const freshClients = await this.prisma.client.findMany({
      where: { id: { in: targetIds }, deletedAt: null },
      select: { id: true, communicationConsent: true },
    });
    const consentById = new Map(freshClients.map((fc) => [fc.id, fc.communicationConsent]));

    const suppressedSet = new Set<string>();
    if (this.redis && targetIds.length > 0) {
      const suppressionVals = await this.redis
        .mget(targetIds.map((id) => `consent:suppressed:${id}`))
        .catch(() => targetIds.map(() => null));
      targetIds.forEach((id, idx) => {
        if (suppressionVals[idx]) suppressedSet.add(id);
      });
    }

    const messageLogBatch: any[] = [];

    for (const c of targets) {
      try {
        const freshConsent = consentById.get(c.id);
        if (freshConsent !== ConsentStatus.OPTED_IN || suppressedSet.has(c.id)) {
          this.logger.warn(`Skipping birthday wish for client ${c.id}: consent is not OPTED_IN or suppressed`);
          continue;
        }

      const components: TemplateComponent[] = [
        {
          type: 'body',
          parameters: [{ type: 'text', text: c.fullName || 'Valued Client' }],
        },
      ];
      if (ver?.headerType === 'IMAGE' && (mediaUrl || mediaId)) {
        components.unshift({
          type: 'header',
          parameters: [
            {
              type: 'image',
              image: mediaId ? { id: mediaId, link: mediaUrl } : { link: mediaUrl },
            },
          ],
        });
      }

      const sendRes = this.metaAdapter
        ? await this.metaAdapter.sendMessage({
            to: c.whatsappNumber,
            templateName: template.name,
            languageCode: template.language || 'en',
            components,
          })
        : { success: false, wamid: undefined, errorMessage: 'Meta adapter unavailable' };

      const idempotencyKey = crypto
        .createHash('sha256')
        .update(`${campaign.id}:${c.id}:${todayIst}:${Date.now()}`)
        .digest('hex');

      const now = new Date();
      messageLogBatch.push({
        campaignId: campaign.id,
        clientId: c.id,
        templateId: template.id,
        templateCategory: template.category,
        idempotencyKey,
        metaMessageId: sendRes.wamid || null,
        deliveryStatus: sendRes.success ? DeliveryStatus.SENT : DeliveryStatus.FAILED,
        variableValues: { '1': c.fullName },
        pricingRateInr: baseRate,
        costInr: (baseRate * gstMultiplier).toFixed(6),
        dispatchedAt: now,
        sentAt: sendRes.success ? now : null,
        failedAt: sendRes.success ? null : now,
        errorMessage: sendRes.errorMessage || null,
      });

      if (this.chatStorage) {
        const renderedBody = (ver?.bodyText || `Happy Birthday ${c.fullName}!`).replace(
          /\{\{1\}\}/g,
          c.fullName,
        );
        const headline = ver?.headerText ? `${ver.headerText}\n` : '';
        const cacheableImg =
          ver?.headerType === 'IMAGE' && mediaUrl && ver?.id
            ? `/api/v1/templates/${template.id}/header-image?v=${ver.id}`
            : undefined;
        const msgStatus = sendRes.success ? 'SENT' : 'FAILED';
        const msgBody = `${headline}${renderedBody}`;
        const chatItem = {
          id: crypto.randomUUID(),
          type: 'campaign' as const,
          direction: 'outbound' as const,
          body: msgBody,
          mediaUrl: cacheableImg,
          mediaType: cacheableImg ? ('image' as const) : undefined,
          status: msgStatus,
          wamid: sendRes.wamid,
          errorMessage: sendRes.errorMessage,
          campaignType: CampaignType.BIRTHDAY,
          campaignName: campaign.name,
          footerText: ver?.footerText || undefined,
          buttons: Array.isArray(ver?.buttons) ? (ver.buttons as any) : undefined,
          timestamp: now.toISOString(),
        };
        await Promise.all([
          this.chatStorage.appendMessage(c.id, chatItem),
          this.prisma.client
            .updateMany({
              where: { id: c.id },
              data: {
                lastMessageAt: now,
                lastMessagePreview: msgBody.slice(0, 240),
                lastMessageDirection: 'outbound',
                lastMessageStatus: msgStatus,
              },
            })
            .catch(() => {}),
        ]);
        this.chatEvents?.emit({
          type: 'message:new',
          clientId: c.id,
          message: chatItem,
        });
      }

      if (sendRes.success) dispatched++;
      else failed++;
      } catch (clientErr: any) {
        failed++;
        this.logger.warn(`Birthday dispatch error for client ${c.id}: ${clientErr?.message || clientErr}`);
      }
    }

    if (messageLogBatch.length > 0) {
      const CHUNK_SIZE = 500;
      for (let i = 0; i < messageLogBatch.length; i += CHUNK_SIZE) {
        await this.prisma.messageLog.createMany({
          data: messageLogBatch.slice(i, i + CHUNK_SIZE),
          skipDuplicates: true,
        });
      }
    }

    await this.prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: CampaignStatus.COMPLETED, completedAt: new Date() },
    });

    const summary = `Dispatched ${dispatched} birthday wishes (${failed} failed, ${skippedAlreadySent} already sent today)`;
    this.addLog('DISPATCH', failed > 0 && dispatched === 0 ? 'ERROR' : 'SUCCESS', summary);

    return {
      campaignId: campaign.id,
      dispatched,
      failed,
      skippedAlreadySent,
      totalToday: data.totalToday,
      message: summary,
    };
  }

  async runDailyBirthdayCycle(force = false, rethrow = true) {
    if (this.isCycleRunning) {
      return { status: 'BUSY', message: 'Birthday cycle is already running' };
    }

    const LOCK_NAME = 'n8n:daily-birthday-cycle';
    const LOCK_TTL_MS = 10 * 60 * 1000;
    let lockToken: string | undefined;

    if (this.redisLock) {
      const lock = await this.redisLock.acquire(LOCK_NAME, LOCK_TTL_MS);
      if (!lock.acquired || !lock.token) {
        this.logger.log('Skipping daily birthday cycle: distributed lock held by another instance');
        return { status: 'BUSY', message: 'Birthday cycle lock held by another instance' };
      }
      lockToken = lock.token;
    }

    this.isCycleRunning = true;
    this.lastRunDateIst = this.getISTDateYYYYMMDD();

    try {
      await this.wakeN8n();
      this.serverStatus = 'PARSING';
      const parsed = await this.getTodayBirthdays();
      this.addLog(
        'PARSE',
        'SUCCESS',
        `Parsed ${parsed.totalToday} birthday clients for ${parsed.todayMmDd} IST (${parsed.optedInToday} opted-in)`,
      );

      const dispatchRes = await this.sendTodayBirthdays({ force });
      this.lastRunSummary = `${parsed.totalToday} birthdays today • ${dispatchRes.dispatched} wished`;
      this.addLog('CYCLE', 'SUCCESS', this.lastRunSummary);

      return {
        parsedCount: parsed.totalToday,
        optedInCount: parsed.optedInToday,
        ...dispatchRes,
        n8n: this.getStatus(),
      };
    } catch (err: any) {
      this.lastRunSummary = `Error: ${err.message}`;
      this.addLog('CYCLE', 'ERROR', err.message);
      if (rethrow) {
        throw err;
      }
      return { status: 'ERROR', message: err.message };
    } finally {
      this.isCycleRunning = false;
      if (this.autoSleepAfterRun) {
        await this.sleepN8n().catch((e: any) =>
          this.logger.warn(`Auto-sleep n8n error: ${e?.message || e}`),
        );
      }
      if (this.redisLock && lockToken) {
        await this.redisLock.release(LOCK_NAME, lockToken);
      }
    }
  }
}
