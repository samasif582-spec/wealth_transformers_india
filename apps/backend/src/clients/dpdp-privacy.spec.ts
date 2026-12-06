import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountStatus, CategoryTier, ConsentStatus } from '@prisma/client';

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: jest.fn().mockResolvedValue({ id: 'mock-job' }),
    getJobs: jest.fn().mockResolvedValue([]),
    close: jest.fn().mockResolvedValue(undefined),
  })),
}));

import { ClientsService } from './clients.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { CsvImportService } from './csv-import.service';
import { MetaMessagesAdapter } from '../templates/meta-messages.adapter';
import { ChatStorageService } from './chat-storage.service';
import { PqcColumnService } from '../crypto/pqc-column.service';

describe('ClientsService — DPDP/GDPR Privacy (Export & Right-to-Erasure)', () => {
  let service: ClientsService;
  let mockPrisma: any;
  let mockRedis: any;
  let mockAudit: any;
  let mockCsvImport: any;
  let mockConfig: any;
  let mockMetaAdapter: any;
  let mockChatStorage: any;
  let mockPqcColumn: any;
  let mockExportQueue: any;
  let mockCampaignQueue: any;

  const syntheticClientId = '11111111-2222-3333-4444-555555555555';

  beforeEach(() => {
    mockPrisma = {
      client: {
        findMany: jest.fn(),
        count: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: syntheticClientId }),
      },
      clientTag: {
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      chatMessage: {
        deleteMany: jest.fn().mockResolvedValue({ count: 5 }),
      },
      messageLog: {
        updateMany: jest.fn().mockResolvedValue({ count: 3 }),
      },
      whatsappConsent: {
        create: jest.fn().mockResolvedValue({ id: 'consent-1' }),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      $transaction: jest.fn(async (cb) => cb(mockPrisma)),
    };

    mockRedis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
      exists: jest.fn().mockResolvedValue(0),
      invalidateCache: jest.fn().mockResolvedValue(undefined),
    };

    mockAudit = { log: jest.fn().mockResolvedValue(undefined) };
    mockCsvImport = { processImport: jest.fn() };
    mockConfig = { get: jest.fn((_k: string, def?: any) => def ?? 'localhost') };
    mockMetaAdapter = {};
    mockChatStorage = {};

    mockPqcColumn = {
      isEnabled: jest.fn().mockReturnValue(true),
      decryptColumn: jest.fn((cipher: Buffer) => cipher.toString('utf8')),
      computePhoneBlindIndex: jest.fn(),
      computeBlindIndex: jest.fn(),
    };

    service = new ClientsService(
      mockPrisma as PrismaService,
      mockRedis as RedisService,
      mockAudit as AuditService,
      mockCsvImport as CsvImportService,
      mockConfig as ConfigService,
      mockMetaAdapter as MetaMessagesAdapter,
      mockChatStorage as ChatStorageService,
      undefined,
      undefined,
      undefined,
      mockPqcColumn as PqcColumnService,
    );

    mockExportQueue = {
      add: jest.fn().mockResolvedValue({ id: 'export-job-1' }),
    };
    mockCampaignQueue = {
      getJobs: jest.fn().mockResolvedValue([]),
    };
    (service as any).exportQueue = mockExportQueue;
    (service as any).campaignQueue = mockCampaignQueue;
  });

  describe('DPDP Right-to-Data-Portability Export', () => {
    it('decrypts and includes all PII & consent fields while stripping internal ciphertext/hash columns', async () => {
      const createdAt = new Date('2026-01-10T00:00:00.000Z');
      const updatedAt = new Date('2026-02-15T00:00:00.000Z');

      mockPrisma.client.findMany.mockResolvedValue([
        {
          id: syntheticClientId,
          fullName: 'Synthetic Client One',
          whatsappNumber: '[REDACTED]',
          whatsappNumberEnc: Buffer.from('+919900000101', 'utf8'),
          whatsappNumberHash: 'blind-phone-hash',
          email: '[REDACTED]',
          emailEnc: Buffer.from('synthetic.one@example.test', 'utf8'),
          emailHash: 'blind-email-hash',
          dateOfBirth: null,
          dateOfBirthEnc: Buffer.from('1992-04-15', 'utf8'),
          piiKid: 'kek-v1',
          communicationConsent: ConsentStatus.OPTED_IN,
          categoryTier: CategoryTier.HNI,
          preferredLanguage: 'en',
          accountStatus: AccountStatus.ACTIVE,
          createdAt,
          updatedAt,
          deletedAt: null,
          tags: [],
        },
      ]);
      mockPrisma.client.count.mockResolvedValue(1);

      const result = await service.export({ communicationConsent: ConsentStatus.OPTED_IN });

      expect(result.jobId).toBe('export-job-1');
      expect(result.count).toBe(1);
      expect(result.records).toHaveLength(1);

      const exported = result.records[0] as Record<string, any>;
      expect(exported.id).toBe(syntheticClientId);
      expect(exported.fullName).toBe('Synthetic Client One');
      expect(exported.whatsappNumber).toBe('+919900000101');
      expect(exported.email).toBe('synthetic.one@example.test');
      expect(exported.dateOfBirth).toEqual(new Date('1992-04-15'));
      expect(exported.communicationConsent).toBe(ConsentStatus.OPTED_IN);
      expect(exported.categoryTier).toBe(CategoryTier.HNI);
      expect(exported.preferredLanguage).toBe('en');
      expect(exported.accountStatus).toBe(AccountStatus.ACTIVE);

      // Internal encrypted/blind-index columns must not leak into portable export
      expect(exported).not.toHaveProperty('whatsappNumberEnc');
      expect(exported).not.toHaveProperty('whatsappNumberHash');
      expect(exported).not.toHaveProperty('emailEnc');
      expect(exported).not.toHaveProperty('emailHash');
      expect(exported).not.toHaveProperty('dateOfBirthEnc');
      expect(exported).not.toHaveProperty('piiKid');

      expect(mockExportQueue.add).toHaveBeenCalledWith(
        'export-clients',
        expect.objectContaining({
          total: 1,
          records: expect.arrayContaining([
            expect.objectContaining({
              id: syntheticClientId,
              fullName: 'Synthetic Client One',
              whatsappNumber: '+919900000101',
              email: 'synthetic.one@example.test',
              communicationConsent: ConsentStatus.OPTED_IN,
              categoryTier: CategoryTier.HNI,
            }),
          ]),
        }),
        expect.objectContaining({ attempts: 3 }),
      );
    });
  });

  describe('DPDP Right-to-Erasure Anonymization & Queue/Redis Purge', () => {
    it('scrubs all PII, encrypted/hash columns, tags, chat messages, message logs, sets Redis suppression, and purges queued jobs', async () => {
      mockPrisma.client.findUnique.mockResolvedValue({
        id: syntheticClientId,
        fullName: 'Synthetic Client One',
        whatsappNumber: '+919900000101',
        email: 'synthetic.one@example.test',
      });

      const targetJob = { data: { clientId: syntheticClientId }, remove: jest.fn().mockResolvedValue(undefined) };
      const otherJob = { data: { clientId: '99999999-8888-7777-6666-555555555555' }, remove: jest.fn() };
      mockCampaignQueue.getJobs.mockResolvedValue([targetJob, otherJob]);

      const res = await service.eraseClient(
        syntheticClientId,
        { confirmed: true, reason: 'DPDP Section 12 erasure' },
        'admin-actor-1',
      );

      expect(res.success).toBe(true);
      expect(res.clientId).toBe(syntheticClientId);
      expect(typeof res.erasedAt).toBe('string');

      const expectedToken = `ERASED_${syntheticClientId}`;
      const expectedPhone = `+ERASED_${syntheticClientId.replace(/-/g, '').slice(0, 10)}`;
      expect(expectedPhone.length).toBeLessThanOrEqual(20);

      expect(mockPrisma.client.update).toHaveBeenCalledWith({
        where: { id: syntheticClientId },
        data: expect.objectContaining({
          fullName: expectedToken,
          email: `${expectedToken}@deleted.local`,
          emailHash: null,
          emailEnc: null,
          whatsappNumber: expectedPhone,
          whatsappNumberHash: null,
          whatsappNumberEnc: null,
          dateOfBirth: null,
          dateOfBirthEnc: null,
          piiKid: null,
          lastMessagePreview: null,
          accountStatus: AccountStatus.INACTIVE,
          communicationConsent: ConsentStatus.OPTED_OUT,
          deletedAt: expect.any(Date),
        }),
      });

      expect(mockPrisma.clientTag.deleteMany).toHaveBeenCalledWith({ where: { clientId: syntheticClientId } });
      expect(mockPrisma.chatMessage.deleteMany).toHaveBeenCalledWith({ where: { clientId: syntheticClientId } });
      expect(mockPrisma.messageLog.updateMany).toHaveBeenCalledWith({
        where: { clientId: syntheticClientId },
        data: { variableValues: { '1': expectedToken } },
      });

      expect(mockPrisma.whatsappConsent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          clientId: syntheticClientId,
          consentStatus: ConsentStatus.OPTED_OUT,
          consentSource: 'API',
          recordedByUserId: 'admin-actor-1',
        }),
      });

      const auditCall = mockPrisma.auditLog.create.mock.calls[0][0];
      expect(auditCall.data.metadata).toEqual(
        expect.objectContaining({
          action: 'DPDP_RIGHT_TO_ERASURE',
          reason: 'DPDP Section 12 erasure',
        }),
      );
      expect(JSON.stringify(auditCall.data)).not.toContain('Synthetic Client One');
      expect(JSON.stringify(auditCall.data)).not.toContain('+919900000101');
      expect(JSON.stringify(auditCall.data)).not.toContain('synthetic.one@example.test');

      expect(mockRedis.set).toHaveBeenCalledWith(
        `consent:suppressed:${syntheticClientId}`,
        'OPTED_OUT',
        'EX',
        86400 * 365,
      );
      expect(mockRedis.invalidateCache).toHaveBeenCalledWith('wt:cache:clients:stats');

      expect(mockCampaignQueue.getJobs).toHaveBeenCalledWith(['waiting', 'delayed']);
      expect(targetJob.remove).toHaveBeenCalledTimes(1);
      expect(otherJob.remove).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when client does not exist', async () => {
      mockPrisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.eraseClient('00000000-0000-0000-0000-000000000000', {
          confirmed: true,
          reason: 'Non-existent check',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
