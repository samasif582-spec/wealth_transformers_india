import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';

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

  constructor() {
    this.baseDir =
      process.env.CHAT_STORAGE_DIR ||
      path.resolve(process.cwd(), 'data', 'chats');
    this.mediaDir = path.join(this.baseDir, 'media');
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
    return path.join(this.baseDir, `${safeId}.json`);
  }

  async getMessages(clientId: string): Promise<StoredChatMessage[]> {
    try {
      const filePath = this.getChatFilePath(clientId);
      const raw = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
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
        const existing = await this.getMessages(clientId);
        let changed = false;
        const now = new Date().toISOString();
        for (const m of existing) {
          if (m.direction === 'inbound' && !m.readAt) {
            m.readAt = now;
            changed = true;
          }
        }
        if (changed) {
          await fs.writeFile(
            this.getChatFilePath(clientId),
            JSON.stringify(existing),
            'utf-8',
          );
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
    for (const clientId of clientIds) {
      try {
        const existing = await this.getMessages(clientId);
        if (existing.length === 0) continue;
        const filtered = existing.filter((m) => {
          if (m.type !== 'campaign') return true;
          if (m.wamid && wamidSet.has(m.wamid)) return false;
          if (campaignName && m.campaignName === campaignName) return false;
          return true;
        });
        if (filtered.length !== existing.length) {
          removed += existing.length - filtered.length;
          if (filtered.length === 0) {
            await fs.unlink(this.getChatFilePath(clientId)).catch(() => {});
          } else {
            await fs.writeFile(
              this.getChatFilePath(clientId),
              JSON.stringify(filtered, null, 2),
              'utf-8',
            );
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
      await this.ensureDirs();
      const existing = await this.getMessages(clientId);
      existing.push(message);
      await fs.writeFile(
        this.getChatFilePath(clientId),
        JSON.stringify(existing),
        'utf-8',
      );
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
        const existing = await this.getMessages(clientId);
        const idx = existing.findIndex((m) => m.id === messageId);
        if (idx === -1) return null;
        existing[idx] = { ...existing[idx], ...patch };
        await fs.writeFile(
          this.getChatFilePath(clientId),
          JSON.stringify(existing),
          'utf-8',
        );
        this.updateCacheForClient(clientId, existing);
        return existing[idx];
      } catch {
        return null;
      }
    });
  }

  async updateMessageStatusByWamid(
    wamid: string,
    newStatus: string,
  ): Promise<string | null> {
    try {
      const cachedClientId = this.wamidToClient.get(wamid);
      const targetFiles = cachedClientId
        ? [`${cachedClientId}.json`]
        : (await fs.readdir(this.baseDir)).filter((f) => f.endsWith('.json'));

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
              msg.status = newStatus;
              updated = true;
            }
          }
          if (updated) {
            await fs.writeFile(filePath, JSON.stringify(messages), 'utf-8');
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
    let hostDiskTotalBytes = 0;
    let hostDiskFreeBytes = 0;

    try {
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

      const mediaFiles = await fs.readdir(this.mediaDir).catch(() => []);
      for (const file of mediaFiles) {
        const fullPath = path.join(this.mediaDir, file);
        const stat = await fs.stat(fullPath).catch(() => null);
        if (!stat || !stat.isFile()) continue;
        mediaFilesCount++;
        mediaBytes += stat.size;
      }

      if (typeof fs.statfs === 'function') {
        const diskStat = await fs.statfs(this.baseDir).catch(() => null);
        if (diskStat) {
          hostDiskTotalBytes = diskStat.blocks * diskStat.bsize;
          hostDiskFreeBytes = diskStat.bavail * diskStat.bsize;
        }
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
