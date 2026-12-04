import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { AuditModule } from '../audit/audit.module';
import { ClientsModule } from '../clients/clients.module';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignArchiveService } from './campaign-archive.service';

@Module({
  imports: [PrismaModule, RedisModule, AuditModule, ConfigModule, forwardRef(() => ClientsModule)],
  controllers: [CampaignsController],
  providers: [CampaignsService, CampaignArchiveService],
  exports: [CampaignsService, CampaignArchiveService],
})
export class CampaignsModule {}
