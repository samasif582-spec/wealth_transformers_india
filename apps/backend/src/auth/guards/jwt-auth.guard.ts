import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
  Logger,
  Optional,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { Observable, firstValueFrom } from 'rxjs';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { RedisService } from '../../redis/redis.service';
import { SESSION_INACTIVITY_MAX_SECONDS } from '../auth.constants';
import { JwtPayload } from '../auth.service';
import { HybridJwtService } from '../hybrid-jwt.service';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly guardLogger = new Logger(JwtAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
    @Optional() private readonly hybridJwt?: HybridJwtService,
  ) {
    super();
  }

  private extractToken(context: ExecutionContext): string | null {
    const req = context.switchToHttp().getRequest<{
      headers?: { authorization?: string };
    }>();
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token.length > 16384) {
        throw new UnauthorizedException('Bearer token exceeds maximum allowed size');
      }
      return token;
    }
    return null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const rawToken = this.extractToken(context);
    const dualVerify =
      (process.env['PQC_HYBRID_JWT_DUAL_VERIFY'] ?? 'true') !== 'false';

    if (rawToken && this.hybridJwt?.isHybridToken(rawToken)) {
      try {
        const verified = this.hybridJwt.verify(rawToken);
        if ((verified as any).use === 'refresh') {
          throw new UnauthorizedException('Refresh token cannot be used as access token');
        }
        const req = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
        req.user = {
          sub: verified.sub,
          role: verified.role,
          jti: verified.jti,
          iat: verified.iat,
          exp: verified.exp,
        };
      } catch {
        throw new UnauthorizedException('Invalid or expired hybrid token');
      }
    } else {
      if (this.hybridJwt?.isEnabled() && !dualVerify) {
        throw new UnauthorizedException('Classical RS256 tokens rejected when PQC dual-verify is disabled');
      }
      let result = super.canActivate(context);
      if (result instanceof Observable) {
        result = await firstValueFrom(result);
      } else {
        result = await result;
      }

      if (!result) {
        return false;
      }

      const req = context.switchToHttp().getRequest<{ user?: any }>();
      if (req?.user?.use === 'refresh') {
        throw new UnauthorizedException('Refresh token cannot be used as access token');
      }
    }

    const request = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    const user = request.user;

    if (!user || !user.sub) {
      throw new UnauthorizedException('Authentication required');
    }

    // 1. Check Redis token denylist
    if (user.jti) {
      const isDenylisted = await this.redis.isTokenDenylisted(user.jti);
      if (isDenylisted) {
        this.guardLogger.warn(`Token with jti ${user.jti} is denylisted`);
        throw new UnauthorizedException('Token has been revoked');
      }
    }

    // 2. Check dynamic role invalidation / revocation
    if (user.iat) {
      const isRevoked = await this.redis.isTokenRevokedByRoleChange(
        user.sub,
        user.iat,
      );
      if (isRevoked) {
        this.guardLogger.warn(
          `User ${user.sub} token revoked due to role change`,
        );
        throw new UnauthorizedException('Token revoked due to role change');
      }
    }

    // 3. Check inactivity session expiry
    const isExpired = await this.redis.isSessionExpired(
      user.sub,
      SESSION_INACTIVITY_MAX_SECONDS,
    );
    if (isExpired) {
      this.guardLogger.warn(`User ${user.sub} session expired due to inactivity`);
      throw new UnauthorizedException('Session expired due to inactivity');
    }

    // 4. Update activity timestamp in Redis
    await this.redis.setActivity(user.sub, SESSION_INACTIVITY_MAX_SECONDS);

    return true;
  }

  handleRequest<T>(err: Error | null, user: T): T {
    if (err ?? !user) {
      throw err ?? new UnauthorizedException('Authentication required');
    }
    return user;
  }
}
