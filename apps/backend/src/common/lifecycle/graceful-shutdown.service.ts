import { Injectable, Logger, OnApplicationShutdown, Optional } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { WebhooksService } from '../../webhooks/webhooks.service';
import { CampaignWorker } from '../../queue/campaign.worker';
import { RedisService } from '../../redis/redis.service';
import { ChatEventsService } from '../../clients/chat-events.service';

@Injectable()
export class GracefulShutdownService implements OnApplicationShutdown {
  private readonly logger = new Logger(GracefulShutdownService.name);
  private shuttingDown = false;

  constructor(
    @Optional() private readonly webhooksService?: WebhooksService,
    @Optional() private readonly campaignWorker?: CampaignWorker,
    @Optional() private readonly redisService?: RedisService,
    @Optional() private readonly chatEvents?: ChatEventsService,
  ) {}

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  private async runBounded(
    label: string,
    fn: (() => Promise<unknown> | unknown) | undefined,
    timeoutMs: number,
  ): Promise<void> {
    if (!fn) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(() => fn()),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.logger.warn(`${label} timed out after ${timeoutMs}ms`);
            resolve();
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`${label} failed during shutdown: ${msg}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    const sig = signal || 'UNKNOWN';
    this.logger.log(`Graceful shutdown initiated (signal=${sig})`);

    // Stage 1: stop accepting new work
    this.shuttingDown = true;
    this.logger.log(`[shutdown 1/5] stop accepting new work (signal=${sig})`);

    // Stage 2: drain in-flight webhooks
    this.logger.log('[shutdown 2/5] drain in-flight webhooks');
    try {
      if (this.webhooksService?.waitForInFlight) {
        const result = await this.webhooksService.waitForInFlight(5000);
        this.logger.log(
          `[shutdown 2/5] webhooks drain complete (drained=${result.drained}, remaining=${result.remaining})`,
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[shutdown 2/5] webhook drain failed: ${msg}`);
    }

    // Stage 3: close BullMQ queues/workers
    this.logger.log('[shutdown 3/5] close BullMQ queues/workers');
    await this.runBounded(
      'CampaignWorker.onModuleDestroy',
      this.campaignWorker ? () => this.campaignWorker!.onModuleDestroy() : undefined,
      3000,
    );
    await this.runBounded(
      'RedisService.onModuleDestroy',
      this.redisService ? () => this.redisService!.onModuleDestroy() : undefined,
      2000,
    );

    // Stage 4: close SSE connections
    this.logger.log('[shutdown 4/5] close SSE connections');
    try {
      (this.chatEvents as { closeAll?: () => void } | undefined)?.closeAll?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[shutdown 4/5] SSE closeAll failed: ${msg}`);
    }

    // Stage 5: flush Sentry
    this.logger.log('[shutdown 5/5] flush Sentry');
    await this.runBounded('Sentry.close', () => Sentry.close(2000), 2500);

    this.logger.log('Graceful shutdown complete');
  }
}
