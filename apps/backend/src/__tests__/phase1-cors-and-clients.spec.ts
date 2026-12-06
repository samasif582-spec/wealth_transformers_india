import 'reflect-metadata';
import * as crypto from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { isAllowedCorsOrigin } from '../main';
import { ClientsController } from '../clients/clients.controller';

describe('Phase 1 Security Hardening: CORS & ClientsController', () => {
  describe('isAllowedCorsOrigin', () => {
    const allowed = new Set([
      'https://wealthtransformersindia.vercel.app',
      'https://api.wealthtransformers.in',
    ]);

    it('allows requests with no origin (server-to-server / curl)', () => {
      expect(isAllowedCorsOrigin(undefined, allowed, true)).toBe(true);
      expect(isAllowedCorsOrigin(undefined, allowed, false)).toBe(true);
    });

    it('allows exact matches in allowedOrigins in both prod and non-prod', () => {
      expect(isAllowedCorsOrigin('https://wealthtransformersindia.vercel.app', allowed, true)).toBe(true);
      expect(isAllowedCorsOrigin('https://api.wealthtransformers.in', allowed, true)).toBe(true);
    });

    it('allows valid *.vercel.app HTTPS origins and rejects spoofed or HTTP vercel domains', () => {
      expect(isAllowedCorsOrigin('https://wt-preview-123.vercel.app', allowed, true)).toBe(true);
      expect(isAllowedCorsOrigin('http://wt-preview-123.vercel.app', allowed, true)).toBe(false);
      expect(isAllowedCorsOrigin('https://evil.vercel.app.attacker.com', allowed, true)).toBe(false);
      expect(isAllowedCorsOrigin('https://sub.sub.vercel.app', allowed, true)).toBe(false);
    });

    it('allows exact localhost and 127.0.0.1 hostnames ONLY in non-production', () => {
      expect(isAllowedCorsOrigin('http://localhost:5173', allowed, false)).toBe(true);
      expect(isAllowedCorsOrigin('https://127.0.0.1:3000', allowed, false)).toBe(true);

      expect(isAllowedCorsOrigin('http://localhost:5173', allowed, true)).toBe(false);
      expect(isAllowedCorsOrigin('https://127.0.0.1:3000', allowed, true)).toBe(false);
    });

    it('rejects substring/spoofed localhost and 127.0.0.1 origins even in non-production', () => {
      expect(isAllowedCorsOrigin('https://localhost.evil.com', allowed, false)).toBe(false);
      expect(isAllowedCorsOrigin('https://127.0.0.1.evil.com', allowed, false)).toBe(false);
      expect(isAllowedCorsOrigin('https://evil.com/localhost', allowed, false)).toBe(false);
      expect(isAllowedCorsOrigin('not-a-valid-url', allowed, false)).toBe(false);
    });

    it('fails closed for unknown origins', () => {
      expect(isAllowedCorsOrigin('https://attacker.example', allowed, false)).toBe(false);
      expect(isAllowedCorsOrigin('https://attacker.example', allowed, true)).toBe(false);
    });
  });

  describe('ClientsController Phase 1 hardening', () => {
    let controller: ClientsController;
    let mockRedis: { set: jest.Mock; getDel: jest.Mock };
    let mockChatEvents: { stream: jest.Mock };
    let mockChatStorage: { getMediaDir: jest.Mock };

    beforeEach(() => {
      mockRedis = {
        set: jest.fn().mockResolvedValue('OK'),
        getDel: jest.fn(),
      };
      mockChatEvents = {
        stream: jest.fn().mockReturnValue('sse-stream'),
      };
      mockChatStorage = {
        getMediaDir: jest.fn().mockReturnValue('/tmp/media'),
      };
      controller = new ClientsController(
        {} as any,
        mockChatStorage as any,
        mockChatEvents as any,
        mockRedis as any,
      );
    });

    it('requires JWT authentication on GET /clients/chat-media/:filename (no @Public)', () => {
      const isPublic = Reflect.getMetadata('isPublic', ClientsController.prototype.serveChatMedia);
      expect(isPublic).toBeUndefined();
    });

    it('rejects path traversal and sets private Cache-Control and nosniff on serveChatMedia', () => {
      const mockRes: any = {
        setHeader: jest.fn(),
        sendFile: jest.fn(),
      };
      expect(() => controller.serveChatMedia('../../etc/passwd', mockRes)).toThrow();
      controller.serveChatMedia('photo.png', mockRes);
      expect(mockRes.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=31536000, immutable');
      expect(mockRes.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(mockRes.sendFile).toHaveBeenCalledWith('photo.png', {
        root: '/tmp/media',
        maxAge: '365d',
        immutable: true,
      });
    });

    it('removes verifyLegacyRs256Token and rejects SSE without a ticket', async () => {
      expect((ClientsController.prototype as any).verifyLegacyRs256Token).toBeUndefined();

      const mockRes: any = { setHeader: jest.fn() };
      await expect(controller.streamChatEvents(undefined, mockRes)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects invalid or already-consumed SSE tickets', async () => {
      mockRedis.getDel.mockResolvedValue(null);
      const mockRes: any = { setHeader: jest.fn() };

      await expect(controller.streamChatEvents('bad-ticket', mockRes)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects SSE tickets with non-admin role', async () => {
      mockRedis.getDel.mockResolvedValue(JSON.stringify({ userId: 'u1', role: 'Viewer' }));
      const mockRes: any = { setHeader: jest.fn() };

      await expect(controller.streamChatEvents('valid-ticket', mockRes)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('consumes single-use SHA-256 hashed SSE ticket and opens stream for Admin/Super_Admin', async () => {
      const rawTicket = 'opaque-ticket-123';
      const expectedHash = crypto.createHash('sha256').update(rawTicket).digest('hex');
      mockRedis.getDel.mockResolvedValue(
        JSON.stringify({ userId: 'u1', role: UserRole.Admin }),
      );
      const mockRes: any = { setHeader: jest.fn() };

      const result = await controller.streamChatEvents(rawTicket, mockRes);
      expect(mockRedis.getDel).toHaveBeenCalledWith(`wt:sse:ticket:${expectedHash}`);
      expect(mockRes.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache, no-transform');
      expect(result).toBe('sse-stream');
    });
  });
});
