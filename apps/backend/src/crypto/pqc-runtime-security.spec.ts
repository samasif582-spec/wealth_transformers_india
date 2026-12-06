import * as crypto from 'crypto';
import * as speakeasy from 'speakeasy';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AccountStatus, CategoryTier, ConsentStatus, UserRole } from '@prisma/client';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { HybridJwtService } from '../auth/hybrid-jwt.service';
import { ClientsService } from '../clients/clients.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { hashPassword } from './password-hash';
import { generateHybridKemKeyPair, generateHybridSigningKeyPair } from './pqc';
import { PqcColumnService } from './pqc-column.service';

jest.mock('bullmq', () => ({
  Queue: jest.fn().mockImplementation(() => ({
    add: jest.fn(),
    getJobs: jest.fn(async () => []),
    close: jest.fn(),
  })),
}));

function makeConfig(map: Record<string, string | number>): ConfigService {
  return {
    get: <T = string>(key: string, fallback?: T): T =>
      (key in map ? map[key] : fallback) as T,
  } as ConfigService;
}

function buildPqcColumnService(kid = 'wt-kem-v1'): {
  service: PqcColumnService;
  blindKey: string;
} {
  const kem = generateHybridKemKeyPair(kid);
  const blindKey = crypto.randomBytes(32).toString('hex');
  const service = new PqcColumnService(
    makeConfig({
      PQC_COLUMN_ENCRYPTION_ENABLED: 'true',
      PQC_KEM_KEY_ID: kid,
      PQC_KEM_X25519_PUBLIC_KEY: Buffer.from(kem.publicKeys.x25519PublicKey).toString('base64'),
      PQC_KEM_MLKEM_PUBLIC_KEY: Buffer.from(kem.publicKeys.mlKemPublicKey).toString('base64'),
      PQC_KEM_X25519_PRIVATE_KEY: Buffer.from(kem.privateKeys.x25519PrivateKey).toString('base64'),
      PQC_KEM_MLKEM_SECRET_KEY: Buffer.from(kem.privateKeys.mlKemSecretKey).toString('base64'),
      PQC_BLIND_INDEX_KEY: blindKey,
    }),
  );
  return { service, blindKey };
}

function buildHybridJwtService(kid = 'wt-sig-v1'): HybridJwtService {
  const sig = generateHybridSigningKeyPair(kid);
  return new HybridJwtService(
    makeConfig({
      PQC_HYBRID_JWT_ENABLED: 'true',
      PQC_SIG_KEY_ID: kid,
      PQC_SIG_ED25519_PUBLIC_KEY: Buffer.from(sig.publicKeys.ed25519PublicKey).toString('base64'),
      PQC_SIG_MLDSA_PUBLIC_KEY: Buffer.from(sig.publicKeys.mlDsaPublicKey).toString('base64'),
      PQC_SIG_ED25519_PRIVATE_KEY: Buffer.from(sig.privateKeys.ed25519PrivateKey).toString('base64'),
      PQC_SIG_MLDSA_SECRET_KEY: Buffer.from(sig.privateKeys.mlDsaSecretKey).toString('base64'),
    }),
  );
}

function makeHttpContext(req: {
  headers?: Record<string, string>;
  query?: Record<string, string>;
  user?: any;
}): ExecutionContext {
  return {
    getHandler: () => (() => undefined),
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => (() => undefined),
    }),
  } as unknown as ExecutionContext;
}

