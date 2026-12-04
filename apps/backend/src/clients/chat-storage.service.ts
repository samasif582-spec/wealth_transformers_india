import { Injectable, Logger } from '@nestjs/common';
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
  timestamp: string;
}

/**
 * Persists 24/7 individual client chat history and media metadata in hosting
 * disk storage (e.g. Render Persistent Disk via CHAT_STORAGE_DIR) rather than PostgreSQL.
 */
@Injectable()
export class ChatStorageService {
  private readonly logger = new Logger(ChatStorageService.name);
  private readonly baseDir: string;
  private readonly mediaDir: string;

  constructor() {
    this.baseDir =
      process.env.CHAT_STORAGE_DIR ||
      path.resolve(process.cwd(), 'data', 'chats');
    this.mediaDir = path.join(this.baseDir, 'media');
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

  async appendMessage(
    clientId: string,
    message: StoredChatMessage,
  ): Promise<void> {
    await this.ensureDirs();
    const existing = await this.getMessages(clientId);
    existing.push(message);
    await fs.writeFile(
      this.getChatFilePath(clientId),
      JSON.stringify(existing, null, 2),
      'utf-8',
    );
  }

  async updateMessageStatusByWamid(
    wamid: string,
    newStatus: string,
  ): Promise<boolean> {
    try {
      await this.ensureDirs();
      const files = await fs.readdir(this.baseDir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(this.baseDir, file);
        const raw = await fs.readFile(filePath, 'utf-8');
        const messages: StoredChatMessage[] = JSON.parse(raw);
        let updated = false;
        for (const msg of messages) {
          if (msg.wamid === wamid) {
            msg.status = newStatus;
            updated = true;
          }
        }
        if (updated) {
          await fs.writeFile(
            filePath,
            JSON.stringify(messages, null, 2),
            'utf-8',
          );
          return true;
        }
      }
    } catch (err: any) {
      this.logger.warn(`Failed to update WAMID status ${wamid}: ${err.message}`);
    }
    return false;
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
}
