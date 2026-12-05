import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Request } from 'express';

@Injectable()
export class MetaSignatureGuard implements CanActivate {
  private readonly logger = new Logger(MetaSignatureGuard.name);
  private readonly appSecret: string;

  constructor(private readonly config: ConfigService) {
    const secret = (this.config.get<string>('META_APP_SECRET') || process.env['META_APP_SECRET'] || '').trim();
    if (!secret) {
      throw new Error('META_APP_SECRET environment variable is required (fail-closed)');
    }
    this.appSecret = secret;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const signature = req.headers['x-hub-signature-256'] as string;

    if (!signature || !signature.startsWith('sha256=')) {
      this.logger.warn(`Rejected webhook missing or malformed X-Hub-Signature-256 from IP ${req.ip}`);
      throw new ForbiddenException('Missing or malformed X-Hub-Signature-256 header');
    }

    const rawPayload = (req as any).rawBody
      ? (req as any).rawBody
      : typeof req.body === 'string'
        ? req.body
        : JSON.stringify(req.body);

    const payloadBuffer = Buffer.isBuffer(rawPayload)
      ? rawPayload
      : Buffer.from(typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload), 'utf8');

    const expectedHex = crypto.createHmac('sha256', this.appSecret).update(payloadBuffer).digest('hex');
    const expectedSignature = `sha256=${expectedHex}`;

    const sigBuffer = Buffer.from(signature, 'utf8');
    const expBuffer = Buffer.from(expectedSignature, 'utf8');

    if (sigBuffer.length !== expBuffer.length || !crypto.timingSafeEqual(sigBuffer, expBuffer)) {
      this.logger.warn(`Invalid webhook HMAC signature from IP ${req.ip}`);
      throw new ForbiddenException('Invalid webhook signature');
    }

    return true;
  }
}
