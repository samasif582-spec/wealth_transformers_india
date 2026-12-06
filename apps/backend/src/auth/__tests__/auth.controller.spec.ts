import { Test, TestingModule } from '@nestjs/testing';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { UserRole } from '@prisma/client';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: any;

  const mockUserPayload = {
    sub: 'user-1',
    role: UserRole.Admin,
    jti: 'access-jti-1',
  };

  beforeEach(async () => {
    authService = {
      login: jest.fn().mockResolvedValue({
        accessToken: 'access.token',
        refreshToken: 'refresh.token',
        expiresIn: 900,
        user: { id: 'user-1', email: 'admin@wealthtrade.in', role: UserRole.Admin },
      }),
      refresh: jest.fn().mockResolvedValue({
        accessToken: 'new.access.token',
        refreshToken: 'new.refresh.token',
        expiresIn: 900,
      }),
      logout: jest.fn().mockResolvedValue({ success: true }),
      getMe: jest.fn().mockResolvedValue({
        id: 'user-1',
        email: 'admin@wealthtrade.in',
        role: UserRole.Admin,
      }),
      setupTotp: jest.fn().mockResolvedValue({
        secret: 'base32secret',
        qrCodeDataUrl: 'data:image/png;base64,...',
      }),
      verifyTotp: jest.fn().mockResolvedValue({ success: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should call authService.login and set httpOnly refresh cookie', async () => {
    const dto = { email: 'admin@wealthtrade.in', password: 'Password@123' };
    const req = { ip: '127.0.0.1' } as any;
    const resMock = { cookie: jest.fn(), clearCookie: jest.fn() } as any;
    const res = await controller.login(dto, req, resMock);

    expect(authService.login).toHaveBeenCalledWith(dto, '127.0.0.1');
    expect(resMock.cookie).toHaveBeenCalledWith(
      'wt_refresh_token',
      'refresh.token',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/v1/auth',
      }),
    );
    expect(res).toHaveProperty('accessToken');
    expect(res).not.toHaveProperty('refreshToken');
  });

  it('should call authService.refresh from cookie first and fallback to body', async () => {
    const reqWithCookie = { headers: { cookie: 'wt_refresh_token=cookie.refresh.token' } } as any;
    const resMock = { cookie: jest.fn(), clearCookie: jest.fn() } as any;
    const res1 = await controller.refresh(reqWithCookie, resMock, { refreshToken: 'body.token' });

    expect(authService.refresh).toHaveBeenCalledWith('cookie.refresh.token');
    expect(resMock.cookie).toHaveBeenCalledWith(
      'wt_refresh_token',
      'new.refresh.token',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' }),
    );
    expect(res1).toHaveProperty('accessToken');
    expect(res1).not.toHaveProperty('refreshToken');

    const reqWithoutCookie = { headers: {} } as any;
    await controller.refresh(reqWithoutCookie, resMock, { refreshToken: 'refresh.token' });
    expect(authService.refresh).toHaveBeenCalledWith('refresh.token');
  });

  it('should call authService.logout and clear refresh cookie', async () => {
    const req = { headers: { cookie: 'wt_refresh_token=cookie.refresh.token' } } as any;
    const resMock = { cookie: jest.fn(), clearCookie: jest.fn() } as any;
    const res = await controller.logout(mockUserPayload, req, resMock, { refreshToken: 'refresh.token' });

    expect(resMock.clearCookie).toHaveBeenCalledWith(
      'wt_refresh_token',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/v1/auth',
      }),
    );
    expect(authService.logout).toHaveBeenCalledWith('user-1', 'access-jti-1', 'cookie.refresh.token');
    expect(res).toEqual({ success: true });
  });

  it('should reject cross-site Origin mismatch on refresh and logout (CSRF defense)', async () => {
    const evilReq = {
      headers: {
        cookie: 'wt_refresh_token=cookie.refresh.token',
        origin: 'https://evil.example.com',
      },
    } as any;
    const resMock = { cookie: jest.fn(), clearCookie: jest.fn() } as any;

    await expect(controller.refresh(evilReq, resMock, {})).rejects.toThrow(/CSRF/);
    await expect(controller.logout(mockUserPayload, evilReq, resMock, {})).rejects.toThrow(/CSRF/);
  });

  it('should call authService.getMe', async () => {
    const res = await controller.getMe(mockUserPayload);

    expect(authService.getMe).toHaveBeenCalledWith('user-1');
    expect(res).toHaveProperty('id', 'user-1');
  });

  it('should call authService.setupTotp', async () => {
    const res = await controller.setupTotp(mockUserPayload);

    expect(authService.setupTotp).toHaveBeenCalledWith('user-1');
    expect(res).toHaveProperty('secret');
  });

  it('should call authService.verifyTotp', async () => {
    const res = await controller.verifyTotp(mockUserPayload, { code: '123456' });

    expect(authService.verifyTotp).toHaveBeenCalledWith('user-1', '123456');
    expect(res).toEqual({ success: true });
  });
});
