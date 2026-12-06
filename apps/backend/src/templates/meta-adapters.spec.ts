import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from '../health/health.controller';
import { BillingService } from '../billing/billing.service';
import { MetaMessagesAdapter } from './meta-messages.adapter';
import { MetaTemplatesAdapter } from './meta-templates.adapter';

describe('Real Production Logic Verification (No Mocks/Fake Fallbacks)', () => {
  describe('MetaMessagesAdapter fail-closed production checks', () => {
    it('throws on init in production when DISPATCH_MODE=mock', () => {
      const config: any = {
        get: jest.fn((k: string) => {
          if (k === 'NODE_ENV') return 'production';
          if (k === 'DISPATCH_MODE') return 'mock';
          return undefined;
        }),
      };
      const adapter = new MetaMessagesAdapter(config);
      expect(() => adapter.onModuleInit()).toThrow(/DISPATCH_MODE=mock is forbidden/);
    });

    it('throws on init in production live mode when credentials are missing', () => {
      const origToken = process.env['META_ACCESS_TOKEN'];
      const origPhone = process.env['META_PHONE_NUMBER_ID'];
      delete process.env['META_ACCESS_TOKEN'];
      delete process.env['META_PHONE_NUMBER_ID'];
      try {
        const config: any = {
          get: jest.fn((k: string) => {
            if (k === 'NODE_ENV') return 'production';
            if (k === 'DISPATCH_MODE') return 'live';
            return '';
          }),
        };
        const adapter = new MetaMessagesAdapter(config);
        expect(() => adapter.onModuleInit()).toThrow(/META_ACCESS_TOKEN and META_PHONE_NUMBER_ID/);
      } finally {
        if (origToken !== undefined) process.env['META_ACCESS_TOKEN'] = origToken;
        if (origPhone !== undefined) process.env['META_PHONE_NUMBER_ID'] = origPhone;
      }
    });
  });

  describe('MetaTemplatesAdapter error propagation', () => {
    it('does not return fake APPROVED/GREEN when Meta API returns 500', async () => {
      const config: any = {
        get: jest.fn((k: string) => {
          if (k === 'NODE_ENV') return 'production';
          if (k === 'DISPATCH_MODE') return 'live';
          if (k === 'META_ACCESS_TOKEN') return 'real_token_123';
          if (k === 'META_WABA_ID') return 'waba_123';
          return undefined;
        }),
      };
      const adapter = new MetaTemplatesAdapter(config);
      const origFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: jest.fn().mockResolvedValue('Internal Meta error'),
      }) as any;

      try {
        await expect(adapter.getTemplateStatus('tmpl_1')).rejects.toThrow(
          /Meta template status lookup failed/,
        );
        await expect(adapter.syncQualityScore('tmpl_1')).rejects.toThrow(
          /Meta quality score sync failed/,
        );
      } finally {
        global.fetch = origFetch;
      }
    });
  });

  describe('HealthController real Redis probe', () => {
    it('reports degraded and redis error when redis.ping returns false', async () => {
      const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
      const redis: any = {
        ping: jest.fn().mockResolvedValue(false),
        getCacheMetrics: jest.fn().mockReturnValue({ hits: 0, misses: 0, hitRate: 0 }),
      };
      const controller = new HealthController(prisma, redis);
      const res = await controller.check();

      expect(res.database.status).toBe('ok');
      expect(res.redis.status).toBe('error');
      expect(res.status).toBe('degraded');
    });
  });

  describe('BillingService SMTP enforcement', () => {
    it('throws ServiceUnavailableException when SMTP_HOST is not configured', async () => {
      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ size: BigInt(0) }]),
        messageLog: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
        campaign: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const config: any = { get: jest.fn().mockReturnValue('') };
      const settings: any = {
        get: jest.fn().mockReturnValue(undefined),
        getMetaPricing: jest.fn().mockReturnValue({
          utilityInr: 0.1258,
          marketingInr: 0.7854,
          authenticationInr: 0.1258,
          serviceInr: 0,
          gstRatePercent: 18,
        }),
      };
      const chatStorage: any = {
        getStorageAndUsageStats: jest.fn().mockResolvedValue({
          customOutboundCount: 0,
          customInboundCount: 0,
          totalDiskBytes: 0,
          mediaDiskBytes: 0,
        }),
      };

      const svc = new BillingService(prisma, config, settings, chatStorage);
      await expect(
        svc.shareReportWithInternalTeam({ recipients: ['ops@wealthtransformers.in'] }),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });
});
