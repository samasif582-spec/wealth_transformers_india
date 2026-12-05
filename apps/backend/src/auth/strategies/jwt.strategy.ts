import { Injectable, UnauthorizedException, Logger } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../auth.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger(JwtStrategy.name);

  constructor(config: ConfigService) {
    const pubKeyRaw = config.get<string>('JWT_PUBLIC_KEY', '');
    if (!pubKeyRaw) {
      throw new Error('JWT_PUBLIC_KEY environment variable is required (fail-closed)');
    }
    const pubKey = Buffer.from(pubKeyRaw, 'base64').toString('utf-8');
    const prevPubKeyRaw = config.get<string>('JWT_PUBLIC_KEY_PREV', '');
    const prevPubKey = prevPubKeyRaw
      ? Buffer.from(prevPubKeyRaw, 'base64').toString('utf-8')
      : null;
    const prevKeyId = config.get<string>('JWT_KEY_ID_PREV', 'wt-rs256-v1');

    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req: any) => (typeof req?.query?.token === 'string' ? req.query.token : null),
      ]),
      ignoreExpiration: false,
      secretOrKeyProvider: (_req: any, rawJwtToken: string, done: (err: any, key?: string) => void) => {
        try {
          const headerSeg = rawJwtToken.split('.')[0];
          const header = JSON.parse(Buffer.from(headerSeg, 'base64url').toString('utf8'));
          if (prevPubKey && (!header.kid || header.kid === prevKeyId)) {
            return done(null, prevPubKey);
          }
        } catch {
          // Fall through to current public key
        }
        return done(null, pubKey);
      },
      algorithms: ['RS256'],
    });
  }

  validate(payload: JwtPayload): JwtPayload {
    if (!payload.sub || !payload.role) {
      this.logger.warn('Invalid JWT payload structure');
      throw new UnauthorizedException('Invalid token');
    }
    return payload;
  }
}