describe('PQC Runtime Security Integration (Phases 2–4)', () => {
  describe('Rotated key-length validation (fail-closed at startup)', () => {
    it('rejects malformed rotated KEM keys in PQC_KEM_KEYS_PREV_JSON', () => {
      const kemV2 = generateHybridKemKeyPair('wt-kem-v2');
      const baseCfg = {
        PQC_COLUMN_ENCRYPTION_ENABLED: 'true',
        PQC_KEM_KEY_ID: 'wt-kem-v2',
        PQC_KEM_X25519_PUBLIC_KEY: Buffer.from(kemV2.publicKeys.x25519PublicKey).toString('base64'),
        PQC_KEM_MLKEM_PUBLIC_KEY: Buffer.from(kemV2.publicKeys.mlKemPublicKey).toString('base64'),
        PQC_KEM_X25519_PRIVATE_KEY: Buffer.from(kemV2.privateKeys.x25519PrivateKey).toString('base64'),
        PQC_KEM_MLKEM_SECRET_KEY: Buffer.from(kemV2.privateKeys.mlKemSecretKey).toString('base64'),
        PQC_BLIND_INDEX_KEY: crypto.randomBytes(32).toString('hex'),
      };

      // Invalid x25519PrivateKey length (16 bytes instead of 32)
      expect(
        () =>
          new PqcColumnService(
            makeConfig({
              ...baseCfg,
              PQC_KEM_KEYS_PREV_JSON: JSON.stringify([
                {
                  kid: 'wt-kem-v1',
                  x25519PrivateKey: crypto.randomBytes(16).toString('base64'),
                  mlKemSecretKey: crypto.randomBytes(2400).toString('base64'),
                },
              ]),
            }),
          ),
      ).toThrow(/Invalid rotated KEM key lengths/);

      // Invalid mlKemSecretKey length (100 bytes instead of 2400)
      expect(
        () =>
          new PqcColumnService(
            makeConfig({
              ...baseCfg,
              PQC_KEM_KEYS_PREV_JSON: JSON.stringify([
                {
                  kid: 'wt-kem-v1',
                  x25519PrivateKey: crypto.randomBytes(32).toString('base64'),
                  mlKemSecretKey: crypto.randomBytes(100).toString('base64'),
                },
              ]),
            }),
          ),
      ).toThrow(/Invalid rotated KEM key lengths/);
    });

    it('rejects malformed rotated signing public keys in PQC_SIG_PUBLIC_KEYS_PREV_JSON', () => {
      const sigV2 = generateHybridSigningKeyPair('wt-sig-v2');
      const baseCfg = {
        PQC_HYBRID_JWT_ENABLED: 'true',
        PQC_SIG_KEY_ID: 'wt-sig-v2',
        PQC_SIG_ED25519_PUBLIC_KEY: Buffer.from(sigV2.publicKeys.ed25519PublicKey).toString('base64'),
        PQC_SIG_MLDSA_PUBLIC_KEY: Buffer.from(sigV2.publicKeys.mlDsaPublicKey).toString('base64'),
        PQC_SIG_ED25519_PRIVATE_KEY: Buffer.from(sigV2.privateKeys.ed25519PrivateKey).toString('base64'),
        PQC_SIG_MLDSA_SECRET_KEY: Buffer.from(sigV2.privateKeys.mlDsaSecretKey).toString('base64'),
      };

      // Invalid ed25519PublicKey length (16 bytes instead of 32)
      expect(
        () =>
          new HybridJwtService(
            makeConfig({
              ...baseCfg,
              PQC_SIG_PUBLIC_KEYS_PREV_JSON: JSON.stringify([
                {
                  kid: 'wt-sig-v1',
                  ed25519PublicKey: crypto.randomBytes(16).toString('base64'),
                  mlDsaPublicKey: crypto.randomBytes(1952).toString('base64'),
                },
              ]),
            }),
          ),
      ).toThrow(/Invalid rotated signing public key lengths/);

      // Invalid mlDsaPublicKey length (512 bytes instead of 1952)
      expect(
        () =>
          new HybridJwtService(
            makeConfig({
              ...baseCfg,
              PQC_SIG_PUBLIC_KEYS_PREV_JSON: JSON.stringify([
                {
                  kid: 'wt-sig-v1',
                  ed25519PublicKey: crypto.randomBytes(32).toString('base64'),
                  mlDsaPublicKey: crypto.randomBytes(512).toString('base64'),
                },
              ]),
            }),
          ),
      ).toThrow(/Invalid rotated signing public key lengths/);
    });
  });

  describe('AuthService + JwtAuthGuard + HybridJwtService + PqcColumnService (totpSecretEnc)', () => {
    it('encrypts totpSecretEnc on setupTotp, verifies TOTP on login, issues Hybrid JWT, and authenticates via Bearer header only', async () => {
      const { service: pqcColumn } = buildPqcColumnService();
      const hybridJwt = buildHybridJwtService();
      const password = 'StrongP@ssword!2026';
      const passwordHash = await hashPassword(password);

      const userId = 'user-pqc-1';
      let storedUser: any = {
        id: userId,
        email: 'admin@wealthtrade.in',
        fullName: 'PQC Admin',
        role: UserRole.Super_Admin,
        accountStatus: AccountStatus.ACTIVE,
        passwordHash,
        totpEnabled: false,
        totpSecret: null,
        totpSecretEnc: null,
        totpSecretKid: null,
        failedLoginCount: 0,
        deletedAt: null,
      };

      const prismaMock: any = {
        user: {
          findFirst: jest.fn(async () => ({ ...storedUser })),
          findUnique: jest.fn(async () => ({ ...storedUser })),
          update: jest.fn(async ({ data }: any) => {
            storedUser = { ...storedUser, ...data };
            return { ...storedUser };
          }),
        },
        auditLog: {
          create: jest.fn(async () => ({})),
        },
      };

      const redisMock: any = {
        isLockedOut: jest.fn(async () => false),
        clearLockout: jest.fn(async () => undefined),
        incrementLockout: jest.fn(async () => 1),
        setActivity: jest.fn(async () => undefined),
        isTokenDenylisted: jest.fn(async () => false),
        isTokenRevokedByRoleChange: jest.fn(async () => false),
        isSessionExpired: jest.fn(async () => false),
      };

      const config = makeConfig({
        JWT_ACCESS_TOKEN_TTL: 900,
        JWT_REFRESH_TOKEN_TTL: 604800,
      });

      const authService = new AuthService(
        new JwtService({}),
        config,
        prismaMock,
        redisMock,
        hybridJwt,
        pqcColumn,
      );

      // 1. setupTotp encrypts totpSecretEnc and clears plaintext totpSecret
      const totpSetup = await authService.setupTotp(userId);
      expect(storedUser.totpSecret).toBeNull();
      expect(Buffer.isBuffer(storedUser.totpSecretEnc)).toBe(true);
      expect(storedUser.totpSecretKid).toBe('wt-kem-v1');
      expect(pqcColumn.decryptColumn(storedUser.totpSecretEnc, 'users', userId)).toBe(
        totpSetup.secret,
      );

      // 2. Enable TOTP and login with valid speakeasy code -> issues Ed25519+ML-DSA-65 Hybrid JWT
      storedUser.totpEnabled = true;
      const validTotpCode = speakeasy.totp({
        secret: totpSetup.secret,
        encoding: 'base32',
      });
      const loginRes = await authService.login(
        { email: storedUser.email, password, totpCode: validTotpCode },
        '10.0.0.1',
      );
      expect(hybridJwt.isHybridToken(loginRes.accessToken)).toBe(true);
      expect(hybridJwt.isHybridToken(loginRes.refreshToken)).toBe(true);

      // 3. JwtAuthGuard accepts Authorization: Bearer <hybridJwt>
      const reflector = {
        getAllAndOverride: jest.fn(() => false),
      } as unknown as Reflector;
      const guard = new JwtAuthGuard(reflector, redisMock, hybridJwt);

      const bearerReq: any = {
        headers: { authorization: `Bearer ${loginRes.accessToken}` },
      };
      const allowed = await guard.canActivate(makeHttpContext(bearerReq));
      expect(allowed).toBe(true);
      expect(bearerReq.user.sub).toBe(userId);
      expect(bearerReq.user.role).toBe(UserRole.Super_Admin);

      // 4. JwtAuthGuard MUST NOT extract ?token= from query string (Bearer header only)
      const queryOnlyReq: any = {
        headers: {},
        query: { token: loginRes.accessToken },
      };
      // super.canActivate (passport-jwt) is not configured in unit guard without PassportStrategy;
      // verify extractToken ignores query.token so hybrid path is NOT taken and passport fails closed.
      await expect(guard.canActivate(makeHttpContext(queryOnlyReq))).rejects.toThrow();

      // 5. Tampered totpSecretEnc must fail closed during login
      const tampered = Buffer.from(storedUser.totpSecretEnc);
      tampered[tampered.length - 5] ^= 0xff;
      storedUser.totpSecretEnc = tampered;
      await expect(
        authService.login(
          { email: storedUser.email, password, totpCode: validTotpCode },
          '10.0.0.1',
        ),
      ).rejects.toThrow();
    });
  });

  describe('ClientsService PQC encrypt/decrypt, E.164 blind index & eraseClient()', () => {
    it('encrypts PII columns, computes identical E.164 blind indexes, decrypts on read, and wipes *_enc/*_hash on eraseClient', async () => {
      const { service: pqcColumn } = buildPqcColumnService('wt-kem-v1');
      let storedRow: any = null;
      let lastUpdateData: any = null;

      const txMock: any = {
        client: {
          create: jest.fn(async ({ data }: any) => {
            storedRow = { ...data, tags: [] };
            return { ...storedRow };
          }),
          update: jest.fn(async ({ data }: any) => {
            lastUpdateData = data;
            storedRow = { ...storedRow, ...data };
            return { ...storedRow };
          }),
        },
        whatsappConsent: {
          create: jest.fn(async () => ({})),
        },
        clientTag: {
          deleteMany: jest.fn(async () => ({ count: 0 })),
        },
        chatMessage: {
          deleteMany: jest.fn(async () => ({ count: 0 })),
        },
        messageLog: {
          updateMany: jest.fn(async () => ({ count: 0 })),
        },
        auditLog: {
          create: jest.fn(async () => ({})),
        },
      };

      const prismaMock: any = {
        client: {
          findFirst: jest.fn(async ({ where }: any) => {
            if (!storedRow) return null;
            if (where?.id && where.id === storedRow.id) return { ...storedRow };
            return null;
          }),
          findUnique: jest.fn(async ({ where }: any) => {
            if (!storedRow) return null;
            if (where?.id && where.id === storedRow.id) return { ...storedRow };
            return null;
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(txMock)),
      };

      const redisMock: any = {
        invalidateCache: jest.fn(async () => undefined),
        set: jest.fn(async () => 'OK'),
      };
      const auditMock: any = { log: jest.fn(async () => undefined) };
      const clientsService = new ClientsService(
        prismaMock,
        redisMock,
        auditMock,
        {} as any,
        makeConfig({}),
        {} as any,
        {} as any,
        undefined,
        undefined,
        { host: '127.0.0.1', port: 6379 },
        pqcColumn,
      );

      // 1. Create client with local 10-digit number
      const created = await clientsService.create(
        {
          fullName: 'Aarav Mehta',
          whatsappNumber: '9876543210',
          email: 'Aarav.Mehta@Example.com',
          dateOfBirth: '1990-05-15',
          categoryTier: CategoryTier.HNI,
          communicationConsent: ConsentStatus.OPTED_IN,
        } as any,
        'admin-1',
      );

      expect(storedRow.piiKid).toBe('wt-kem-v1');
      expect(Buffer.isBuffer(storedRow.whatsappNumberEnc)).toBe(true);
      expect(Buffer.isBuffer(storedRow.emailEnc)).toBe(true);
      expect(Buffer.isBuffer(storedRow.dateOfBirthEnc)).toBe(true);

      // E.164 blind index: local 9876543210 == +919876543210
      expect(storedRow.whatsappNumberHash).toBe(
        pqcColumn.computePhoneBlindIndex('+919876543210'),
      );
      expect(storedRow.whatsappNumberHash).toBe(
        pqcColumn.computePhoneBlindIndex('9876543210'),
      );
      expect(storedRow.emailHash).toBe(
        pqcColumn.computeBlindIndex('aarav.mehta@example.com'),
      );

      // 2. findOne decrypts encrypted columns transparently when plaintext columns are redacted/null
      storedRow.whatsappNumber = '[REDACTED]';
      storedRow.email = '[REDACTED]';
      storedRow.dateOfBirth = null;
      const fetched = await clientsService.findOne(created.id);
      expect(fetched.whatsappNumber).toBe('+919876543210');
      expect(fetched.email).toBe('Aarav.Mehta@Example.com');
      expect(fetched.dateOfBirth?.toISOString().startsWith('1990-05-15')).toBe(true);

      // 3. eraseClient wipes all *_enc, *_hash, piiKid, and lastMessagePreview
      await clientsService.eraseClient(
        created.id,
        { reason: 'DPDP erasure request' } as any,
        'admin-1',
      );

      expect(lastUpdateData.whatsappNumberEnc).toBeNull();
      expect(lastUpdateData.whatsappNumberHash).toBeNull();
      expect(lastUpdateData.emailEnc).toBeNull();
      expect(lastUpdateData.emailHash).toBeNull();
      expect(lastUpdateData.dateOfBirthEnc).toBeNull();
      expect(lastUpdateData.piiKid).toBeNull();
      expect(lastUpdateData.lastMessagePreview).toBeNull();
    });
  });

  describe('WebhooksService blind-index lookup', () => {
    it('queries client using E.164 whatsappNumberHash blind index on inbound webhook', async () => {
      const { service: pqcColumn } = buildPqcColumnService();
      const expectedHash = pqcColumn.computePhoneBlindIndex('+919876543210');

      let capturedWhere: any = null;
      const prismaMock: any = {
        webhookEvent: {
          create: jest.fn(async () => ({ id: 'we-1' })),
        },
        client: {
          findFirst: jest.fn(async ({ where }: any) => {
            capturedWhere = where;
            return {
              id: 'client-1',
              fullName: 'Aarav Mehta',
              whatsappNumber: '+919876543210',
              communicationConsent: ConsentStatus.OPTED_IN,
            };
          }),
          update: jest.fn(async () => ({})),
        },
      };

      const webhooksService = new WebhooksService(
        prismaMock,
        {} as any,
        { generateReply: jest.fn(async () => null) } as any,
        { appendMessage: jest.fn(async () => undefined) } as any,
        undefined,
        undefined,
        undefined,
        undefined,
        pqcColumn,
      );

      await webhooksService.processWebhook({
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messages: [
                    {
                      id: 'wamid.test.1',
                      from: '919876543210',
                      type: 'text',
                      text: { body: 'Hello wealth team' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });

      expect(prismaMock.client.findFirst).toHaveBeenCalled();
      expect(JSON.stringify(capturedWhere)).toContain(expectedHash!);
    });
  });
});
