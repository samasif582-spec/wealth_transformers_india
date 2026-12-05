import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { TemplatesModule } from '../templates/templates.module';
import { SettingsModule } from '../settings/settings.module';
import { LlmReplyService } from './llm-reply.service';
import { AutoReplyController } from './auto-reply.controller';
import { ChatStorageService } from '../clients/chat-storage.service';

@Module({
  imports: [PrismaModule, RedisModule, TemplatesModule, SettingsModule],
  controllers: [AutoReplyController],
  providers: [LlmReplyService, ChatStorageService],
  exports: [LlmReplyService],
})
export class ChatModule {}
