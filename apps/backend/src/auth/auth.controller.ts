import {
  Controller,
  Post,
  Get,
  Body,
  HttpCode,
  HttpStatus,
  Req,
  Res,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { CookieOptions, Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import {
  AuthService,
  JwtPayload,
  LoginResponse,
  SanitizedUser,
  TokenPair,
} from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { TotpVerifyDto } from './dto/totp-verify.dto';

const REFRESH_COOKIE_NAME = 'wt_refresh_token';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

function extractCookie(req: Request, name: string): string | undefined {
  const parsedCookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (parsedCookies && typeof parsedCookies[name] === 'string') {
    return parsedCookies[name];
  }
  const header = req.headers?.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const rawList = [
    process.env.FRONTEND_URL || '',
    process.env.CORS_ORIGINS || '',
  ]
    .join(',')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const candidate of rawList) {
    try {
      origins.add(new URL(candidate).origin);
    } catch {
      // ignore malformed URL
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

function assertAllowedOrigin(req: Request, usingCookie: boolean): void {
  const originHeader = typeof req.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  const refererHeader = typeof req.headers?.referer === 'string' ? req.headers.referer.trim() : '';
  const isProd = process.env.NODE_ENV === 'production';

  if (!originHeader && !refererHeader) {
    if (isProd && usingCookie) {
      throw new ForbiddenException('Missing Origin/Referer header on cookie-authenticated request');
    }
    return;
  }

  const allowed = getAllowedOrigins();
  if (allowed.size === 0 && !isProd) {
    return;
  }

  const candidate = originHeader || refererHeader;
  let parsedOrigin = '';
  try {
    parsedOrigin = new URL(candidate).origin;
  } catch {
    throw new ForbiddenException('Invalid Origin/Referer header');
  }

  if (!allowed.has(parsedOrigin)) {
    throw new ForbiddenException(`Origin "${parsedOrigin}" is not in the CSRF allowlist`);
  }
}

function getRefreshCookieOptions(): CookieOptions {
  const isProd = process.env.NODE_ENV === 'production';
  const refreshTtlSec = Number(process.env.JWT_REFRESH_TOKEN_TTL || 604800);
  return {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: REFRESH_COOKIE_PATH,
    maxAge: refreshTtlSec * 1000,
  };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Omit<LoginResponse, 'refreshToken'>> {
    const ip = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const result = await this.authService.login(loginDto, ip);
    res.cookie(REFRESH_COOKIE_NAME, result.refreshToken, getRefreshCookieOptions());
    const { refreshToken: _rt, ...safeResponse } = result;
    return safeResponse;
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto?: RefreshTokenDto,
  ): Promise<Omit<TokenPair, 'refreshToken'>> {
    const cookieToken = extractCookie(req, REFRESH_COOKIE_NAME);
    assertAllowedOrigin(req, Boolean(cookieToken));
    const refreshToken = cookieToken || dto?.refreshToken;
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token is required');
    }
    const tokens = await this.authService.refresh(refreshToken);
    res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, getRefreshCookieOptions());
    const { refreshToken: _rt, ...safeTokens } = tokens;
    return safeTokens;
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentUser() user: JwtPayload,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body?: { refreshToken?: string },
  ): Promise<{ success: boolean }> {
    const cookieToken = extractCookie(req, REFRESH_COOKIE_NAME);
    assertAllowedOrigin(req, Boolean(cookieToken));
    const refreshToken = cookieToken || body?.refreshToken;
    const { maxAge: _m, ...clearOptions } = getRefreshCookieOptions();
    res.clearCookie(REFRESH_COOKIE_NAME, clearOptions);
    return this.authService.logout(user.sub, user.jti, refreshToken);
  }

  @Get('me')
  @HttpCode(HttpStatus.OK)
  async getMe(@CurrentUser() user: JwtPayload): Promise<SanitizedUser> {
    return this.authService.getMe(user.sub);
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  async setupTotp(
    @CurrentUser() user: JwtPayload,
  ): Promise<{ secret: string; qrCodeDataUrl: string }> {
    return this.authService.setupTotp(user.sub);
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('totp/verify')
  @HttpCode(HttpStatus.OK)
  async verifyTotp(
    @CurrentUser() user: JwtPayload,
    @Body() dto: TotpVerifyDto,
  ): Promise<{ success: boolean }> {
    return this.authService.verifyTotp(user.sub, dto.code);
  }
}
