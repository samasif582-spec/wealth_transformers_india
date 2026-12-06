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
    const signature = req.headers['x-hub-signature-256'];

    if (typeof signature !== 'string' || !signature.startsWith('sha256=')) {
      this.logger.warn(`Rejected webhook missing or malformed X-Hub-Signature-256 from IP ${req.ip}`);
      throw new ForbiddenException('Missing or malformed X-Hub-Signature-256 header');
    }

    const rawPayload = (req as any).rawBody;
    if (!Buffer.isBuffer(rawPayload)) {
      this.logger.warn(`Rejected webhook missing rawBody buffer from IP ${req.ip}`);
      throw new ForbiddenException('Raw request body required for HMAC signature verification');
    }

    const expectedHex = crypto.createHmac('sha256', this.appSecret).update(rawPayload).digest('hex');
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
