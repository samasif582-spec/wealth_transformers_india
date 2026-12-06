import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './health.controller';
import { GracefulShutdownService } from '../common/lifecycle/graceful-shutdown.service';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { QueueWorkerModule } from '../queue/queue.worker.module';
import { ClientsModule } from '../clients/clients.module';

@Module({
  imports: [ConfigModule, WebhooksModule, QueueWorkerModule, ClientsModule],
  controllers: [HealthController],
  providers: [GracefulShutdownService],
  exports: [GracefulShutdownService],
})
export class HealthModule {}
