import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { mapMetaStatusError } from './meta-error-mapper';
import { PrismaService } from '../prisma/prisma.service';
import { ConsentService } from '../consent/consent.service';
import { LlmReplyService } from '../chat/llm-reply.service';
import { ChatStorageService } from '../clients/chat-storage.service';
import { ChatEventsService } from '../clients/chat-events.service';
import { SettingsService } from '../settings/settings.service';
import {
  AUTO_REPLY_SETTING_KEY,
  normalizeAutoReplyConfig,
} from '../chat/auto-reply.config';
import { MetaMessagesAdapter } from '../templates/meta-messages.adapter';
import { RedisService } from '../redis/redis.service';
import { PqcColumnService } from '../crypto/pqc-column.service';
import * as crypto from 'crypto';
import { DeliveryStatus, ConsentStatus, ConsentSource } from '@prisma/client';

const STATUS_RANKS: Record<DeliveryStatus, number> = {
  QUEUED: 0,
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 4,
  UNDELIVERABLE: 5,
};

const DEFAULT_OPT_OUT_KEYWORDS = [
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'OPT OUT',
  'OPT-OUT',
  'OPTOUT',
  'CANCEL',
  'ROKO',
  'BAND KARO',
  'BANDH KARO',
  'THAMBA',
];
const STRICT_OPT_IN_KEYWORDS = [
  'START',
  'UNSTOP',
  'OPTIN',
  'OPT-IN',
  'SUBSCRIBE',
  'RESUME',
  'HAAN',
  'SHURU',
];

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhooksService.name);
  private static readonly MAX_CONCURRENT_WEBHOOKS = 10;
  private activeWebhooks = 0;
  private readonly webhookWaitQueue: Array<() => void> = [];
  private readonly drainWaiters: Array<() => void> = [];
  private retentionTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly consentService: ConsentService,
    private readonly llmReplyService: LlmReplyService,
    private readonly chatStorage: ChatStorageService,
    @Optional() private readonly chatEvents?: ChatEventsService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly metaAdapter?: MetaMessagesAdapter,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly pqcColumn?: PqcColumnService,
  ) {}

  onModuleInit(): void {
    // Run 12-month status-event retention cleanup daily (non-blocking unref'd timer)
    this.retentionTimer = setInterval(() => {
      void this.pruneOldStatusEvents(365);
    }, 24 * 60 * 60 * 1000);
    this.retentionTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
  }

  async pruneOldStatusEvents(retentionDays = 365): Promise<number> {
    if (!this.prisma.messageStatusEvent?.deleteMany) return 0;
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    try {
      const res = await this.prisma.messageStatusEvent.deleteMany({
        where: { occurredAt: { lt: cutoff } },
      });
      if (res.count > 0) {
        this.logger.log(`Pruned ${res.count} message_status_events older than ${retentionDays} days`);
      }
      return res.count;
    } catch (err: any) {
      this.logger.warn(`Failed to prune old message_status_events: ${err?.message || err}`);
      return 0;
    }
  }

  private maskPhone(phone: string): string {
    const clean = phone.trim();
    if (clean.length <= 4) return '****';
    const prefix = clean.startsWith('+') ? clean.slice(0, 3) : clean.slice(0, 2);
    return `${prefix}****${clean.slice(-4)}`;
  }

  private async acquireWebhookSlot(): Promise<void> {
    if (this.activeWebhooks < WebhooksService.MAX_CONCURRENT_WEBHOOKS) {
      this.activeWebhooks++;
      return;
    }
    await new Promise<void>((resolve) => this.webhookWaitQueue.push(resolve));
    this.activeWebhooks++;
  }

  private releaseWebhookSlot(): void {
    this.activeWebhooks = Math.max(0, this.activeWebhooks - 1);
    const next = this.webhookWaitQueue.shift();
    if (next) {
      next();
      return;
    }
    if (this.activeWebhooks === 0 && this.drainWaiters.length > 0) {
      while (this.drainWaiters.length > 0) {
        const waiter = this.drainWaiters.shift();
        waiter?.();
      }
    }
  }

  /**
   * Returns the current count of active and queued in-flight webhook jobs.
   */
  getInFlightCount(): number {
    return this.activeWebhooks + this.webhookWaitQueue.length;
  }

  /**
   * Waits until all in-flight webhooks drain or the bounded timeout expires.
   */
  async waitForInFlight(timeoutMs = 5000): Promise<{ drained: boolean; remaining: number }> {
    if (this.getInFlightCount() === 0) {
      return { drained: true, remaining: 0 };
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const idx = this.drainWaiters.indexOf(onDrained);
        if (idx !== -1) this.drainWaiters.splice(idx, 1);
        resolve();
      };
      const onDrained = () => finish();
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      this.drainWaiters.push(onDrained);
    });

    const remaining = this.getInFlightCount();
    return { drained: remaining === 0, remaining };
  }

  /**
   * Processes incoming Meta webhook payload asynchronously.
   * Handles delivery status updates (Property P3) and STOP keyword opt-outs.
   */
  async processWebhook(payload: any): Promise<void> {
    await this.acquireWebhookSlot();
    try {
      // 1. Save raw webhook event
      await this.prisma.webhookEvent.create({
        data: {
          rawPayload: payload as any,
          eventType: payload?.entry?.[0]?.changes?.[0]?.field || 'messages',
          expiresAt: new Date(Date.now() + 30 * 86400000), // 30 days retention
        },
      });

      const entries = payload?.entry || [];
      const tasks: Promise<void>[] = [];
      for (const entry of entries) {
        for (const change of entry.changes || []) {
          if (change.field === 'messages') {
            const value = change.value || {};
            for (const status of value.statuses || []) {
              tasks.push(this.handleStatusUpdate(status));
            }
            for (const msg of value.messages || []) {
              tasks.push(this.handleIncomingMessage(msg));
            }
          }
        }
      }
      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }
    } catch (err: any) {
      this.logger.error(`Error processing Meta webhook: ${err.message}`, err.stack);
    } finally {
      this.releaseWebhookSlot();
    }
  }

  /**
   * Monotonic delivery status updater (Property P3).
   * Ensures status never regresses (e.g. READ -> DELIVERED) while recording
   * every valid status event timestamp in message_status_events (zero PII).
   */
  async handleStatusUpdate(status: any): Promise<void> {
    const wamid = status.id;
    const incomingStatus = (status.status || '').toUpperCase() as DeliveryStatus;
    const parsedEpoch = parseInt(status.timestamp, 10);
    const timestamp = new Date(Number.isFinite(parsedEpoch) ? parsedEpoch * 1000 : Date.now());
    const firstError = Array.isArray(status.errors) ? status.errors[0] : undefined;
    const mappedError =
      incomingStatus === DeliveryStatus.FAILED || incomingStatus === DeliveryStatus.UNDELIVERABLE
        ? mapMetaStatusError(firstError)
        : null;

    if (!wamid || !STATUS_RANKS[incomingStatus]) return;

    if (this.redis) {
      const acquired = await this.redis.setNxPx(
        `wt:dedup:wamid:${wamid}:${incomingStatus}`,
        '1',
        300_000,
      );
      if (!acquired) {
        this.logger.debug(
          `Duplicate status webhook ignored for wamid ${wamid} (${incomingStatus})`,
        );
        return;
      }
    }

    const existingLog = await this.prisma.messageLog.findUnique({
      where: { metaMessageId: wamid },
    });

    if (!existingLog) {
      // Update custom message status in ChatStorageService
      const updatedClientId = await this.chatStorage.updateMessageStatusByWamid(
        wamid,
        incomingStatus,
        mappedError?.friendlyMessage,
      );
      if (updatedClientId) {
        await this.prisma.messageStatusEvent
          ?.create({
            data: {
              wamid,
              clientId: updatedClientId,
              status: incomingStatus,
              occurredAt: timestamp,
              errorCode: mappedError?.code ?? null,
              errorMessage: mappedError?.friendlyMessage ?? null,
            },
          })
          .catch(() => {});

        await this.prisma.client
          .updateMany({
            where: {
              id: updatedClientId,
              OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: timestamp } }],
            },
            data: { lastMessageStatus: incomingStatus },
          })
          .catch(() => {});
        this.chatEvents?.emit({
          type: 'message:status',
          clientId: updatedClientId,
          wamid,
          status: incomingStatus,
          timestamp: timestamp.toISOString(),
          errorCode: mappedError?.code,
          errorMessage: mappedError?.friendlyMessage,
        });
        this.logger.log(`Custom message status updated for ${wamid}: -> ${incomingStatus}`);
      } else {
        this.logger.debug(`No MessageLog or custom chat message found for wamid ${wamid}`);
      }
      return;
    }

    // Persist timeline event even if webhook arrived out of order (e.g. DELIVERED after READ)
    await this.prisma.messageStatusEvent
      ?.create({
        data: {
          wamid,
          clientId: existingLog.clientId,
          messageLogId: existingLog.id,
          status: incomingStatus,
          occurredAt: timestamp,
          errorCode: mappedError?.code ?? null,
          errorMessage: mappedError?.friendlyMessage ?? null,
        },
      })
      .catch(() => {});

    const currentRank = STATUS_RANKS[existingLog.deliveryStatus] || 0;
    const nextRank = STATUS_RANKS[incomingStatus];
    const isAmbiguousReconciliation =
      existingLog.deliveryStatus === DeliveryStatus.FAILED &&
      existingLog.errorCode === 'AMBIGUOUS_TIMEOUT' &&
      (incomingStatus === DeliveryStatus.SENT ||
        incomingStatus === DeliveryStatus.DELIVERED ||
        incomingStatus === DeliveryStatus.READ);

    // Monotonic guard: only update if next status rank is greater (or reconciling an AMBIGUOUS_TIMEOUT)
    if (nextRank > currentRank || isAmbiguousReconciliation) {
      const updateData: any = { deliveryStatus: incomingStatus };
      if (isAmbiguousReconciliation) {
        updateData.errorCode = null;
        updateData.errorMessage = null;
        updateData.failedAt = null;
      }
      if (incomingStatus === DeliveryStatus.SENT) updateData.sentAt = timestamp;
      if (incomingStatus === DeliveryStatus.DELIVERED) updateData.deliveredAt = timestamp;
      if (incomingStatus === DeliveryStatus.READ) updateData.readAt = timestamp;
      if (incomingStatus === DeliveryStatus.FAILED || incomingStatus === DeliveryStatus.UNDELIVERABLE) {
        updateData.failedAt = timestamp;
        if (mappedError) {
          updateData.errorCode = mappedError.code;
          updateData.errorMessage = mappedError.friendlyMessage;
        }
      }

      await Promise.all([
        this.prisma.messageLog.update({
          where: { id: existingLog.id },
          data: updateData,
        }),
        this.chatStorage
          .updateMessageStatusByWamid(wamid, incomingStatus, mappedError?.friendlyMessage)
          .catch(() => null),
        this.prisma.client
          .updateMany({
            where: {
              id: existingLog.clientId,
              OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: timestamp } }],
            },
            data: { lastMessageStatus: incomingStatus },
          })
          .catch(() => {}),
      ]);

      this.logger.log(`Status monotonic transition for ${wamid}: ${existingLog.deliveryStatus} -> ${incomingStatus}`);
      this.chatEvents?.emit({
        type: 'message:status',
        clientId: existingLog.clientId,
        wamid,
        status: incomingStatus,
        timestamp: timestamp.toISOString(),
        errorCode: mappedError?.code,
        errorMessage: mappedError?.friendlyMessage,
      });
      await this.redis?.invalidateCachePrefix('wt:cache:analytics:');
    }
  }

  /**
   * Handles incoming message text to detect STOP keywords and execute automated opt-out.
   */
  private async handleIncomingMessage(msg: any): Promise<void> {
    const wamid = msg?.id;
    if (wamid && this.redis) {
      const acquired = await this.redis.setNxPx(
        `wt:dedup:wamid:${wamid}`,
        '1',
        300_000,
      );
      if (!acquired) {
        this.logger.debug(`Duplicate inbound webhook ignored for wamid ${wamid}`);
        return;
      }
    }

    const rawBody = (msg?.text?.body || '').trim();
    const text = rawBody.toUpperCase();
    const fromPhone = `+${msg.from.replace(/^\+/, '')}`;
    const digits = fromPhone.replace(/[^\d]/g, '');
    const phoneCandidates = Array.from(
      new Set([
        fromPhone,
        digits,
        ...(digits.length >= 10 ? [`+91${digits.slice(-10)}`, digits.slice(-10)] : []),
      ]),
    );
    const phoneHash = this.pqcColumn?.computePhoneBlindIndex(fromPhone);
    const client = await this.prisma.client.findFirst({
      where: {
        OR: [
          ...(phoneHash ? [{ whatsappNumberHash: phoneHash }] : []),
          { whatsappNumber: { in: phoneCandidates } },
        ],
        deletedAt: null,
      },
      select: { id: true, fullName: true, whatsappNumber: true, communicationConsent: true },
    });

    if (client && rawBody.length > 0) {
      const now = new Date();
      const inboundItem = {
        id: crypto.randomUUID(),
        type: 'custom' as const,
        direction: 'inbound' as const,
        body: rawBody,
        status: 'RECEIVED',
        wamid: msg.id || undefined,
        timestamp: now.toISOString(),
      };
      await Promise.all([
        this.chatStorage.appendMessage(client.id, inboundItem),
        this.prisma.client.update({
          where: { id: client.id },
          data: {
            lastMessageAt: now,
            lastMessagePreview: rawBody.slice(0, 240),
            lastMessageDirection: 'inbound',
            lastMessageStatus: 'RECEIVED',
            unreadCount: { increment: 1 },
          },
        }),
      ]);
      this.chatEvents?.emit({
        type: 'message:new',
        clientId: client.id,
        message: inboundItem,
      });
    }

    const normalizedText = text
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const optOutKeywords = this.getDynamicOptOutKeywords();
    const matchedOptOut = optOutKeywords.find(
      (kw) => normalizedText === kw || normalizedText.startsWith(kw + ' '),
    );
    if (matchedOptOut) {
      this.logger.warn(`🛑 Opt-out keyword "${matchedOptOut}" received from ${this.maskPhone(fromPhone)}`);

      const result = await this.consentService.handleInboundOptOut({
        clientId: client?.id,
        whatsappNumber: fromPhone,
        keyword: matchedOptOut,
        messageText: rawBody,
      });

      // Send single automated STOP confirmation directly via MetaMessagesAdapter so it is not blocked by OPTED_OUT guard
      const autoReplyConfig = normalizeAutoReplyConfig(
        this.settingsService?.get(AUTO_REPLY_SETTING_KEY),
      );
      await this.sendConsentConfirmationReply(
        fromPhone,
        client?.id || result.clientId,
        autoReplyConfig.stopConfirmationMessage,
      );
      return;
    }

    const isOptIn =
      normalizedText === 'YES' ||
      STRICT_OPT_IN_KEYWORDS.some(
        (kw) => normalizedText === kw || normalizedText.startsWith(kw + ' '),
      );
    if (isOptIn) {
      this.logger.log(`✅ Inbound opt-in keyword "${normalizedText}" received from ${this.maskPhone(fromPhone)}`);
      if (client) {
        await this.consentService.optIn(
          client.id,
          `Inbound keyword trigger: ${normalizedText}`,
          ConsentSource.WHATSAPP_REPLY,
        );
        const autoReplyConfig = normalizeAutoReplyConfig(
          this.settingsService?.get(AUTO_REPLY_SETTING_KEY),
        );
        await this.sendConsentConfirmationReply(
          fromPhone,
          client.id,
          autoReplyConfig.startConfirmationMessage,
        );
      }
      return;
    }

    if (client?.communicationConsent === ConsentStatus.OPTED_OUT) {
      this.logger.log(
        `⏭️ Skipping automated LLM reply for OPTED_OUT client ${client.id} (${this.maskPhone(fromPhone)})`,
      );
      return;
    }

    if (rawBody.length > 0) {
      this.logger.log(`💬 Inbound customer query received from ${this.maskPhone(fromPhone)} (len=${rawBody.length})`);
      await this.llmReplyService.processInboundCustomerQuery(fromPhone, rawBody);
    }
  }

  private getDynamicOptOutKeywords(): string[] {
    const raw = this.settingsService?.get<Record<string, unknown> | string[]>('opt_out_keywords');
    const configured: string[] = Array.isArray(raw)
      ? raw.map((k) => String(k).trim().toUpperCase()).filter(Boolean)
      : raw && typeof raw === 'object'
        ? Object.values(raw)
            .flat()
            .map((k) => String(k).trim().toUpperCase())
            .filter(Boolean)
        : [];
    return Array.from(new Set([...DEFAULT_OPT_OUT_KEYWORDS, ...configured]));
  }

  private async sendConsentConfirmationReply(
    toPhone: string,
    clientId: string | undefined,
    body: string,
  ): Promise<void> {
    if (!this.metaAdapter) return;
    try {
      const dispatchResult = await this.metaAdapter.sendTextMessage(toPhone, body);
      if (clientId) {
        const now = new Date();
        const status = dispatchResult.success ? 'SENT' : 'FAILED';
        const replyItem = {
          id: crypto.randomUUID(),
          type: 'custom' as const,
          direction: 'outbound' as const,
          body,
          status,
          wamid: dispatchResult.wamid,
          errorMessage: dispatchResult.errorMessage,
          timestamp: now.toISOString(),
        };
        await Promise.all([
          this.chatStorage.appendMessage(clientId, replyItem),
          this.prisma.client
            .update({
              where: { id: clientId },
              data: {
                lastMessageAt: now,
                lastMessagePreview: body.slice(0, 240),
                lastMessageDirection: 'outbound',
                lastMessageStatus: status,
              },
            })
            .catch(() => {}),
        ]);
        this.chatEvents?.emit({
          type: 'message:new',
          clientId,
          message: replyItem,
        });
      }
    } catch (err: any) {
      this.logger.warn(`Failed to send consent confirmation reply to ${this.maskPhone(toPhone)}: ${err.message}`);
    }
  }
}
