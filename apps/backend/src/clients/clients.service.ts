import {
  Injectable,
  OnModuleInit,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { CsvImportService } from './csv-import.service';
import { ChatEventsService } from './chat-events.service';
import { MetaMessagesAdapter } from '../templates/meta-messages.adapter';
import { ConsentService } from '../consent/consent.service';
import {
  Client,
  CategoryTier,
  ConsentStatus,
  ConsentSource,
  AccountStatus,
  UserRole,
  Prisma,
  TemplateStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, getRedisConnection } from '../queue/queue.constants';
import { normalizeToE164 } from './utils/phone-normalizer';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { QueryClientsDto } from './dto/query-clients.dto';
import { ErasureRequestDto } from './dto/erasure-request.dto';
import { ChatStorageService, StoredChatMessage } from './chat-storage.service';
import { PqcColumnService } from '../crypto/pqc-column.service';
import * as crypto from 'crypto';

export interface PaginatedClientsResponse {
  data: Client[];
  total: number;
  page: number;
  totalPages: number;
  meta?: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

@Injectable()
export class ClientsService implements OnModuleInit {
  private readonly logger = new Logger(ClientsService.name);
  private exportQueue?: Queue;
  private campaignQueue?: Queue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly auditService: AuditService,
    private readonly csvImportService: CsvImportService,
    private readonly config: ConfigService,
    private readonly metaAdapter: MetaMessagesAdapter,
    private readonly chatStorage: ChatStorageService,
    @Optional() private readonly chatEvents?: ChatEventsService,
    @Optional() @Inject(forwardRef(() => ConsentService)) private readonly consentService?: ConsentService,
    @Optional() @Inject('QUEUE_CONFIG') private readonly injectedQueueConfig?: any,
    @Optional() private readonly pqcColumn?: PqcColumnService,
  ) {
    try {
      const conn = this.injectedQueueConfig || getRedisConnection(this.config);
      this.exportQueue = new Queue(QUEUE_NAMES.CLIENT_EXPORT, { connection: conn });
      this.campaignQueue = new Queue(QUEUE_NAMES.CAMPAIGN_MESSAGES, { connection: conn });
    } catch (err: any) {
      this.logger.warn(`Could not initialize BullMQ queues in ClientsService: ${err.message}`);
    }
  }

  async onModuleInit(): Promise<void> {
    try {
      const isProd = process.env.NODE_ENV === 'production';
      if (!isProd && process.env.SEED_DEMO_CLIENTS === 'true') {
        const count = await this.prisma.client.count();
        if (count === 0) {
          this.logger.log('👥 Initializing demo client directory baseline (non-prod)...');
          const baseline = [
            {
              fullName: 'Vikramaditya Singhania',
              whatsappNumber: '+919820123456',
              email: 'vikram.singhania@apexventures.in',
              dateOfBirth: new Date(Date.UTC(1985, 10, 21)),
              categoryTier: CategoryTier.RETAIL,
              communicationConsent: ConsentStatus.OPTED_IN,
              preferredLanguage: 'en',
            },
          ];

          for (const c of baseline) {
            await this.prisma.client.create({ data: c });
          }
        }
      }
      void this.ensurePerformanceIndexes();
      void this.backfillClientChatSummaries();
    } catch (err: any) {
      this.logger.warn(`Could not initialize clients module: ${err.message}`);
    }
  }

  private async ensurePerformanceIndexes(): Promise<void> {
    try {
      await this.prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS clients_chats_sort_idx ON clients (last_message_at DESC NULLS LAST, full_name ASC) WHERE deleted_at IS NULL`,
      );
      await this.prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS clients_dob_month_day_idx ON clients ((EXTRACT(MONTH FROM date_of_birth)::int), (EXTRACT(DAY FROM date_of_birth)::int)) WHERE deleted_at IS NULL AND account_status = 'ACTIVE' AND date_of_birth IS NOT NULL`,
      );
    } catch (err: any) {
      this.logger.warn(`Could not ensure performance indexes: ${err.message}`);
    }
  }

  private async backfillClientChatSummaries(): Promise<void> {
    try {
      const anyPopulated = await this.prisma.client.findFirst({
        where: { lastMessageAt: { not: null }, deletedAt: null },
        select: { id: true },
      });
      if (anyPopulated) return;

      const [latestLogs, storedMap] = await Promise.all([
        this.prisma.messageLog.findMany({
          distinct: ['clientId'],
          orderBy: [{ clientId: 'asc' }, { dispatchedAt: 'desc' }],
          select: {
            clientId: true,
            deliveryStatus: true,
            dispatchedAt: true,
            variableValues: true,
            campaign: { select: { name: true, template: { select: { name: true } } } },
          },
        }),
        this.chatStorage.getLastMessagesMap(),
      ]);

      const logMap = new Map(latestLogs.map((l) => [l.clientId, l]));
      const allIds = new Set([...logMap.keys(), ...storedMap.keys()]);
      if (allIds.size === 0) return;

      for (const clientId of allIds) {
        const storedInfo = storedMap.get(clientId);
        const stored = storedInfo?.lastMessage;
        const log = logMap.get(clientId);
        const storedTs = stored ? new Date(stored.timestamp).getTime() : 0;
        const logTs = log ? log.dispatchedAt.getTime() : 0;

        if (storedTs >= logTs && stored) {
          await this.prisma.client
            .updateMany({
              where: { id: clientId, deletedAt: null },
              data: {
                lastMessageAt: new Date(stored.timestamp),
                lastMessagePreview: (
                  stored.body || (stored.filename ? `📎 ${stored.filename}` : '📎 Media')
                ).slice(0, 240),
                lastMessageDirection: stored.direction,
                lastMessageStatus: stored.status,
                unreadCount: storedInfo?.unreadCount || 0,
              },
            })
            .catch(() => {});
        } else if (log) {
          const vv = (log.variableValues as Record<string, any>) || {};
          const preview =
            vv.body ||
            (log.campaign?.template?.name
              ? `Template: ${log.campaign.template.name}`
              : log.campaign?.name || 'Template Message');
          await this.prisma.client
            .updateMany({
              where: { id: clientId, deletedAt: null },
              data: {
                lastMessageAt: log.dispatchedAt,
                lastMessagePreview: String(preview).slice(0, 240),
                lastMessageDirection: 'outbound',
                lastMessageStatus: String(log.deliveryStatus),
                unreadCount: 0,
              },
            })
            .catch(() => {});
        }
      }
      this.logger.log(`✅ Backfilled chat summaries for ${allIds.size} active clients.`);
    } catch (err: any) {
      this.logger.warn(`Chat summary backfill skipped: ${err.message}`);
    }
  }

  /**
   * Sub-500ms GIN full-text search and client filtering across 100k records.
   * Strictly enforces Property P5 (soft-deleted clients excluded by default).
   */
  async findAll(dto: QueryClientsDto): Promise<PaginatedClientsResponse> {
    const {
      q,
      categoryTier,
      communicationConsent,
      accountStatus,
      preferredLanguage,
      tagId,
      dob_month,
      page = 1,
      limit = 25,
      include_deleted = false,
    } = dto;

    const skip = (page - 1) * limit;

    const where: Prisma.ClientWhereInput = {
      ...(include_deleted ? {} : { deletedAt: null }),
      ...(accountStatus ? { accountStatus } : {}),
      ...(communicationConsent ? { communicationConsent } : {}),
      ...(categoryTier ? { categoryTier } : {}),
      ...(preferredLanguage ? { preferredLanguage } : {}),
    };

    if (tagId) {
      where.tags = {
        some: {
          OR: [{ id: tagId }, { tag: tagId }],
        },
      };
    }

    if (q && q.trim().length > 0) {
      const searchTerm = q.trim();
      const numericSearch = searchTerm.replace(/[\s\-\(\)]/g, '').replace(/^0+(?=\d{10}$)/, '');
      const orClauses: Prisma.ClientWhereInput[] = [
        { fullName: { contains: searchTerm, mode: 'insensitive' } },
        { whatsappNumber: { contains: numericSearch || searchTerm } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
      ];
      if (this.pqcColumn?.isEnabled()) {
        const digitsOnly = searchTerm.replace(/\D/g, '');
        if (digitsOnly.length >= 7) {
          const phoneHash = this.pqcColumn.computePhoneBlindIndex(searchTerm);
          if (phoneHash) orClauses.push({ whatsappNumberHash: phoneHash });
        }
        if (searchTerm.includes('@')) {
          const emailHash = this.pqcColumn.computeBlindIndex(searchTerm);
          if (emailHash) orClauses.push({ emailHash });
        }
      }
      where.OR = orClauses;
    }

    if (dob_month) {
      const rawResult = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM clients
        WHERE EXTRACT(MONTH FROM date_of_birth) = ${dob_month}
          ${include_deleted ? Prisma.sql`` : Prisma.sql`AND deleted_at IS NULL`}
      `;
      const ids = rawResult.map((r) => r.id);
      where.id = { in: ids };
    }

    const [data, total] = await Promise.all([
      this.prisma.client.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          tags: true,
        },
      }),
      this.prisma.client.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      data: data.map((c) => this.decryptClientPii(c)),
      total,
      page,
      totalPages,
      meta: {
        total,
        page,
        limit,
        pages: totalPages,
      },
    };
  }

  private decryptClientPii<T extends Record<string, any>>(client: T): T {
    if (!client || !this.pqcColumn?.isEnabled()) return client;
    const copy: Record<string, any> = { ...client };
    try {
      if (
        (!copy.whatsappNumber || copy.whatsappNumber === '[REDACTED]') &&
        copy.whatsappNumberEnc
      ) {
        copy.whatsappNumber = this.pqcColumn.decryptColumn(
          copy.whatsappNumberEnc,
          'clients',
          copy.id,
        );
      }
      if ((!copy.email || copy.email === '[REDACTED]') && copy.emailEnc) {
        copy.email = this.pqcColumn.decryptColumn(copy.emailEnc, 'clients', copy.id);
      }
      if (!copy.dateOfBirth && copy.dateOfBirthEnc) {
        const dobStr = this.pqcColumn.decryptColumn(copy.dateOfBirthEnc, 'clients', copy.id);
        const parsedDob = new Date(dobStr);
        if (!isNaN(parsedDob.getTime())) {
          copy.dateOfBirth = parsedDob;
        }
      }
    } catch (err: any) {
      this.logger.warn(`Failed to decrypt PII for client ${copy.id}: ${err.message}`);
    }
    return copy as T;
  }

  async findOne(id: string): Promise<Client> {
    const client = await this.prisma.client.findFirst({
      where: { id, deletedAt: null },
      include: {
        tags: true,
        consentRecords: {
          orderBy: { recordedAt: 'desc' },
          take: 10,
        },
      },
    });

    if (!client) {
      throw new NotFoundException(`Client ${id} not found`);
    }

    return this.decryptClientPii(client);
  }

  async create(dto: CreateClientDto, actorUserId?: string): Promise<Client> {
    const rawPhone = dto.whatsappNumber || dto.phone || '';
    const phoneResult = normalizeToE164(rawPhone, 'IN');

    if (!phoneResult.valid || !phoneResult.e164) {
      throw new BadRequestException(
        phoneResult.error || `Invalid WhatsApp phone number: ${rawPhone}`,
      );
    }

    const normalizedPhone = phoneResult.e164;
    const phoneHash = this.pqcColumn?.computePhoneBlindIndex(normalizedPhone) ?? undefined;
    const emailValue = dto.email || null;
    const emailHash = emailValue ? (this.pqcColumn?.computeBlindIndex(emailValue) ?? undefined) : undefined;

    const existing = await this.prisma.client.findFirst({
      where: {
        OR: [
          { whatsappNumber: normalizedPhone },
          ...(phoneHash ? [{ whatsappNumberHash: phoneHash }] : []),
        ],
      },
    });
    if (existing) {
      throw new ConflictException(`Phone ${normalizedPhone} already registered`);
    }

    const id = crypto.randomUUID();
    const dobDate = dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined;
    const pqcEnabled = Boolean(this.pqcColumn?.isEnabled());
    const pqcFields: Record<string, any> = {
      ...(phoneHash !== undefined ? { whatsappNumberHash: phoneHash } : {}),
      ...(emailHash !== undefined ? { emailHash } : {}),
    };
    if (pqcEnabled && this.pqcColumn) {
      const phoneEnc = this.pqcColumn.encryptColumn(normalizedPhone, 'clients', id);
      if (phoneEnc) pqcFields.whatsappNumberEnc = phoneEnc.ciphertext;
      if (emailValue) {
        const emailEnc = this.pqcColumn.encryptColumn(emailValue, 'clients', id);
        if (emailEnc) pqcFields.emailEnc = emailEnc.ciphertext;
      }
      if (dobDate) {
        const dobEnc = this.pqcColumn.encryptColumn(dobDate.toISOString(), 'clients', id);
        if (dobEnc) pqcFields.dateOfBirthEnc = dobEnc.ciphertext;
      }
      pqcFields.piiKid = this.pqcColumn.getActiveKid();
    }

    const client = await this.prisma.$transaction(async (tx) => {
      const created = await tx.client.create({
        data: {
          id,
          fullName: dto.fullName || dto.name || '',
          whatsappNumber: normalizedPhone,
          email: emailValue,
          categoryTier: dto.categoryTier || dto.category || CategoryTier.RETAIL,
          preferredLanguage: dto.preferredLanguage || dto.language || 'en',
          communicationConsent: dto.communicationConsent || ConsentStatus.PENDING,
          accountStatus: dto.accountStatus || AccountStatus.ACTIVE,
          dateOfBirth: dobDate,
          ...pqcFields,
          tags: dto.tags && dto.tags.length > 0
            ? {
                create: dto.tags.map((tag) => ({ tag })),
              }
            : undefined,
        },
        include: { tags: true },
      });

      // Insert initial append-only consent record
      await tx.whatsappConsent.create({
        data: {
          clientId: created.id,
          consentStatus: created.communicationConsent,
          consentSource: 'MANUAL_ENTRY',
          reason: 'Initial client onboarding registration',
          recordedByUserId: actorUserId,
        },
      });

      return created;
    });

    await this.auditService.log({
      actorId: actorUserId,
      actionType: 'CREATE',
      resourceType: 'client',
      resourceId: client.id,
      afterState: { id: client.id, phone: client.whatsappNumber, name: client.fullName },
    });

    await this.redis?.invalidateCache('wt:cache:clients:stats');

    return client;
  }

  async update(id: string, dto: UpdateClientDto, actorUserId?: string): Promise<Client> {
    const existing = await this.findOne(id);

    const updateData: Prisma.ClientUpdateManyMutationInput = {
      version: { increment: 1 },
    };

    if (dto.fullName !== undefined || dto.name !== undefined) {
      updateData.fullName = dto.fullName || dto.name;
    }
    if (dto.email !== undefined) {
      updateData.email = dto.email;
      const emailHash = dto.email ? (this.pqcColumn?.computeBlindIndex(dto.email) ?? null) : null;
      if (this.pqcColumn) {
        updateData.emailHash = emailHash;
      }
      if (this.pqcColumn?.isEnabled()) {
        updateData.emailEnc = dto.email
          ? (this.pqcColumn.encryptColumn(dto.email, 'clients', id)?.ciphertext ?? null)
          : null;
        updateData.piiKid = this.pqcColumn.getActiveKid();
      }
    }
    if (dto.preferredLanguage !== undefined || dto.language !== undefined) {
      updateData.preferredLanguage = dto.preferredLanguage || dto.language;
    }
    if (dto.categoryTier !== undefined || dto.category !== undefined) {
      updateData.categoryTier = dto.categoryTier || dto.category;
    }
    if (dto.accountStatus !== undefined) {
      updateData.accountStatus = dto.accountStatus;
    }
    if (dto.dateOfBirth !== undefined || dto.dob !== undefined) {
      const dobVal = dto.dateOfBirth ? new Date(dto.dateOfBirth) : undefined;
      updateData.dateOfBirth = dobVal;
      if (this.pqcColumn?.isEnabled()) {
        updateData.dateOfBirthEnc = dobVal
          ? (this.pqcColumn.encryptColumn(dobVal.toISOString(), 'clients', id)?.ciphertext ?? null)
          : null;
        updateData.piiKid = this.pqcColumn.getActiveKid();
      }
    }
    if (
      dto.communicationConsent === ConsentStatus.PENDING &&
      dto.communicationConsent !== existing.communicationConsent
    ) {
      updateData.communicationConsent = ConsentStatus.PENDING;
    }

    if (dto.whatsappNumber !== undefined || dto.phone !== undefined) {
      const rawPhone = dto.whatsappNumber || dto.phone || '';
      const phoneResult = normalizeToE164(rawPhone, 'IN');
      if (!phoneResult.valid || !phoneResult.e164) {
        throw new BadRequestException(
          phoneResult.error || `Invalid WhatsApp phone number: ${rawPhone}`,
        );
      }
      const newPhone = phoneResult.e164;
      const newPhoneHash = this.pqcColumn?.computePhoneBlindIndex(newPhone) ?? undefined;
      const conflict = await this.prisma.client.findFirst({
        where: {
          OR: [
            { whatsappNumber: newPhone },
            ...(newPhoneHash ? [{ whatsappNumberHash: newPhoneHash }] : []),
          ],
          id: { not: id },
        },
      });
      if (conflict) {
        throw new ConflictException(`Phone ${newPhone} already registered`);
      }
      updateData.whatsappNumber = newPhone;
      if (newPhoneHash !== undefined) {
        updateData.whatsappNumberHash = newPhoneHash;
      }
      if (this.pqcColumn?.isEnabled()) {
        updateData.whatsappNumberEnc =
          this.pqcColumn.encryptColumn(newPhone, 'clients', id)?.ciphertext ?? null;
        updateData.piiKid = this.pqcColumn.getActiveKid();
      }
    }

    let updated: Client;
    if (dto.version !== undefined) {
      const result = await this.prisma.client.updateMany({
        where: { id, version: dto.version },
        data: updateData,
      });
      if (result.count === 0) {
        throw new ConflictException(
          'Record was modified by another operator. Reload and retry.',
        );
      }
      const reloaded = await this.prisma.client.findUnique({
        where: { id },
        include: { tags: true },
      });
      if (!reloaded) {
        throw new NotFoundException(`Client ${id} not found`);
      }
      updated = reloaded;
    } else {
      updated = await this.prisma.client.update({
        where: { id },
        data: updateData,
        include: { tags: true },
      });
    }

    if (
      dto.communicationConsent !== undefined &&
      dto.communicationConsent !== existing.communicationConsent &&
      this.consentService
    ) {
      if (dto.communicationConsent === ConsentStatus.OPTED_IN) {
        await this.consentService.optIn(
          id,
          'Updated via client profile edit',
          ConsentSource.MANUAL_ENTRY,
          undefined,
          actorUserId,
        );
        updated.communicationConsent = ConsentStatus.OPTED_IN;
      } else if (dto.communicationConsent === ConsentStatus.OPTED_OUT) {
        await this.consentService.optOut(
          id,
          'Updated via client profile edit',
          ConsentSource.MANUAL_ENTRY,
          actorUserId,
        );
        updated.communicationConsent = ConsentStatus.OPTED_OUT;
      }
    }

    await this.auditService.log({
      actorId: actorUserId,
      actionType: 'UPDATE',
      resourceType: 'client',
      resourceId: id,
      beforeState: { id, fullName: existing.fullName, phone: existing.whatsappNumber },
      afterState: { id, fullName: updated.fullName, phone: updated.whatsappNumber },
    });

    await this.redis?.invalidateCache('wt:cache:clients:stats');

    return updated;
  }

  /**
   * Soft-delete client: sets deletedAt = new Date() and accountStatus = 'INACTIVE'.
   * Enforces Property P5.
   */
  async softDelete(id: string, actorUserId?: string): Promise<Client> {
    await this.findOne(id);

    const updated = await this.prisma.client.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        accountStatus: AccountStatus.INACTIVE,
      },
    });

    await this.auditService.log({
      actorId: actorUserId,
      actionType: 'DELETE',
      resourceType: 'client',
      resourceId: id,
      metadata: { action: 'SOFT_DELETE' },
    });

    await this.redis?.invalidateCache('wt:cache:clients:stats');

    return updated;
  }

  /**
   * Restore soft-deleted client: clears deletedAt = null and sets accountStatus = 'INACTIVE'.
   * Super_Admin only.
   */
  async restore(id: string, actorUserId?: string): Promise<Client> {
    const client = await this.prisma.client.findUnique({ where: { id } });
    if (!client) {
      throw new NotFoundException(`Client ${id} not found`);
    }

    const restored = await this.prisma.client.update({
      where: { id },
      data: {
        deletedAt: null,
        accountStatus: AccountStatus.INACTIVE,
      },
    });

    await this.auditService.log({
      actorId: actorUserId,
      actionType: 'RESTORE',
      resourceType: 'client',
      resourceId: id,
      metadata: { action: 'RESTORE_CLIENT' },
    });

    await this.redis?.invalidateCache('wt:cache:clients:stats');

    return restored;
  }

  /**
   * DPDP Right-to-Erasure Anonymization.
   * Transactionally scrubs all client PII:
   * - fullName = 'ERASED_' + id
   * - email = 'ERASED_' + id + '@deleted.local'
   * - whatsappNumber = '+ERASED_' + id.replace(/-/g, '').slice(0, 10) (Strictly <= 20 chars)
   * - redacts variableValues in message_logs
   * - deletes client_tags
   * - sets Redis suppression key
   * - purges in-flight BullMQ campaign-messages jobs
   */
  async eraseClient(
    id: string,
    dto: ErasureRequestDto,
    actorUserId?: string,
  ): Promise<{ success: boolean; erasedAt: string; clientId: string }> {
    const client = await this.prisma.client.findUnique({ where: { id } });
    if (!client) {
      throw new NotFoundException(`Client ${id} not found`);
    }

    const now = new Date();
    const erasedToken = `ERASED_${id}`;
    const erasedEmail = `ERASED_${id}@deleted.local`;
    // PostgreSQL VarChar(20) limit: '+ERASED_' (8 chars) + 10 chars = 18 chars total
    const erasedPhone = `+ERASED_${id.replace(/-/g, '').slice(0, 10)}`;

    await this.prisma.$transaction(async (tx) => {
      // 1. Anonymize Client table & scrub PQC encrypted/blind-index columns
      await tx.client.update({
        where: { id },
        data: {
          fullName: erasedToken,
          email: erasedEmail,
          emailHash: null,
          emailEnc: null,
          whatsappNumber: erasedPhone,
          whatsappNumberHash: null,
          whatsappNumberEnc: null,
          dateOfBirth: null,
          dateOfBirthEnc: null,
          piiKid: null,
          lastMessagePreview: null,
          accountStatus: AccountStatus.INACTIVE,
          communicationConsent: ConsentStatus.OPTED_OUT,
          deletedAt: now,
        },
      });

      // 2. Delete tags and chat messages
      await tx.clientTag.deleteMany({ where: { clientId: id } });
      await tx.chatMessage?.deleteMany({ where: { clientId: id } });

      // 3. Anonymize variableValues in message logs
      await tx.messageLog.updateMany({
        where: { clientId: id },
        data: {
          variableValues: { '1': erasedToken },
        },
      });

      // 4. Record immutable opt-out consent
      await tx.whatsappConsent.create({
        data: {
          clientId: id,
          consentStatus: ConsentStatus.OPTED_OUT,
          consentSource: 'API',
          reason: `DPDP Right-to-Erasure anonymization: ${dto.reason}`,
          recordedByUserId: actorUserId,
        },
      });

      // 5. Append-only Audit Log (No old PII leaked in beforeState!)
      await tx.auditLog.create({
        data: {
          actorId: actorUserId,
          actionType: 'UPDATE',
          resourceType: 'client',
          resourceId: id,
          metadata: {
            action: 'DPDP_RIGHT_TO_ERASURE',
            reason: dto.reason,
            erasedAt: now.toISOString(),
          },
        },
      });
    });

    // 6. Redis suppression key (1 year TTL) & stats cache invalidation
    await this.redis.set(`consent:suppressed:${id}`, 'OPTED_OUT', 'EX', 86400 * 365);
    await this.redis?.invalidateCache?.('wt:cache:clients:stats');

    // 7. Purge in-flight campaign messages
    if (this.campaignQueue) {
      try {
        const waitingJobs = await this.campaignQueue.getJobs(['waiting', 'delayed']);
        for (const job of waitingJobs) {
          if (job.data?.clientId === id) {
            await job.remove();
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to purge queue during erasure for client ${id}: ${err.message}`);
      }
    }

    return {
      success: true,
      erasedAt: now.toISOString(),
      clientId: id,
    };
  }

  // Alias for eraseClient to support erase(id) calls if any
  async erase(id: string, actorUserId?: string) {
    return this.eraseClient(id, { confirmed: true, reason: 'DPDP Erasure request' }, actorUserId);
  }

  async import(file: { buffer?: Buffer; path?: string; originalname?: string }, actorUserId?: string) {
    return this.csvImportService.processImport(
      {
        buffer: file.buffer,
        filePath: file.path,
        filename: file.originalname,
      },
      actorUserId,
    );
  }

  /**
   * DPDP Right-to-Data-Portability Export.
   * Resolves matching clients via findAll (which decrypts PQC-encrypted PII columns),
   * projects all portable PII & consent fields without exposing internal ciphertext/blind-index columns,
   * and enqueues the export job with the decrypted records.
   */
  async export(filters: QueryClientsDto): Promise<{
    jobId: string;
    count: number;
    records: Array<{
      id: string;
      fullName: string;
      whatsappNumber: string;
      email: string | null;
      dateOfBirth: Date | null;
      communicationConsent: ConsentStatus;
      categoryTier: CategoryTier;
      preferredLanguage: string;
      accountStatus: AccountStatus;
      createdAt: Date;
      updatedAt: Date;
    }>;
  }> {
    const { data } = await this.findAll({
      ...filters,
      page: filters.page ?? 1,
      limit: filters.limit ?? 10000,
    });

    const records = data.map((client) => ({
      id: client.id,
      fullName: client.fullName,
      whatsappNumber: client.whatsappNumber,
      email: client.email ?? null,
      dateOfBirth: client.dateOfBirth ?? null,
      communicationConsent: client.communicationConsent,
      categoryTier: client.categoryTier,
      preferredLanguage: client.preferredLanguage,
      accountStatus: client.accountStatus,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
    }));

    if (!this.exportQueue) {
      const conn = this.injectedQueueConfig || getRedisConnection(this.config);
      this.exportQueue = new Queue(QUEUE_NAMES.CLIENT_EXPORT, { connection: conn });
    }
    const job = await this.exportQueue.add(
      'export-clients',
      { filters, records, total: records.length },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );

    return {
      jobId: String(job.id),
      count: records.length,
      records,
    };
  }

  /**
   * Non-sensitive client tier & consent aggregates (ZERO PII).
   * Cache key: wt:cache:clients:stats | TTL: 60s
   * Invalidated on: ClientsService (create, update, softDelete, restore, bulkDelete)
   *                 and ConsentService (recordManualConsent, handleInboundOptOut, optIn, optOut).
   */
  async getStats() {
    const loader = async () => {
      const [byConsent, byCategory] = await Promise.all([
        this.prisma.client.groupBy({
          by: ['communicationConsent'],
          where: { deletedAt: null },
          _count: { _all: true },
        }),
        this.prisma.client.groupBy({
          by: ['categoryTier'],
          where: { deletedAt: null },
          _count: { _all: true },
        }),
      ]);

      const consentMap = new Map(
        byConsent.map((r) => [r.communicationConsent, r._count._all]),
      );
      const optedIn = consentMap.get(ConsentStatus.OPTED_IN) ?? 0;
      const optedOut = consentMap.get(ConsentStatus.OPTED_OUT) ?? 0;
      const pending = consentMap.get(ConsentStatus.PENDING) ?? 0;
      const total = optedIn + optedOut + pending;

      return {
        total,
        optedIn,
        optedOut,
        pending,
        byConsent: byConsent.map((r) => ({
          status: r.communicationConsent,
          count: r._count._all,
        })),
        byCategory: byCategory.map((r) => ({
          tier: r.categoryTier,
          count: r._count._all,
        })),
      };
    };

    if (!this.redis) {
      return loader();
    }
    return this.redis.getOrSetCache('wt:cache:clients:stats', 60, loader);
  }

  async getChatList(query: {
    page?: number;
    limit?: number;
    q?: string;
    filter?: 'ALL' | 'OPTED_IN' | 'HNI' | 'RETAIL' | 'CORPORATE' | 'PROSPECT';
  }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 40));

    const where: Prisma.ClientWhereInput = {
      deletedAt: null,
      ...(query.filter === 'OPTED_IN' ? { communicationConsent: ConsentStatus.OPTED_IN } : {}),
      ...(query.filter === 'HNI' ? { categoryTier: CategoryTier.HNI } : {}),
      ...(query.filter === 'RETAIL' ? { categoryTier: CategoryTier.RETAIL } : {}),
      ...(query.filter === 'CORPORATE' ? { categoryTier: CategoryTier.CORPORATE } : {}),
      ...(query.filter === 'PROSPECT' ? { categoryTier: CategoryTier.PROSPECT } : {}),
    };

    if (query.q?.trim()) {
      const term = query.q.trim();
      const digits = term.replace(/\D/g, '');
      const strippedZero = digits.replace(/^0+/, '');
      const last10 = strippedZero.length >= 10 ? strippedZero.slice(-10) : '';
      const digitVariants = Array.from(
        new Set([digits, strippedZero, last10].filter((d) => d.length >= 4)),
      );
      const orClauses: Prisma.ClientWhereInput[] = [
        { fullName: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        { whatsappNumber: { contains: term, mode: 'insensitive' } },
        ...digitVariants.map((d) => ({ whatsappNumber: { contains: d } })),
      ];
      if (this.pqcColumn?.isEnabled()) {
        if (digits.length >= 7) {
          const phoneHash = this.pqcColumn.computePhoneBlindIndex(term);
          if (phoneHash) orClauses.push({ whatsappNumberHash: phoneHash });
        }
        if (term.includes('@')) {
          const emailHash = this.pqcColumn.computeBlindIndex(term);
          if (emailHash) orClauses.push({ emailHash });
        }
      }
      where.OR = orClauses;
    }

    const skip = (page - 1) * limit;
    const [total, rows] = await Promise.all([
      this.prisma.client.count({ where }),
      this.prisma.client.findMany({
        where,
        select: {
          id: true,
          fullName: true,
          whatsappNumber: true,
          whatsappNumberEnc: true,
          email: true,
          emailEnc: true,
          categoryTier: true,
          communicationConsent: true,
          lastMessageAt: true,
          lastMessagePreview: true,
          lastMessageDirection: true,
          lastMessageStatus: true,
          unreadCount: true,
        },
        orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { fullName: 'asc' }],
        skip,
        take: limit,
      }),
    ]);

    const data = rows.map((row) => {
      const c = this.decryptClientPii(row);
      return {
        id: c.id,
        fullName: c.fullName,
        whatsappNumber: c.whatsappNumber,
        email: c.email,
        categoryTier: c.categoryTier,
        communicationConsent: c.communicationConsent,
        lastMessage: c.lastMessagePreview,
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : null,
        lastMessageDirection: c.lastMessageDirection as 'inbound' | 'outbound' | null,
        lastMessageStatus: c.lastMessageStatus,
        unreadCount: c.unreadCount,
      };
    });

    return {
      data,
      total,
      page,
      limit,
      hasMore: skip + data.length < total,
    };
  }

  async getClientMessages(clientId: string, limit = 50, before?: string) {
    const client = await this.prisma.client.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true, fullName: true },
    });
    if (!client) throw new NotFoundException(`Client ${clientId} not found`);
    const takeCount = Math.min(200, Math.max(10, limit));
    const beforeDate = before ? new Date(before) : undefined;

    const [storedMessages, campaignLogs] = await Promise.all([
      this.chatStorage.getMessages(clientId),
      this.prisma.messageLog.findMany({
        where: {
          clientId,
          ...(beforeDate && !isNaN(beforeDate.getTime())
            ? { dispatchedAt: { lt: beforeDate } }
            : {}),
        },
        include: {
          campaign: {
            select: {
              name: true,
              campaignType: true,
              template: {
                select: {
                  id: true,
                  name: true,
                  versions: {
                    orderBy: { versionNumber: 'desc' },
                    take: 1,
                    select: {
                      id: true,
                      headerText: true,
                      headerType: true,
                      bodyText: true,
                      footerText: true,
                      buttons: true,
                      variableSchema: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { dispatchedAt: 'desc' },
        take: takeCount + 1,
      }),
    ]);

    const storedWamids = new Set(
      storedMessages.map((m) => m.wamid).filter(Boolean),
    );

    const filteredStored = beforeDate && !isNaN(beforeDate.getTime())
      ? storedMessages.filter((m) => new Date(m.timestamp).getTime() < beforeDate.getTime())
      : storedMessages;

    const allMerged: StoredChatMessage[] = [
      ...filteredStored.map((m) => ({
        ...m,
        mediaUrl:
          m.mediaUrl && m.mediaUrl.startsWith('data:image/')
            ? undefined
            : m.mediaUrl,
      })),
      ...campaignLogs
        .filter((log) => !log.metaMessageId || !storedWamids.has(log.metaMessageId))
        .map((log) => {
          const varValues = (log.variableValues as Record<string, any>) || {};
          const tmpl = log.campaign?.template;
          const ver = tmpl?.versions?.[0];
          const rawBody =
            varValues.body ||
            ver?.bodyText ||
            (log.campaign?.name ? `Campaign: ${log.campaign.name}` : 'Template Message');
          const resolvedBody = String(rawBody).replace(/\{\{1\}\}/g, client.fullName);
          const headline = ver?.headerText ? `${ver.headerText}\n` : '';
          const schema = (ver?.variableSchema as Record<string, any>) || {};
          const mediaUrl =
            ver?.headerType === 'IMAGE' && schema.headerMediaUrl && tmpl?.id && ver?.id
              ? `/api/v1/templates/${tmpl.id}/header-image?v=${ver.id}`
              : undefined;

          return {
            id: log.id,
            type: log.campaign ? ('campaign' as const) : ('custom' as const),
            direction: 'outbound' as const,
            body: `${headline}${resolvedBody}`,
            mediaUrl,
            mediaType: mediaUrl ? ('image' as const) : undefined,
            campaignType: log.campaign?.campaignType,
            campaignName: log.campaign?.name || tmpl?.name,
            footerText: ver?.footerText || undefined,
            buttons: Array.isArray(ver?.buttons) ? (ver.buttons as any) : undefined,
            status: String(log.deliveryStatus),
            wamid: log.metaMessageId || undefined,
            errorCode: log.errorCode || undefined,
            errorMessage: log.errorMessage || undefined,
            timestamp: log.dispatchedAt.toISOString(),
          };
        }),
    ].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const hasMore = allMerged.length > takeCount;
    const items = hasMore ? allMerged.slice(allMerged.length - takeCount) : allMerged;

    if (!before) {
      void this.chatStorage.markInboundAsRead(clientId);
      void this.prisma.client
        .updateMany({ where: { id: clientId, unreadCount: { gt: 0 } }, data: { unreadCount: 0 } })
        .catch(() => {});
    }

    // Calculate 24-hour Customer Service Window from latest inbound message
    const latestInbound = [...storedMessages]
      .reverse()
      .find((m) => m.direction === 'inbound');
    let windowOpen = false;
    let windowExpiresAt: string | null = null;
    if (latestInbound) {
      const expiresMs = new Date(latestInbound.timestamp).getTime() + 24 * 60 * 60 * 1000;
      windowOpen = Date.now() < expiresMs;
      windowExpiresAt = new Date(expiresMs).toISOString();
    }

    return { messages: items, hasMore, windowOpen, windowExpiresAt };
  }

  async getMessageStatusEvents(clientId: string, wamid: string) {
    const client = await this.prisma.client.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true },
    });
    if (!client) throw new NotFoundException(`Client ${clientId} not found`);

    const [log, chatMsg, events] = await Promise.all([
      this.prisma.messageLog.findFirst({
        where: { clientId, metaMessageId: wamid },
        select: {
          deliveryStatus: true,
          dispatchedAt: true,
          sentAt: true,
          deliveredAt: true,
          readAt: true,
          failedAt: true,
          errorCode: true,
          errorMessage: true,
        },
      }),
      this.prisma.chatMessage?.findFirst
        ? this.prisma.chatMessage.findFirst({
            where: { clientId, wamid },
            select: { status: true, createdAt: true, errorMessage: true },
          })
        : Promise.resolve(null),
      this.prisma.messageStatusEvent?.findMany
        ? this.prisma.messageStatusEvent.findMany({
            where: { wamid, OR: [{ clientId }, { clientId: null }] },
            orderBy: { occurredAt: 'asc' },
            select: {
              status: true,
              occurredAt: true,
              errorCode: true,
              errorMessage: true,
            },
          })
        : Promise.resolve([]),
    ]);

    if (!log && !chatMsg && events.length === 0) {
      throw new NotFoundException(`Message ${wamid} not found for client ${clientId}`);
    }

    const timeline =
      events.length > 0
        ? events.map((e) => ({
            status: String(e.status),
            occurredAt: e.occurredAt.toISOString(),
            errorCode: e.errorCode || undefined,
            errorMessage: e.errorMessage || undefined,
          }))
        : [
            ...(log?.sentAt ? [{ status: 'SENT', occurredAt: log.sentAt.toISOString() }] : []),
            ...(log?.deliveredAt
              ? [{ status: 'DELIVERED', occurredAt: log.deliveredAt.toISOString() }]
              : []),
            ...(log?.readAt ? [{ status: 'READ', occurredAt: log.readAt.toISOString() }] : []),
            ...(log?.failedAt
              ? [
                  {
                    status: String(log.deliveryStatus),
                    occurredAt: log.failedAt.toISOString(),
                    errorCode: log.errorCode || undefined,
                    errorMessage: log.errorMessage || undefined,
                  },
                ]
              : []),
            ...(!log && chatMsg
              ? [
                  {
                    status: String(chatMsg.status),
                    occurredAt: chatMsg.createdAt.toISOString(),
                    errorMessage: chatMsg.errorMessage || undefined,
                  },
                ]
              : []),
          ];

    return {
      wamid,
      currentStatus: String(log?.deliveryStatus || chatMsg?.status || timeline[timeline.length - 1]?.status || 'QUEUED'),
      events: timeline,
    };
  }

  private async assertMessagingConsent(clientId: string, communicationConsent: ConsentStatus): Promise<void> {
    if (communicationConsent === ConsentStatus.OPTED_OUT) {
      throw new BadRequestException(
        'Client has opted out (STOP). Re-opt-in required before sending.',
      );
    }
    const isSuppressed = await this.redis.get(`consent:suppressed:${clientId}`).catch(() => null);
    if (isSuppressed) {
      throw new BadRequestException(
        'Client has opted out (STOP). Re-opt-in required before sending.',
      );
    }
  }

  async sendCustomMessage(
    clientId: string,
    payload: {
      message?: string;
      mediaUrl?: string;
      mediaType?: 'image' | 'document';
      filename?: string;
      clientMessageId?: string;
    },
    _actorId?: string,
    _actorRole?: UserRole,
  ) {
    const client = await this.prisma.client.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true, fullName: true, whatsappNumber: true, communicationConsent: true },
    });
    if (!client) throw new NotFoundException(`Client ${clientId} not found`);

    if (client.fullName.startsWith('ERASED_')) {
      throw new BadRequestException('Cannot send message to an anonymized/erased client');
    }

    if (!client.whatsappNumber) {
      throw new BadRequestException('Client does not have a valid WhatsApp number');
    }

    await this.assertMessagingConsent(client.id, client.communicationConsent);

    const trimmed = (payload.message || '').trim();
    if (!trimmed && !payload.mediaUrl) {
      throw new BadRequestException('Message text or media attachment is required');
    }

    const now = new Date();
    const previewBody =
      trimmed || (payload.filename ? `📎 ${payload.filename}` : '📎 Media attachment');
    const item: StoredChatMessage = {
      id: crypto.randomUUID(),
      type: 'custom',
      direction: 'outbound',
      body: previewBody,
      mediaUrl: payload.mediaUrl,
      mediaType: payload.mediaType,
      filename: payload.filename,
      status: 'QUEUED',
      timestamp: now.toISOString(),
    };

    await Promise.all([
      this.chatStorage.appendMessage(client.id, item),
      this.prisma.client.update({
        where: { id: client.id },
        data: {
          lastMessageAt: now,
          lastMessagePreview: previewBody.slice(0, 240),
          lastMessageDirection: 'outbound',
          lastMessageStatus: 'QUEUED',
        },
      }),
    ]);

    this.chatEvents?.emit({
      type: 'message:new',
      clientId: client.id,
      clientMessageId: payload.clientMessageId,
      message: item,
    });

    // Non-blocking background dispatch to Meta / WA-Sim
    setImmediate(async () => {
      try {
        const result =
          payload.mediaUrl && payload.mediaType
            ? await this.metaAdapter.sendMediaMessage({
                to: client.whatsappNumber,
                mediaType: payload.mediaType,
                mediaUrl: payload.mediaUrl,
                caption: trimmed || undefined,
                filename: payload.filename,
              })
            : await this.metaAdapter.sendTextMessage(client.whatsappNumber, trimmed);

        const finalStatus = result.success ? 'SENT' : 'FAILED';
        const updatedItem = await this.chatStorage.updateMessageById(client.id, item.id, {
          status: finalStatus,
          wamid: result.wamid,
          errorMessage: result.errorMessage,
        });
        await this.prisma.client.updateMany({
          where: { id: client.id },
          data: { lastMessageStatus: updatedItem?.status || finalStatus },
        });

        this.chatEvents?.emit({
          type: 'message:status',
          clientId: client.id,
          clientMessageId: payload.clientMessageId,
          wamid: result.wamid,
          status: updatedItem?.status || finalStatus,
          message: {
            id: item.id,
            status: updatedItem?.status || finalStatus,
            wamid: result.wamid,
            errorMessage: result.errorMessage,
          },
        });
      } catch (err: any) {
        await this.chatStorage.updateMessageById(client.id, item.id, {
          status: 'FAILED',
          errorMessage: err.message,
        });
        this.chatEvents?.emit({
          type: 'message:status',
          clientId: client.id,
          clientMessageId: payload.clientMessageId,
          status: 'FAILED',
          message: { id: item.id, status: 'FAILED', errorMessage: err.message },
        });
      }
    });

    return {
      success: true,
      queued: true,
      item,
    };
  }

  async sendApprovedTemplate(clientId: string, templateId: string) {
    const client = await this.prisma.client.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true, fullName: true, whatsappNumber: true, communicationConsent: true },
    });
    if (!client) throw new NotFoundException(`Client ${clientId} not found`);
    if (client.fullName.startsWith('ERASED_')) {
      throw new BadRequestException('Cannot send template to an anonymized/erased client');
    }
    if (!client.whatsappNumber) {
      throw new BadRequestException('Client does not have a valid WhatsApp number');
    }
    await this.assertMessagingConsent(client.id, client.communicationConsent);

    const template = await this.prisma.messageTemplate.findUnique({
      where: { id: templateId },
      include: {
        versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
      },
    });
    if (!template) {
      throw new NotFoundException(`Template ${templateId} not found`);
    }
    if (template.status !== TemplateStatus.APPROVED) {
      throw new BadRequestException(
        `Template "${template.name}" must be APPROVED before sending (current status: ${template.status})`,
      );
    }

    const version = template.versions[0];
    const vSchema = version?.variableSchema as any;
    const mediaUrl: string | undefined = vSchema?.headerMediaUrl || undefined;
    const mediaId: string | undefined = version?.headerMediaId || undefined;
    const recipientName = client.fullName || 'Valued Client';

    const components: any[] = [
      {
        type: 'body',
        parameters: [{ type: 'text', text: recipientName }],
      },
    ];
    if (version?.headerType === 'IMAGE' && (mediaUrl || mediaId)) {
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

    const result = await this.metaAdapter.sendMessage({
      to: client.whatsappNumber,
      templateName: template.name,
      languageCode: template.language || 'en',
      components,
    });

    const rawBody = version?.bodyText || `[Template: ${template.name}]`;
    const renderedBody = rawBody.replace(/\{\{1\}\}/g, recipientName);
    const headline = version?.headerText ? `${version.headerText}\n` : '';
    const status = result.success ? 'SENT' : 'FAILED';
    const cacheableImageUrl =
      version?.headerType === 'IMAGE' && mediaUrl && version?.id
        ? `/api/v1/templates/${template.id}/header-image?v=${version.id}`
        : undefined;

    const item: StoredChatMessage = {
      id: crypto.randomUUID(),
      type: 'campaign',
      direction: 'outbound',
      body: `${headline}${renderedBody}`,
      mediaUrl: cacheableImageUrl,
      mediaType: cacheableImageUrl ? 'image' : undefined,
      status,
      wamid: result.wamid,
      errorMessage: result.errorMessage,
      campaignType: template.category,
      campaignName: template.name,
      footerText: version?.footerText || undefined,
      buttons: Array.isArray(version?.buttons) ? (version.buttons as any) : undefined,
      timestamp: new Date().toISOString(),
    };

    const now = new Date();
    await Promise.all([
      this.chatStorage.appendMessage(client.id, item),
      this.prisma.client
        .update({
          where: { id: client.id },
          data: {
            lastMessageAt: now,
            lastMessagePreview: item.body.slice(0, 240),
            lastMessageDirection: 'outbound',
            lastMessageStatus: status,
          },
        })
        .catch(() => {}),
    ]);
    this.chatEvents?.emit({ type: 'message:new', clientId: client.id, message: item });

    return {
      success: result.success,
      wamid: result.wamid,
      errorMessage: result.errorMessage,
      item,
    };
  }

  async bulkDelete(ids: string[]): Promise<{ deleted: number }> {
    if (!Array.isArray(ids) || ids.length === 0) {
      return { deleted: 0 };
    }
    const res = await this.prisma.client.updateMany({
      where: { id: { in: ids }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    await this.redis?.invalidateCache('wt:cache:clients:stats');
    return { deleted: res.count };
  }
}
