import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Request } from 'express';

@Injectable()
export class InternalApiKeyGuard implements CanActivate {
  private readonly expectedSecret: string;

  constructor(private readonly config: ConfigService) {
    const secret = (this.config.get<string>('INTERNAL_API_SECRET') || process.env['INTERNAL_API_SECRET'] || '').trim();
    if (!secret) {
      throw new Error('INTERNAL_API_SECRET environment variable is required (fail-closed)');
    }
    this.expectedSecret = secret;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const providedKey = req.headers['x-internal-api-key'];

    if (typeof providedKey !== 'string' || providedKey.length === 0) {
      throw new UnauthorizedException('Missing X-Internal-Api-Key header');
    }

    const providedHash = crypto.createHash('sha256').update(providedKey, 'utf8').digest();
    const expectedHash = crypto.createHash('sha256').update(this.expectedSecret, 'utf8').digest();

    if (!crypto.timingSafeEqual(providedHash, expectedHash)) {
      throw new ForbiddenException('Forbidden: Invalid internal API key');
    }

    return true;
  }
}
