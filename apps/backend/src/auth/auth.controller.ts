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
} from '@nestjs/common';
import { CookieOptions, Request, Response } from 'express';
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
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto?: RefreshTokenDto,
  ): Promise<Omit<TokenPair, 'refreshToken'>> {
    const refreshToken = extractCookie(req, REFRESH_COOKIE_NAME) || dto?.refreshToken;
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
    const refreshToken = extractCookie(req, REFRESH_COOKIE_NAME) || body?.refreshToken;
    const { maxAge: _m, ...clearOptions } = getRefreshCookieOptions();
    res.clearCookie(REFRESH_COOKIE_NAME, clearOptions);
    return this.authService.logout(user.sub, user.jti, refreshToken);
  }

  @Get('me')
  @HttpCode(HttpStatus.OK)
  async getMe(@CurrentUser() user: JwtPayload): Promise<SanitizedUser> {
    return this.authService.getMe(user.sub);
  }

  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  async setupTotp(
    @CurrentUser() user: JwtPayload,
  ): Promise<{ secret: string; qrCodeDataUrl: string }> {
    return this.authService.setupTotp(user.sub);
  }

  @Post('totp/verify')
  @HttpCode(HttpStatus.OK)
  async verifyTotp(
    @CurrentUser() user: JwtPayload,
    @Body() dto: TotpVerifyDto,
  ): Promise<{ success: boolean }> {
    return this.authService.verifyTotp(user.sub, dto.code);
  }
}
