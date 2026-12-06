import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PqcColumnService } from '../crypto/pqc-column.service';
import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const STATUS_RANKS: Record<string, number> = {
  QUEUED: 0,
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 4,
  UNDELIVERABLE: 5,
  RECEIVED: 6,
};

function canAdvanceStatus(current: string | undefined, next: string | undefined): boolean {
  if (!next) return false;
  if (!current) return true;
  const curRank = STATUS_RANKS[current.toUpperCase()] ?? -1;
  const nextRank = STATUS_RANKS[next.toUpperCase()] ?? -1;
  return nextRank > curRank;
}

export interface StoredChatMessage {
  id: string;
  type: 'custom' | 'campaign';
  direction: 'outbound' | 'inbound';
  body: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'document' | 'video' | 'audio';
  filename?: string;
  status: string;
  wamid?: string;
  errorMessage?: string;
  campaignType?: string;
  campaignName?: string;
  footerText?: string;
  buttons?: Array<{ type: string; text: string; url?: string }>;
  readAt?: string;
  timestamp: string;
}

/**
 * Persists 24/7 individual client chat history and media metadata in hosting
 * disk storage (e.g. Render Persistent Disk via CHAT_STORAGE_DIR) rather than PostgreSQL.
 */
@Injectable()
export class ChatStorageService implements OnModuleInit {
  private readonly logger = new Logger(ChatStorageService.name);
  private readonly baseDir: string;
  private readonly mediaDir: string;
  private readonly clientLocks = new Map<string, Promise<void>>();
  private lastMessagesCache: Map<
    string,
    { lastMessage: StoredChatMessage; unreadCount: number }
  > | null = null;
  private readonly wamidToClient = new Map<string, string>();

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly pqcColumn?: PqcColumnService,
  ) {
    this.baseDir =
      process.env.CHAT_STORAGE_DIR ||
      path.resolve(process.cwd(), 'data', 'chats');
    this.mediaDir = path.join(this.baseDir, 'media');
  }

  private isDiskBackupDisabled(): boolean {
    return process.env.PQC_DISABLE_DISK_CHAT_BACKUP === 'true';
  }

  private encryptBodyForRow(body: string, rowId: string): { bodyEnc?: Buffer; bodyKid?: string } {
    if (!this.pqcColumn?.isEnabled()) return {};
    const enc = this.pqcColumn.encryptColumn(body, 'chat_messages', rowId);
    if (!enc) return {};
    return { bodyEnc: enc.ciphertext, bodyKid: enc.kid };
  }

  async onModuleInit() {
    await this.ensureDirs();
  }

  getMediaDir(): string {
    return this.mediaDir;
  }

  private withClientLock<T>(clientId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.clientLocks.get(clientId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.clientLocks.set(clientId, tail);
    tail.finally(() => {
      if (this.clientLocks.get(clientId) === tail) {
        this.clientLocks.delete(clientId);
      }
    });
    return next;
  }

  private async ensureDirs(): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    await fs.mkdir(this.mediaDir, { recursive: true });
  }

  private getChatFilePath(clientId: string): string {
    const safeId = clientId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      throw new Error('Invalid clientId for chat file path');
    }
    return path.join(this.baseDir, `${safeId}.json`);
  }

  private mapDbRow(row: any): StoredChatMessage {
    let body = row.body || '';
    if ((!body || body === '[REDACTED]') && row.bodyEnc && this.pqcColumn?.isEnabled()) {
      try {
        body = this.pqcColumn.decryptColumn(row.bodyEnc, 'chat_messages', row.id);
      } catch (err: any) {
        this.logger.warn(`Failed to decrypt chat message ${row.id}: ${err.message}`);
      }
    }
    return {
      id: row.id,
      type: row.type === 'campaign' ? 'campaign' : 'custom',
      direction: row.direction === 'inbound' ? 'inbound' : 'outbound',
      body,
      mediaUrl: row.mediaUrl || undefined,
      mediaType: row.mediaType || undefined,
      filename: row.filename || undefined,
      status: row.status,
      wamid: row.wamid || undefined,
      errorMessage: row.errorMessage || undefined,
      campaignType: row.campaignType || undefined,
      campaignName: row.campaignName || undefined,
      footerText: row.footerText || undefined,
      buttons: Array.isArray(row.buttons) ? (row.buttons as any) : undefined,
      readAt: row.readAt ? new Date(row.readAt).toISOString() : undefined,
      timestamp: new Date(row.createdAt).toISOString(),
    };
  }

  private async readDiskMessages(clientId: string): Promise<StoredChatMessage[]> {
    try {
      const filePath = this.getChatFilePath(clientId);
      const raw = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async getMessages(clientId: string): Promise<StoredChatMessage[]> {
    if (this.prisma) {
      try {
        const rows = await this.prisma.chatMessage.findMany({
          where: { clientId },
          orderBy: { createdAt: 'asc' },
        });
        if (rows.length > 0) {
          return rows.map((r) => this.mapDbRow(r));
        }
        // Backfill legacy disk messages once in a batch if DB is empty for this client
        const diskMsgs = await this.readDiskMessages(clientId);
        if (diskMsgs.length > 0) {
          const CHUNK_SIZE = 500;
          for (let i = 0; i < diskMsgs.length; i += CHUNK_SIZE) {
            const chunk = diskMsgs.slice(i, i + CHUNK_SIZE);
            await this.prisma.chatMessage
              .createMany({
                data: chunk.map((m) => {
                  const id = UUID_REGEX.test(m.id) ? m.id : crypto.randomUUID();
                  const bodyText = m.body || '';
                  const encFields = this.encryptBodyForRow(bodyText, id);
                  return {
                    id,
                    clientId,
                    type: m.type || 'custom',
                    direction: m.direction,
                    body: bodyText,
                    ...encFields,
                    mediaUrl: m.mediaUrl || null,
                    mediaType: m.mediaType || null,
                    filename: m.filename || null,
                    status: m.status || 'SENT',
                    wamid: m.wamid || null,
                    errorMessage: m.errorMessage || null,
                    campaignType: m.campaignType || null,
                    campaignName: m.campaignName || null,
                    footerText: m.footerText || null,
                    buttons: m.buttons ? (m.buttons as any) : undefined,
                    readAt: m.readAt ? new Date(m.readAt) : null,
                    createdAt: m.timestamp ? new Date(m.timestamp) : new Date(),
                  };
                }),
                skipDuplicates: true,
              })
              .catch(() => {});
          }
          const backfilled = await this.prisma.chatMessage.findMany({
            where: { clientId },
            orderBy: { createdAt: 'asc' },
          });
          return backfilled.map((r) => this.mapDbRow(r));
        }
        return [];
      } catch (err: any) {
        this.logger.warn(`DB getMessages failed for ${clientId}, falling back to disk: ${err.message}`);
      }
    }
    return this.readDiskMessages(clientId);
  }

  private updateCacheForClient(clientId: string, messages: StoredChatMessage[]) {
    if (!this.lastMessagesCache) return;
    if (messages.length === 0) {
      this.lastMessagesCache.delete(clientId);
      return;
    }
    const unreadCount = messages.filter(
      (m) => m.direction === 'inbound' && !m.readAt,
    ).length;
    this.lastMessagesCache.set(clientId, {
      lastMessage: messages[messages.length - 1],
      unreadCount,
    });
    for (const m of messages) {
      if (m.wamid) this.wamidToClient.set(m.wamid, clientId);
    }
  }

  async getLastMessagesMap(): Promise<
    Map<string, { lastMessage: StoredChatMessage; unreadCount: number }>
  > {
    if (this.lastMessagesCache) {
      return this.lastMessagesCache;
    }
    const map = new Map<string, { lastMessage: StoredChatMessage; unreadCount: number }>();
    try {
      await this.ensureDirs();
      const files = await fs.readdir(this.baseDir);
      await Promise.all(
        files
          .filter((f) => f.endsWith('.json'))
          .map(async (file) => {
            try {
              const clientId = file.slice(0, -5);
              const raw = await fs.readFile(path.join(this.baseDir, file), 'utf-8');
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed) && parsed.length > 0) {
                const unreadCount = parsed.filter(
                  (m: StoredChatMessage) => m.direction === 'inbound' && !m.readAt,
                ).length;
                map.set(clientId, {
                  lastMessage: parsed[parsed.length - 1],
                  unreadCount,
                });
                for (const m of parsed as StoredChatMessage[]) {
                  if (m.wamid) this.wamidToClient.set(m.wamid, clientId);
                }
              }
            } catch {
              // ignore malformed file
            }
          }),
      );
    } catch {
      // ignore dir read errors
    }
    this.lastMessagesCache = map;
    return map;
  }

  async markInboundAsRead(clientId: string): Promise<void> {
    return this.withClientLock(clientId, async () => {
      try {
        const now = new Date();
        if (this.prisma) {
          await this.prisma.chatMessage
            .updateMany({
              where: { clientId, direction: 'inbound', readAt: null },
              data: { readAt: now },
            })
            .catch(() => {});
        }
        if (this.isDiskBackupDisabled()) return;
        const existing = await this.readDiskMessages(clientId);
        let changed = false;
        const nowIso = now.toISOString();
        for (const m of existing) {
          if (m.direction === 'inbound' && !m.readAt) {
            m.readAt = nowIso;
            changed = true;
          }
        }
        if (changed) {
          await fs.writeFile(
            this.getChatFilePath(clientId),
            JSON.stringify(existing),
            'utf-8',
          ).catch(() => {});
          this.updateCacheForClient(clientId, existing);
        }
      } catch {
        // ignore read-receipt errors
      }
    });
  }

  async removeCampaignMessages(
    clientIds: string[],
    wamids: string[],
    campaignName?: string,
  ): Promise<number> {
    let removed = 0;
    const wamidSet = new Set(wamids.filter(Boolean));
    if (this.prisma && clientIds.length > 0) {
      const orClauses: any[] = [];
      if (wamidSet.size > 0) {
        orClauses.push({ wamid: { in: Array.from(wamidSet) } });
      }
      if (campaignName) {
        orClauses.push({ campaignName });
      }
      if (orClauses.length > 0) {
        const res = await this.prisma.chatMessage
          .deleteMany({
            where: {
              clientId: { in: clientIds },
              type: 'campaign',
              OR: orClauses,
            },
          })
          .catch(() => ({ count: 0 }));
        removed += res.count;
      }
    }
    for (const clientId of clientIds) {
      try {
        const existing = await this.readDiskMessages(clientId);
        if (existing.length === 0) continue;
        const filtered = existing.filter((m) => {
          if (m.type !== 'campaign') return true;
          if (m.wamid && wamidSet.has(m.wamid)) return false;
          if (campaignName && m.campaignName === campaignName) return false;
          return true;
        });
        if (filtered.length !== existing.length) {
          if (!this.prisma) removed += existing.length - filtered.length;
          if (filtered.length === 0) {
            await fs.unlink(this.getChatFilePath(clientId)).catch(() => {});
          } else {
            await fs.writeFile(
              this.getChatFilePath(clientId),
              JSON.stringify(filtered, null, 2),
              'utf-8',
            ).catch(() => {});
          }
          this.updateCacheForClient(clientId, filtered);
        }
      } catch {
        // ignore individual file errors
      }
    }
    return removed;
  }

  async appendMessage(
    clientId: string,
    message: StoredChatMessage,
  ): Promise<void> {
    return this.withClientLock(clientId, async () => {
      if (this.prisma) {
        try {
          const id = UUID_REGEX.test(message.id) ? message.id : crypto.randomUUID();
          const bodyText = message.body || '';
          const encFields = this.encryptBodyForRow(bodyText, id);
          const created = await this.prisma.chatMessage.create({
            data: {
              id,
              clientId,
              type: message.type || 'custom',
              direction: message.direction,
              body: bodyText,
              ...encFields,
              mediaUrl: message.mediaUrl || null,
              mediaType: message.mediaType || null,
              filename: message.filename || null,
              status: message.status || 'QUEUED',
              wamid: message.wamid || null,
              errorMessage: message.errorMessage || null,
              campaignType: message.campaignType || null,
              campaignName: message.campaignName || null,
              footerText: message.footerText || null,
              buttons: message.buttons ? (message.buttons as any) : undefined,
              readAt: message.readAt ? new Date(message.readAt) : null,
              createdAt: message.timestamp ? new Date(message.timestamp) : new Date(),
            },
          });
          message.id = created.id;
        } catch (err: any) {
          this.logger.warn(`DB appendMessage failed for ${clientId}: ${err.message}`);
        }
      }

      if (this.isDiskBackupDisabled()) {
        return;
      }

      await this.ensureDirs().catch(() => {});
      const existing = await this.readDiskMessages(clientId);
      existing.push(message);
      await fs
        .writeFile(this.getChatFilePath(clientId), JSON.stringify(existing), 'utf-8')
        .catch(() => {});
      this.updateCacheForClient(clientId, existing);
    });
  }

  async updateMessageById(
    clientId: string,
    messageId: string,
    patch: Partial<StoredChatMessage>,
  ): Promise<StoredChatMessage | null> {
    return this.withClientLock(clientId, async () => {
      try {
        let updatedRow: StoredChatMessage | null = null;
        if (this.prisma && UUID_REGEX.test(messageId)) {
          const current = await this.prisma.chatMessage.findUnique({
            where: { id: messageId },
          });
          if (current) {
            const nextStatus =
              patch.status && canAdvanceStatus(current.status, patch.status)
                ? patch.status
                : current.status;
            const saved = await this.prisma.chatMessage.update({
              where: { id: messageId },
              data: {
                status: nextStatus,
                wamid: patch.wamid ?? current.wamid,
                errorMessage: patch.errorMessage ?? current.errorMessage,
              },
            });
            updatedRow = this.mapDbRow(saved);
          }
        }

        if (this.isDiskBackupDisabled()) return updatedRow;
        const existing = await this.readDiskMessages(clientId);
        const idx = existing.findIndex((m) => m.id === messageId);
        if (idx !== -1) {
          const nextStatus =
            patch.status && canAdvanceStatus(existing[idx].status, patch.status)
              ? patch.status
              : existing[idx].status;
          existing[idx] = { ...existing[idx], ...patch, status: nextStatus };
          await fs
            .writeFile(this.getChatFilePath(clientId), JSON.stringify(existing), 'utf-8')
            .catch(() => {});
          this.updateCacheForClient(clientId, existing);
          return updatedRow || existing[idx];
        }
        return updatedRow;
      } catch {
        return null;
      }
    });
  }

  async updateMessageStatusByWamid(
    wamid: string,
    newStatus: string,
    errorMessage?: string,
  ): Promise<string | null> {
    try {
      if (this.prisma) {
        const dbMsg = await this.prisma.chatMessage.findFirst({
          where: { wamid },
          select: { id: true, clientId: true, status: true },
        });
        if (dbMsg) {
          if (canAdvanceStatus(dbMsg.status, newStatus)) {
            await this.prisma.chatMessage.update({
              where: { id: dbMsg.id },
              data: {
                status: newStatus,
                ...(errorMessage !== undefined ? { errorMessage } : {}),
              },
            });
          }
          // Best-effort sync to disk cache
          this.wamidToClient.set(wamid, dbMsg.clientId);
          return dbMsg.clientId;
        }
      }

      const cachedClientId = this.wamidToClient.get(wamid);
      const targetFiles = cachedClientId
        ? [`${cachedClientId}.json`]
        : (await fs.readdir(this.baseDir).catch(() => [])).filter((f) => f.endsWith('.json'));

      for (const file of targetFiles) {
        const clientId = file.slice(0, -5);
        const hit = await this.withClientLock(clientId, async () => {
          const filePath = path.join(this.baseDir, file);
          const raw = await fs.readFile(filePath, 'utf-8').catch(() => null);
          if (!raw) return false;
          const messages: StoredChatMessage[] = JSON.parse(raw);
          let updated = false;
          for (const msg of messages) {
            if (msg.wamid === wamid) {
              if (canAdvanceStatus(msg.status, newStatus)) {
                msg.status = newStatus;
                if (errorMessage !== undefined) msg.errorMessage = errorMessage;
              }
              updated = true;
            }
          }
          if (updated) {
            await fs.writeFile(filePath, JSON.stringify(messages), 'utf-8').catch(() => {});
            this.updateCacheForClient(clientId, messages);
            return true;
          }
          return false;
        });
        if (hit) return clientId;
      }
    } catch (err: any) {
      this.logger.warn(`Failed to update WAMID status ${wamid}: ${err.message}`);
    }
    return null;
  }

  async saveMediaBuffer(
    filename: string,
    buffer: Buffer,
  ): Promise<{ savedName: string; filePath: string }> {
    await this.ensureDirs();
    const safeName = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const filePath = path.join(this.mediaDir, safeName);
    await fs.writeFile(filePath, buffer);
    return { savedName: safeName, filePath };
  }

  getMediaFilePath(filename: string): string {
    const safeName = path.basename(filename);
    return path.join(this.mediaDir, safeName);
  }

  /**
   * Computes real hosting disk storage utilization (chat JSONs + media files)
   * and counts 1-on-1 custom messages within the requested date range.
   */
  async getStorageAndUsageStats(
    startDate: Date,
    endDate: Date,
  ): Promise<{
    customOutboundCount: number;
    customInboundCount: number;
    chatFilesCount: number;
    mediaFilesCount: number;
    chatJsonBytes: number;
    mediaBytes: number;
    totalChatDiskBytes: number;
    hostDiskTotalBytes: number;
    hostDiskFreeBytes: number;
  }> {
    let customOutboundCount = 0;
    let customInboundCount = 0;
    let chatFilesCount = 0;
    let mediaFilesCount = 0;
    let chatJsonBytes = 0;
    let mediaBytes = 0;
    const hostDiskTotalBytes = 0;
    const hostDiskFreeBytes = 0;

    try {
      if (this.prisma) {
        const [outboundCount, inboundCount, distinctThreads, relationSizeRes] = await Promise.all([
          this.prisma.chatMessage.count({
            where: {
              type: 'custom',
              direction: 'outbound',
              createdAt: { gte: startDate, lte: endDate },
            },
          }),
          this.prisma.chatMessage.count({
            where: {
              type: 'custom',
              direction: 'inbound',
              createdAt: { gte: startDate, lte: endDate },
            },
          }),
          this.prisma.chatMessage.findMany({
            distinct: ['clientId'],
            select: { clientId: true },
          }),
          this.prisma.$queryRaw<Array<{ size: bigint }>>`SELECT pg_total_relation_size('chat_messages') AS size`.catch(
            () => [{ size: BigInt(0) }],
          ),
        ]);
        customOutboundCount = outboundCount;
        customInboundCount = inboundCount;
        chatFilesCount = distinctThreads.length;
        chatJsonBytes = Number(relationSizeRes?.[0]?.size ?? 0);
      } else {
        await this.ensureDirs();
        const chatFiles = await fs.readdir(this.baseDir);
        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        for (const file of chatFiles) {
          if (!file.endsWith('.json')) continue;
          const fullPath = path.join(this.baseDir, file);
          const stat = await fs.stat(fullPath).catch(() => null);
          if (!stat || !stat.isFile()) continue;
          chatFilesCount++;
          chatJsonBytes += stat.size;

          try {
            const raw = await fs.readFile(fullPath, 'utf-8');
            const msgs: StoredChatMessage[] = JSON.parse(raw);
            if (Array.isArray(msgs)) {
              for (const m of msgs) {
                const ts = new Date(m.timestamp).getTime();
                if (ts >= startMs && ts <= endMs) {
                  if (m.direction === 'inbound') customInboundCount++;
                  else customOutboundCount++;
                }
              }
            }
          } catch {
            // Ignore malformed JSON file
          }
        }
      }

      await this.ensureDirs();
      const mediaFiles = await fs.readdir(this.mediaDir).catch(() => []);
      for (const file of mediaFiles) {
        const fullPath = path.join(this.mediaDir, file);
        const stat = await fs.stat(fullPath).catch(() => null);
        if (!stat || !stat.isFile()) continue;
        mediaFilesCount++;
        mediaBytes += stat.size;
      }
    } catch (err: any) {
      this.logger.warn(`Failed to collect storage stats: ${err.message}`);
    }

    return {
      customOutboundCount,
      customInboundCount,
      chatFilesCount,
      mediaFilesCount,
      chatJsonBytes,
      mediaBytes,
      totalChatDiskBytes: chatJsonBytes + mediaBytes,
      hostDiskTotalBytes,
      hostDiskFreeBytes,
    };
  }
}
