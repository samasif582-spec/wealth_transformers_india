import { ConflictException, HttpStatus } from '@nestjs/common';

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: jest.fn(),
    close: jest.fn(),
  })),
}));

import { ClientsService } from '../clients/clients.service';
import { SettingsService } from '../settings/settings.service';
import { AutoReplyController } from '../chat/auto-reply.controller';
import { BillingService } from '../billing/billing.service';
import { claimBackfillBatchIds } from '../../scripts/pqc-backfill';

describe('WS6 Optimistic Locking & WS7 Pessimistic Locking', () => {
  describe('WS6: ClientsService optimistic concurrency', () => {
    it('allows only one of two concurrent updates with the same version and throws ConflictException (409) for the loser', async () => {
      let dbRow = {
        id: 'client-1',
        fullName: 'Alice',
        whatsappNumber: '+919876543210',
        email: 'alice@example.com',
        preferredLanguage: 'en',
        categoryTier: 'RETAIL',
        communicationConsent: 'OPTED_IN',
        accountStatus: 'ACTIVE',
        deletedAt: null,
        version: 1,
        tags: [],
        consentRecords: [],
      };

      const prismaMock: any = {
        client: {
          findFirst: jest.fn(async () => ({ ...dbRow })),
          findUnique: jest.fn(async () => ({ ...dbRow })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.id === dbRow.id && where.version === dbRow.version) {
              dbRow = {
                ...dbRow,
                ...(data.fullName ? { fullName: data.fullName } : {}),
                version: dbRow.version + (data.version?.increment ?? 1),
              };
              return { count: 1 };
            }
            return { count: 0 };
          }),
          update: jest.fn(),
        },
      };

      const auditMock: any = { log: jest.fn(async () => undefined) };
      const redisMock: any = { invalidateCache: jest.fn(async () => undefined) };

      const service = new ClientsService(
        prismaMock,
        redisMock,
        auditMock,
        {} as any,
        { get: jest.fn() } as any,
        {} as any,
        {} as any,
      );

      const [res1, res2] = await Promise.allSettled([
        service.update('client-1', { fullName: 'Alice One', version: 1 }, 'user-a'),
        service.update('client-1', { fullName: 'Alice Two', version: 1 }, 'user-b'),
      ]);

      const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
      const rejected = [res1, res2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect((fulfilled[0] as PromiseFulfilledResult<any>).value.version).toBe(2);

      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect(rejected[0].reason.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(rejected[0].reason.message).toBe(
        'Record was modified by another operator. Reload and retry.',
      );
    });

    it('increments version on legacy update calls that omit version', async () => {
      const dbRow = {
        id: 'client-2',
        fullName: 'Bob',
        whatsappNumber: '+919876543211',
        communicationConsent: 'PENDING',
        deletedAt: null,
        version: 3,
        tags: [],
        consentRecords: [],
      };

      const prismaMock: any = {
        client: {
          findFirst: jest.fn(async () => ({ ...dbRow })),
          update: jest.fn(async ({ data }: any) => ({
            ...dbRow,
            fullName: data.fullName,
            version: dbRow.version + (data.version?.increment ?? 0),
          })),
        },
      };

      const service = new ClientsService(
        prismaMock,
        { invalidateCache: jest.fn(async () => undefined) } as any,
        { log: jest.fn(async () => undefined) } as any,
        {} as any,
        { get: jest.fn() } as any,
        {} as any,
        {} as any,
      );

      const updated = await service.update('client-2', { fullName: 'Bob Updated' });
      expect(prismaMock.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fullName: 'Bob Updated',
            version: { increment: 1 },
          }),
        }),
      );
      expect(updated.version).toBe(4);
    });
  });

  describe('WS6: SettingsService & AutoReplyController optimistic concurrency', () => {
    it('throws ConflictException (409) when two concurrent settings updates race with the same version', async () => {
      let row = {
        key: 'auto_reply_config',
        value: { enabled: true },
        version: 1,
        updatedByUserId: null as string | null,
      };

      const prismaMock: any = {
        applicationSetting: {
          findMany: jest.fn(async () => [row]),
          findUnique: jest.fn(async ({ where }: any) =>
            where.key === row.key ? { ...row } : null,
          ),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.key === row.key && where.version === row.version) {
              row = {
                ...row,
                value: data.value,
                version: row.version + (data.version?.increment ?? 1),
              };
              return { count: 1 };
            }
            return { count: 0 };
          }),
          upsert: jest.fn(),
        },
      };

      const settingsService = new SettingsService(
        prismaMock,
        { log: jest.fn(async () => undefined) } as any,
      );
      await settingsService.loadAllSettings();

      const [r1, r2] = await Promise.allSettled([
        settingsService.update('auto_reply_config', { enabled: false }, 'admin-1', 1),
        settingsService.update('auto_reply_config', { enabled: true }, 'admin-2', 1),
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect((fulfilled[0] as PromiseFulfilledResult<any>).value.version).toBe(2);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect(rejected[0].reason.getStatus()).toBe(HttpStatus.CONFLICT);
    });

    it('AutoReplyController passes and returns version on GET/PUT /auto-replies/config', async () => {
      const settingsServiceMock: any = {
        getVersion: jest.fn(() => 4),
        update: jest.fn(async (_key: string, val: any, _actor: string, expectedVersion?: number) => ({
          key: 'auto_reply_config',
          value: val,
          version: (expectedVersion ?? 4) + 1,
        })),
      };
      const llmMock: any = {
        getActiveConfig: jest.fn(() => ({
          enabled: true,
          greetingTriggers: ['hi'],
          greetingMessage: 'Hello',
          fallbackMessage: 'Fallback',
          maxUnescortedTurns: 3,
          escalationKeywords: ['AGENT'],
          escalationMessage: 'Escalating',
          stopConfirmationMessage: 'Stopped',
          startConfirmationMessage: 'Started',
          faqRules: [],
        })),
      };

      const controller = new AutoReplyController(settingsServiceMock, llmMock);
      const fetched = controller.getConfig();
      expect(fetched.version).toBe(4);

      const saved = await controller.updateConfig(
        { enabled: false, version: 4 },
        { sub: 'admin-1' } as any,
      );
      expect(settingsServiceMock.update).toHaveBeenCalledWith(
        'auto_reply_config',
        expect.objectContaining({ enabled: false }),
        'admin-1',
        4,
      );
      expect(saved.version).toBe(5);
    });
  });

  describe('WS7: Pessimistic locking helpers', () => {
    it('claimBackfillBatchIds issues FOR UPDATE SKIP LOCKED with bounded limit', async () => {
      const queryRawUnsafe = jest.fn(async () => [{ id: 'c1' }, { id: 'c2' }]);
      const rows = await claimBackfillBatchIds(
        { $queryRawUnsafe: queryRawUnsafe } as any,
        'clients',
        '("whatsapp_number_enc" IS NULL OR "whatsapp_number_hash" IS NULL)',
        50,
      );

      expect(rows).toEqual([{ id: 'c1' }, { id: 'c2' }]);
      expect(queryRawUnsafe).toHaveBeenCalledWith(
        'SELECT id FROM "clients" WHERE ("whatsapp_number_enc" IS NULL OR "whatsapp_number_hash" IS NULL) ORDER BY id ASC LIMIT $1 FOR UPDATE SKIP LOCKED',
        50,
      );
    });

    it('BillingService.executeWithPessimisticQuotaLock uses SELECT ... FOR UPDATE inside $transaction', async () => {
      const txQueryRawUnsafe = jest.fn(async () => [
        { key: 'monthly_quota_balance', value: { remaining: 100 } },
      ]);
      const prismaMock: any = {
        $transaction: jest.fn(async (fn: any) =>
          fn({ $queryRawUnsafe: txQueryRawUnsafe }),
        ),
      };

      const billingService = new BillingService(
        prismaMock,
        { get: jest.fn() } as any,
        { getMetaPricing: jest.fn(), get: jest.fn() } as any,
        {} as any,
      );

      const result = await billingService.executeWithPessimisticQuotaLock(
        'monthly_quota_balance',
        async (_tx, lockedRow) => {
          const remaining = (lockedRow?.value as { remaining: number })?.remaining ?? 0;
          return { allowed: remaining >= 10, remainingAfter: remaining - 10 };
        },
      );

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(txQueryRawUnsafe).toHaveBeenCalledWith(
        'SELECT key, value FROM "application_settings" WHERE key = $1 FOR UPDATE',
        'monthly_quota_balance',
      );
      expect(result).toEqual({ allowed: true, remainingAfter: 90 });
    });
  });
});
