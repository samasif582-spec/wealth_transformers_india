import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AccountStatus, CampaignStatus, CampaignType, TemplateStatus, UserRole } from '@prisma/client';
import * as crypto from 'crypto';
import { of } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import { ClientsController } from '../clients/clients.controller';
import { hashRefreshToken } from '../crypto/password-hash';
import { RedisService } from '../redis/redis.service';
import { WebhooksService } from '../webhooks/webhooks.service';

describe('WS8 Race Condition & Concurrency Regression Suite', () => {
  describe('1. Refresh-token rotation (AuthService.refresh)', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const createRs256JwtService = () =>
      new JwtService({
        privateKey,
        publicKey,
        signOptions: { algorithm: 'RS256' },
      });

    it('allows only ONE concurrent refresh to succeed when two requests race with the same token', async () => {
      const jwtService = createRs256JwtService();
      const config = {
        get: jest.fn((_key: string, def?: unknown) => def),
      } as unknown as ConfigService;

      const userId = 'user-111';
      const initialRefreshToken = jwtService.sign(
        { sub: userId, role: UserRole.Admin, jti: 'jti-initial-1' },
        { expiresIn: 604800 },
      );
      let currentHash = hashRefreshToken(initialRefreshToken);

      const usedKeys = new Set<string>();
      const redisMock = {
        isTokenDenylisted: jest.fn().mockResolvedValue(false),
        setNxEx: jest.fn(async (key: string) => {
          if (usedKeys.has(key)) return false;
          usedKeys.add(key);
          return true;
        }),
        denylistToken: jest.fn().mockResolvedValue(undefined),
        setActivity: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const prismaMock = {
        user: {
          findFirst: jest.fn(async () => ({
            id: userId,
            role: UserRole.Admin,
            accountStatus: AccountStatus.ACTIVE,
            refreshTokenHash: currentHash,
            deletedAt: null,
          })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.id === userId && where.refreshTokenHash === currentHash) {
              currentHash = data.refreshTokenHash;
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
      } as any;

      const authService = new AuthService(jwtService, config, prismaMock, redisMock);

      const results = await Promise.allSettled([
        authService.refresh(initialRefreshToken),
        authService.refresh(initialRefreshToken),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(UnauthorizedException);
      expect(rejected[0].reason.message).toBe('Refresh token already rotated or revoked');
    });

    it('enforces DB CAS updateMany even when jti is absent', async () => {
      const jwtService = createRs256JwtService();
      const config = {
        get: jest.fn((_key: string, def?: unknown) => def),
      } as unknown as ConfigService;

      const userId = 'user-222';
      const initialRefreshToken = jwtService.sign(
        { sub: userId, role: UserRole.Admin },
        { expiresIn: 604800 },
      );
      let currentHash = hashRefreshToken(initialRefreshToken);

      const redisMock = {
        isTokenDenylisted: jest.fn().mockResolvedValue(false),
        setNxEx: jest.fn().mockResolvedValue(true),
        denylistToken: jest.fn().mockResolvedValue(undefined),
        setActivity: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const prismaMock = {
        user: {
          findFirst: jest.fn(async () => ({
            id: userId,
            role: UserRole.Admin,
            accountStatus: AccountStatus.ACTIVE,
            refreshTokenHash: currentHash,
            deletedAt: null,
          })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.id === userId && where.refreshTokenHash === currentHash) {
              currentHash = data.refreshTokenHash;
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
      } as any;

      const authService = new AuthService(jwtService, config, prismaMock, redisMock);

      const results = await Promise.allSettled([
        authService.refresh(initialRefreshToken),
        authService.refresh(initialRefreshToken),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(UnauthorizedException);
      expect(rejected[0].reason.message).toBe('Refresh token already rotated or revoked');
    });
  });

  describe('2. Lockout counters (RedisService.incrementLockout)', () => {
    it('atomically increments and sets EXPIRE only once via Lua script under concurrency', async () => {
      const store = new Map<string, { val: number; ttl?: number }>();
      const evalMock = jest.fn(async (script: string, _numKeys: number, key: string, ttl: number) => {
        expect(script).toContain("redis.call('INCR', KEYS[1])");
        expect(script).toContain("redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))");
        const entry = store.get(key) ?? { val: 0 };
        entry.val += 1;
        if (entry.val === 1) {
          entry.ttl = ttl;
        }
        store.set(key, entry);
        return entry.val;
      });

      const config = {
        get: jest.fn((key: string, def?: unknown) => {
          if (key === 'REDIS_PASSWORD') return 'test-pass';
          return def;
        }),
      } as unknown as ConfigService;

      const redisService = new RedisService(config);
      (redisService as any).client = {
        eval: evalMock,
        quit: jest.fn(),
        on: jest.fn(),
      };

      const counts = await Promise.all(
        Array.from({ length: 10 }, () => redisService.incrementLockout('user-lock-1', 900)),
      );

      expect(counts.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(evalMock).toHaveBeenCalledTimes(10);
      expect(store.get('auth:lockout:user-lock-1')).toEqual({ val: 10, ttl: 900 });
    });
  });

  describe('3. Broadcast dispatch (CampaignsService.dispatch)', () => {
    it('deduplicates BullMQ jobs via SHA-256 idempotencyKey + jobId under concurrent dispatch', async () => {
      const campaignId = 'camp-1';
      const templateId = 'tpl-1';
      const clientId = 'client-1';
      const expectedKey = crypto
        .createHash('sha256')
        .update(`${campaignId}:${clientId}:${templateId}`)
        .digest('hex');

      const messageLogKeys = new Set<string>();
      const enqueuedJobs = new Map<string, any>();

      const prismaMock = {
        campaign: {
          findUnique: jest.fn(async () => ({
            id: campaignId,
            name: 'Diwali Offer',
            status: CampaignStatus.APPROVED,
            campaignType: CampaignType.PROMOTIONAL,
            templateId,
            segmentFilter: {},
            template: { id: templateId, name: 'tpl', status: TemplateStatus.APPROVED, category: 'MARKETING' },
          })),
        },
        client: {
          findMany: jest.fn(async () => [
            { id: clientId, fullName: 'Asha', whatsappNumber: '+919999999999', preferredLanguage: 'en' },
          ]),
        },
        $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => {
          const tx = {
            campaign: {
              update: jest.fn(async ({ data }: any) => ({ id: campaignId, ...data })),
            },
            campaignRecipient: {
              createMany: jest.fn(async () => ({ count: 1 })),
            },
            messageLog: {
              createMany: jest.fn(async ({ data }: any) => {
                let inserted = 0;
                for (const row of data) {
                  if (!messageLogKeys.has(row.idempotencyKey)) {
                    messageLogKeys.add(row.idempotencyKey);
                    inserted++;
                  }
                }
                return { count: inserted };
              }),
            },
          };
          return cb(tx);
        }),
      } as any;

      const queueMock = {
        addBulk: jest.fn(async (jobs: any[]) => {
          for (const job of jobs) {
            // BullMQ ignores duplicate jobId
            if (!enqueuedJobs.has(job.opts.jobId)) {
              enqueuedJobs.set(job.opts.jobId, job);
            }
          }
          return Array.from(enqueuedJobs.values());
        }),
      } as any;

      const configMock = {
        get: jest.fn((_key: string, def?: unknown) => def),
      } as unknown as ConfigService;

      const campaignsService = new CampaignsService(
        prismaMock,
        {} as any,
        {} as any,
        configMock,
      );
      await (campaignsService as any).campaignQueue?.close?.().catch(() => {});
      (campaignsService as any).campaignQueue = queueMock;

      await Promise.all([
        campaignsService.dispatch(campaignId, 'actor-1'),
        campaignsService.dispatch(campaignId, 'actor-1'),
      ]);

      expect(messageLogKeys.size).toBe(1);
      expect(messageLogKeys.has(expectedKey)).toBe(true);
      expect(enqueuedJobs.size).toBe(1);
      expect(enqueuedJobs.has(expectedKey)).toBe(true);
    });
  });

  describe('4. Webhook ingestion (WebhooksService)', () => {
    it('deduplicates concurrent inbound webhooks with the same msg.id via Redis NX PX 300000', async () => {
      const dedupKeys = new Map<string, number>();
      const redisMock = {
        setNxPx: jest.fn(async (key: string, _val: string, ttlMs: number) => {
          if (dedupKeys.has(key)) return false;
          dedupKeys.set(key, ttlMs);
          return true;
        }),
        invalidateCachePrefix: jest.fn().mockResolvedValue(undefined),
      } as unknown as RedisService;

      const chatStorageMock = {
        appendMessage: jest.fn().mockResolvedValue(undefined),
        updateMessageStatusByWamid: jest.fn().mockResolvedValue(null),
      } as any;

      const prismaMock = {
        webhookEvent: { create: jest.fn().mockResolvedValue({ id: 'evt-1' }) },
        client: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'client-1',
            fullName: 'Ravi',
            whatsappNumber: '+919876543210',
            communicationConsent: 'OPTED_IN',
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        messageLog: { findUnique: jest.fn().mockResolvedValue(null) },
      } as any;

      const consentMock = { handleInboundOptOut: jest.fn(), optIn: jest.fn() } as any;
      const llmMock = { processInboundCustomerQuery: jest.fn().mockResolvedValue(undefined) } as any;

      const webhooksService = new WebhooksService(
        prismaMock,
        consentMock,
        llmMock,
        chatStorageMock,
        undefined,
        undefined,
        undefined,
        redisMock,
      );

      const payload = {
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messages: [
                    {
                      id: 'wamid.inbound-123',
                      from: '919876543210',
                      text: { body: 'Hello portfolio' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      await Promise.all([
        webhooksService.processWebhook(payload),
        webhooksService.processWebhook(payload),
      ]);

      expect(dedupKeys.get('wt:dedup:wamid:wamid.inbound-123')).toBe(300_000);
      expect(chatStorageMock.appendMessage).toHaveBeenCalledTimes(1);
      expect(llmMock.processInboundCustomerQuery).toHaveBeenCalledTimes(1);
    });
  });

  describe('5. SSE ticket issuance and single-use redemption (ClientsController)', () => {
    it('issues an opaque 256-bit ticket and allows only ONE concurrent SSE connection to redeem it', async () => {
      const ticketStore = new Map<string, string>();
      const redisMock = {
        set: jest.fn(async (key: string, val: string) => {
          ticketStore.set(key, val);
          return 'OK';
        }),
        getDel: jest.fn(async (key: string) => {
          const val = ticketStore.get(key) ?? null;
          ticketStore.delete(key);
          return val;
        }),
      } as unknown as RedisService;

      const chatEventsMock = {
        stream: jest.fn(() => of({ data: { type: 'ping' } })),
      } as any;

      const controller = new ClientsController(
        {} as any,
        {} as any,
        chatEventsMock,
        redisMock,
      );

      const { ticket, expiresIn } = await controller.issueSseTicket({
        sub: 'admin-1',
        role: UserRole.Admin,
        jti: 'jti-1',
      });

      expect(ticket).toMatch(/^[a-f0-9]{64}$/);
      expect(expiresIn).toBe(60);

      const expectedHash = crypto.createHash('sha256').update(ticket).digest('hex');
      expect(ticketStore.has(`wt:sse:ticket:${expectedHash}`)).toBe(true);

      const mockRes = { setHeader: jest.fn() } as any;
      const mockReq = { headers: {} } as any;

      const results = await Promise.allSettled([
        controller.streamChatEvents(ticket, mockRes),
        controller.streamChatEvents(ticket, mockRes),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(UnauthorizedException);
      expect(rejected[0].reason.message).toBe('Invalid or expired SSE ticket');
    });
  });
});
