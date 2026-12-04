import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { TemplatesModule } from '../templates/templates.module';
import { LlmReplyService } from './llm-reply.service';
import { ChatStorageService } from '../clients/chat-storage.service';

@Module({
  imports: [PrismaModule, RedisModule, TemplatesModule],
  providers: [LlmReplyService, ChatStorageService],
  exports: [LlmReplyService],
})
export class ChatModule {}
