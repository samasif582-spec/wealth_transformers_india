import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditActionType, ConsentStatus, TemplateCategory } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MetaMessagesAdapter } from '../templates/meta-messages.adapter';
import { ChatStorageService } from '../clients/chat-storage.service';
import { SettingsService } from '../settings/settings.service';
import { PqcColumnService } from '../crypto/pqc-column.service';
import {
  AUTO_REPLY_SETTING_KEY,
  AutoReplyConfig,
  DEFAULT_AUTO_REPLY_CONFIG,
  normalizeAutoReplyConfig,
} from './auto-reply.config';
import * as crypto from 'crypto';

export interface ChatTurnContext {
  turnCount: number;
  isEscalated: boolean;
  history: Array<{
    role: 'user' | 'assistant';
    text: string;
    timestamp: number;
  }>;
}

@Injectable()
export class LlmReplyService {
  private readonly logger = new Logger(LlmReplyService.name);
  private readonly MAX_UNESCORTED_TURNS = 3;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly metaAdapter: MetaMessagesAdapter,
    private readonly config: ConfigService,
    private readonly chatStorage: ChatStorageService,
    @Optional() private readonly settingsService?: SettingsService,
    @Optional() private readonly pqcColumn?: PqcColumnService,
  ) {}

  private maskPhone(phone: string): string {
    const clean = phone.trim();
    if (clean.length <= 4) return '****';
    const prefix = clean.startsWith('+') ? clean.slice(0, 3) : clean.slice(0, 2);
    return `${prefix}****${clean.slice(-4)}`;
  }

  getActiveConfig(): AutoReplyConfig {
    const stored = this.settingsService?.get<AutoReplyConfig>(AUTO_REPLY_SETTING_KEY);
    return stored ? normalizeAutoReplyConfig(stored) : DEFAULT_AUTO_REPLY_CONFIG;
  }

  simulateQuery(
    messageText: string,
    turnCount = 1,
  ): {
    matchedRule: string;
    escalated: boolean;
    replyText: string;
    enabled: boolean;
  } {
    const activeConfig = this.getActiveConfig();
    if (!activeConfig.enabled) {
      return {
        matchedRule: 'DISABLED',
        escalated: false,
        replyText: '',
        enabled: false,
      };
    }

    const trimmed = messageText.trim();
    const upperText = trimmed.toUpperCase();
    const hasSensitiveKeyword = activeConfig.escalationKeywords.some((kw) =>
      upperText.includes(kw.toUpperCase()),
    );
    const exceedsDepthThreshold = turnCount >= activeConfig.maxUnescortedTurns;

    if (hasSensitiveKeyword || exceedsDepthThreshold) {
      return {
        matchedRule: hasSensitiveKeyword ? 'ESCALATION_KEYWORD' : 'DEPTH_LIMIT',
        escalated: true,
        replyText: activeConfig.escalationMessage,
        enabled: true,
      };
    }

    const match = this.matchConfiguredReply(trimmed, activeConfig);
    return {
      matchedRule: match.matchedRule,
      escalated: false,
      replyText: match.replyText,
      enabled: true,
    };
  }

  /**
   * Processes inbound WhatsApp user query with conversational turn tracking,
   * LLM FAQ generation, and depth-based authority escalation.
   */
  async processInboundCustomerQuery(fromPhone: string, messageText: string): Promise<{
    handled: boolean;
    escalated: boolean;
    replyText: string;
    turnCount: number;
  }> {
    const redisClient = this.redis.getClient();
    const phoneDigest = crypto.createHash('sha256').update(fromPhone.trim()).digest('hex');
    const redisKey = `whatsapp:chat:ctx:${phoneDigest}`;

    // 1. Fetch current conversation context
    let ctx: ChatTurnContext = {
      turnCount: 0,
      isEscalated: false,
      history: [],
    };

    try {
      const raw = await redisClient.get(redisKey);
      if (raw) {
        ctx = JSON.parse(raw);
      }
    } catch (err: any) {
      this.logger.warn(`Could not read chat context from Redis: ${err.message}`);
    }

    ctx.turnCount += 1;
    ctx.history.push({
      role: 'user',
      text: messageText,
      timestamp: Date.now(),
    });

    const activeConfig = this.getActiveConfig();
    if (!activeConfig.enabled) {
      this.logger.log(`Auto-reply is disabled in settings; skipping inbound reply for ${this.maskPhone(fromPhone)}`);
      return {
        handled: false,
        escalated: false,
        replyText: '',
        turnCount: ctx.turnCount,
      };
    }

    const upperText = messageText.toUpperCase();
    const hasSensitiveKeyword = activeConfig.escalationKeywords.some((kw) =>
      upperText.includes(kw.toUpperCase()),
    );
    const exceedsDepthThreshold = ctx.turnCount >= activeConfig.maxUnescortedTurns;

    let replyText = '';
    let shouldEscalate = false;

    // 2. Check if already escalated or requires immediate authority escalation
    if (ctx.isEscalated || hasSensitiveKeyword || exceedsDepthThreshold) {
      shouldEscalate = true;
      ctx.isEscalated = true;
      replyText = activeConfig.escalationMessage;

      this.logger.warn(
        `🚨 Inbound query from ${this.maskPhone(fromPhone)} escalated to authority (Turn: ${ctx.turnCount}, Keyword: ${hasSensitiveKeyword}, Deep: ${exceedsDepthThreshold})`,
      );

      // Audit log entry for compliance tracking
      await this.recordEscalationAudit(fromPhone, messageText, ctx.turnCount, hasSensitiveKeyword ? 'SENSITIVE_KEYWORD' : 'CONVERSATION_DEPTH_LIMIT');
    } else {
      // 3. Generate knowledgeable, brand-aligned assistant reply
      replyText = await this.generateLlmResponse(messageText, ctx.history, activeConfig);
    }

    // 4. Record bot response in context and update Redis (24-hour expiration)
    ctx.history.push({
      role: 'assistant',
      text: replyText,
      timestamp: Date.now(),
    });

    try {
      await redisClient.set(redisKey, JSON.stringify(ctx), 'EX', 86400); // 24 hours
    } catch (err: any) {
      this.logger.warn(`Could not save chat context to Redis: ${err.message}`);
    }

    // 4.5 Defense-in-depth: abort if client is OPTED_OUT in DB or suppressed in Redis
    const normalized = `+${fromPhone.replace(/^\+/, '')}`;
    const digits = normalized.replace(/[^\d]/g, '');
    const phoneCandidates = Array.from(
      new Set([
        fromPhone,
        normalized,
        digits,
        ...(digits.length >= 10 ? [`+91${digits.slice(-10)}`, digits.slice(-10)] : []),
      ]),
    );
    const phoneHash = this.pqcColumn?.computePhoneBlindIndex(fromPhone);
    const targetClient = await this.prisma.client.findFirst({
      where: {
        OR: [
          ...(phoneHash ? [{ whatsappNumberHash: phoneHash }] : []),
          { whatsappNumber: { in: phoneCandidates } },
        ],
        deletedAt: null,
      },
      select: { id: true, communicationConsent: true },
    });
    if (targetClient) {
      const isSuppressed = await redisClient.get(`consent:suppressed:${targetClient.id}`).catch(() => null);
      if (targetClient.communicationConsent === ConsentStatus.OPTED_OUT || isSuppressed) {
        this.logger.warn(`Aborting LLM auto-reply for OPTED_OUT client ${targetClient.id} (${this.maskPhone(fromPhone)})`);
        return {
          handled: false,
          escalated: false,
          replyText: '',
          turnCount: ctx.turnCount,
        };
      }
    }

    // 5. Dispatch reply via Meta WhatsApp Cloud API
    const dispatchResult = await this.metaAdapter.sendTextMessage(fromPhone, replyText);

    // 6. Record in MessageLog for billing & audit
    await this.recordServiceMessageLog(fromPhone, replyText, dispatchResult.wamid);

    return {
      handled: true,
      escalated: shouldEscalate,
      replyText,
      turnCount: ctx.turnCount,
    };
  }

  /**
   * Generates helpful, compliant assistant responses representing Wealth Transformers India Pvt Ltd.
   * Uses configured FAQ/greeting rules first, then optional OpenAI fallback when OPENAI_API_KEY is set.
   */
  private async generateLlmResponse(
    userQuery: string,
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    activeConfig: AutoReplyConfig = this.getActiveConfig(),
  ): Promise<string> {
    const matched = this.matchConfiguredReply(userQuery, activeConfig);
    if (matched.matchedRule !== 'fallback') {
      return matched.replyText;
    }

    const openAiKey = (this.config.get<string>('OPENAI_API_KEY') || process.env['OPENAI_API_KEY'] || '').trim();
    if (!openAiKey) {
      return matched.replyText;
    }

    try {
      const model = this.config.get<string>('OPENAI_MODEL') || 'gpt-4o-mini';
      const messages = [
        {
          role: 'system',
          content:
            'You are a polite, concise WhatsApp client support assistant for Wealth Transformers India Pvt Ltd. Never give stock tips, guaranteed returns, or F&O advice; direct advisory or compliance queries to the support desk.',
        },
        ...history.slice(-6).map((h) => ({ role: h.role, content: h.text })),
        { role: 'user', content: userQuery },
      ];
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${openAiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, messages, max_tokens: 220, temperature: 0.3 }),
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const json = (await res.json()) as any;
        const aiText = json?.choices?.[0]?.message?.content?.trim();
        if (aiText) return aiText;
      }
    } catch (err: any) {
      this.logger.warn(`LLM fallback failed, using configured fallbackMessage: ${err?.message || err}`);
    }

    return matched.replyText;
  }

  private matchConfiguredReply(
    userQuery: string,
    activeConfig: AutoReplyConfig,
  ): { matchedRule: string; replyText: string } {
    const q = userQuery.toLowerCase().trim();

    const matchedGreeting = activeConfig.greetingTriggers.find((trigger) => {
      const normalized = trigger.toLowerCase().trim();
      if (!normalized) return false;
      return (
        q === normalized ||
        q.startsWith(`${normalized} `) ||
        q.startsWith(`${normalized},`) ||
        q.startsWith(`${normalized}!`)
      );
    });
    if (matchedGreeting) {
      return {
        matchedRule: `GREETING:${matchedGreeting}`,
        replyText: activeConfig.greetingMessage,
      };
    }

    for (const rule of activeConfig.faqRules) {
      if (!rule.enabled) continue;
      const hit = rule.keywords.find((kw) => {
        const normalized = kw.toLowerCase().trim();
        return normalized.length > 0 && q.includes(normalized);
      });
      if (hit) {
        return {
          matchedRule: `FAQ:${rule.title}`,
          replyText: rule.response,
        };
      }
    }

    return {
      matchedRule: 'FALLBACK',
      replyText: activeConfig.fallbackMessage,
    };
  }

  /**
   * Records an audit log entry for compliance review when a customer conversation is escalated.
   */
  private async recordEscalationAudit(
    phone: string,
    query: string,
    turnCount: number,
    reason: string,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actionType: AuditActionType.UPDATE,
          resourceType: 'InboundChat',
          ipAddress: '127.0.0.1',
          metadata: {
            action: 'CHAT_ESCALATED_TO_AUTHORITY',
            phone,
            triggerReason: reason,
            turnCount,
            lastCustomerQuery: query,
            escalatedAt: new Date().toISOString(),
          },
        },
      });
    } catch (err: any) {
      this.logger.error(`Could not write audit log for chat escalation: ${err.message}`);
    }
  }

  /**
   * Records outbound auto-reply in MessageLog for tier tracking and billing.
   */
  private async recordServiceMessageLog(
    phone: string,
    text: string,
    wamid?: string,
  ): Promise<void> {
    try {
      // Find client by blind index or phone if exists
      const phoneHash = this.pqcColumn?.computePhoneBlindIndex(phone);
      const client = await this.prisma.client.findFirst({
        where: {
          OR: [
            ...(phoneHash ? [{ whatsappNumberHash: phoneHash }] : []),
            { whatsappNumber: phone },
          ],
          deletedAt: null,
        },
      });

      if (!client) {
        // If unmapped phone number, skip or log
        return;
      }

      // Persist exact auto-reply text to ChatStorageService for unified /messages chat
      await this.chatStorage.appendMessage(client.id, {
        id: crypto.randomUUID(),
        type: 'custom',
        direction: 'outbound',
        body: text,
        status: 'SENT',
        wamid: wamid || undefined,
        timestamp: new Date().toISOString(),
      });

      // Find or link a system template or service record
      const serviceTemplate = await this.prisma.messageTemplate.findFirst({
        where: { category: TemplateCategory.UTILITY, deletedAt: null },
      });

      if (serviceTemplate) {
        const serviceRate = this.settingsService?.getMetaPricing().serviceInr ?? 0;
        await this.prisma.messageLog.create({
          data: {
            clientId: client.id,
            templateId: serviceTemplate.id,
            templateCategory: TemplateCategory.UTILITY,
            deliveryStatus: 'SENT',
            metaMessageId: wamid || `txt_${crypto.randomUUID()}`,
            idempotencyKey: `auto_reply_${crypto.randomUUID()}`,
            variableValues: { body: text, serviceType: 'CUSTOMER_CARE' },
            pricingRateInr: serviceRate,
            costInr: serviceRate,
          },
        });
      }
    } catch (err: any) {
      this.logger.debug(`Could not write service MessageLog: ${err.message}`);
    }
  }
}
