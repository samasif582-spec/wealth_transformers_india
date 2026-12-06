import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Res,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { MetaSignatureGuard } from './guards/meta-signature.guard';
import { WebhooksService } from './webhooks.service';

@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly config: ConfigService,
    private readonly webhooksService: WebhooksService,
  ) {}

  /** Meta webhook verification handshake - supports both /meta and /whatsapp */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Get(['meta', 'whatsapp'])
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ): void {
    const verifyToken = (this.config.get<string>('META_VERIFY_TOKEN') || '').trim();
    if (
      mode === 'subscribe' &&
      verifyToken.length > 0 &&
      typeof token === 'string' &&
      token.length > 0
    ) {
      const a = crypto.createHash('sha256').update(token, 'utf8').digest();
      const b = crypto.createHash('sha256').update(verifyToken, 'utf8').digest();
      if (crypto.timingSafeEqual(a, b)) {
        res.status(200).send(challenge);
        return;
      }
    }
    res.status(403).send('Forbidden');
  }

  /** Meta webhook POST — return 200 fast, process async - supports both /meta and /whatsapp */
  @Public()
  @UseGuards(MetaSignatureGuard)
  @Throttle({ default: { limit: 600, ttl: 60000 } })
  @Post(['meta', 'whatsapp'])
  @HttpCode(HttpStatus.OK)
  receiveWebhook(@Body() body: any): { status: string } {
    // Process asynchronously without blocking HTTP 200 response
    this.webhooksService.processWebhook(body).catch((err) => {
      console.error('[WebhooksController] Unhandled webhook processing error:', err?.message || err);
    });
    return { status: 'received' };
  }
}
