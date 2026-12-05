import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { AuditModule } from '../audit/audit.module';
import { TemplatesModule } from '../templates/templates.module';
import { ConsentModule } from '../consent/consent.module';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';
import { CsvImportService } from './csv-import.service';
import { ChatStorageService } from './chat-storage.service';
import { ChatEventsService } from './chat-events.service';

@Module({
  imports: [
    PrismaModule,
    RedisModule,
    AuditModule,
    ConfigModule,
    TemplatesModule,
    forwardRef(() => ConsentModule),
  ],
  controllers: [ClientsController],
  providers: [ClientsService, CsvImportService, ChatStorageService, ChatEventsService],
  exports: [ClientsService, CsvImportService, ChatStorageService, ChatEventsService],
})
export class ClientsModule {}
