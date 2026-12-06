import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { ConsentStatus, TemplateCategory, TemplateStatus } from '@prisma/client';
import { ChatStorageService } from '../clients/chat-storage.service';
import { InternalAutomationController } from './internal-automation.controller';
import { N8nLifecycleService } from './n8n-lifecycle.service';

describe('Workstream 3 — N+1 & Batching Regression Tests', () => {
  it('InternalAutomationController.triggerBatch batches 200 clients into constant roundtrips', async () => {
    const N = 200;
    const clients = Array.from({ length: N }, (_, i) => ({
      id: `client-${i + 1}`,
      fullName: `Client ${i + 1}`,
      whatsappNumber: `+91980000${String(i + 1).padStart(4, '0')}`,
      deletedAt: null,
      accountStatus: 'ACTIVE',
      communicationConsent: ConsentStatus.OPTED_IN,
    }));

    const prismaMock: any = {
      client: {
        findMany: jest.fn().mockResolvedValue(clients),
        findUnique: jest.fn(),
      },
      messageTemplate: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'tpl-1',
          name: 'daily_birthday_wishes_v1',
          category: TemplateCategory.UTILITY,
          status: TemplateStatus.APPROVED,
          versions: [{ id: 'ver-1', bodyText: 'Happy Birthday {{1}}!' }],
        }),
      },
      messageLog: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: N }),
        create: jest.fn(),
      },
      automationRule: { findFirst: jest.fn().mockResolvedValue(null) },
      automationExecution: { create: jest.fn() },
    };

    const redisMock: any = {
      mget: jest.fn().mockResolvedValue(new Array(N * 2).fill(null)),
      get: jest.fn(),
    };

    const queueMock: any = {
      addBulk: jest.fn().mockResolvedValue([]),
      add: jest.fn(),
    };

    const controller = new InternalAutomationController(
      prismaMock,
      {} as any,
      {} as any,
      {} as any,
      redisMock,
      { get: jest.fn().mockReturnValue('') } as any,
      undefined,
      queueMock,
    );

    const res = await controller.batchEnqueue({
      type: 'BIRTHDAY',
      clients: clients.map((c) => ({
        id: c.id,
        full_name: c.fullName,
        whatsapp_number: c.whatsappNumber,
      })),
    });

    expect(res.enqueued).toBe(N);
    expect(prismaMock.client.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.client.findUnique).not.toHaveBeenCalled();
    expect(redisMock.mget).toHaveBeenCalledTimes(1);
    expect(redisMock.get).not.toHaveBeenCalled();
    expect(prismaMock.messageLog.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.messageLog.createMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.messageLog.create).not.toHaveBeenCalled();
    expect(queueMock.addBulk).toHaveBeenCalledTimes(1);
    expect(queueMock.add).not.toHaveBeenCalled();
  });

  it('ChatStorageService.getMessages backfills 100 disk messages in 1 createMany call', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wt-ws3-chat-'));
    const origDir = process.env.CHAT_STORAGE_DIR;
    const clientId = '11111111-1111-4111-8111-111111111111';
    const N = 100;

    try {
      const diskMessages = Array.from({ length: N }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        type: 'custom',
        direction: 'outbound',
        body: `Msg ${i + 1}`,
        status: 'SENT',
        timestamp: new Date(1700000000000 + i * 1000).toISOString(),
      }));
      await fs.writeFile(path.join(tmpDir, `${clientId}.json`), JSON.stringify(diskMessages), 'utf-8');

      process.env.CHAT_STORAGE_DIR = tmpDir;

      const prismaMock: any = {
        chatMessage: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce(
              diskMessages.map((m) => ({
                ...m,
                clientId,
                createdAt: new Date(m.timestamp),
                readAt: null,
              })),
            ),
          createMany: jest.fn().mockResolvedValue({ count: N }),
          create: jest.fn(),
        },
      };

      const svc = new ChatStorageService(prismaMock);
      const msgs = await svc.getMessages(clientId);

      expect(msgs).toHaveLength(N);
      expect(prismaMock.chatMessage.createMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.chatMessage.create).not.toHaveBeenCalled();
    } finally {
      if (origDir === undefined) delete process.env.CHAT_STORAGE_DIR;
      else process.env.CHAT_STORAGE_DIR = origDir;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('N8nLifecycleService.sendTodayBirthdays batches consent, suppression, and messageLog writes', async () => {
    const N = 50;
    const targets = Array.from({ length: N }, (_, i) => ({
      id: `bday-${i + 1}`,
      fullName: `Birthday Client ${i + 1}`,
      whatsappNumber: `+91981111${String(i + 1).padStart(4, '0')}`,
      communicationConsent: ConsentStatus.OPTED_IN,
      sentToday: false,
    }));

    const prismaMock: any = {
      messageTemplate: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'tpl-bday',
          name: 'daily_birthday_wishes_v1',
          category: TemplateCategory.UTILITY,
          language: 'en',
          status: TemplateStatus.APPROVED,
          versions: [{ id: 'v1', bodyText: 'Happy Birthday {{1}}!' }],
        }),
      },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }) },
      campaign: {
        create: jest.fn().mockResolvedValue({ id: 'camp-1', name: 'Birthday Wishes' }),
        update: jest.fn().mockResolvedValue({}),
      },
      client: {
        findMany: jest.fn().mockResolvedValue(
          targets.map((t) => ({ id: t.id, communicationConsent: ConsentStatus.OPTED_IN })),
        ),
        findFirst: jest.fn(),
      },
      messageLog: {
        createMany: jest.fn().mockResolvedValue({ count: N }),
        create: jest.fn(),
      },
    };

    const redisMock: any = {
      mget: jest.fn().mockResolvedValue(new Array(N).fill(null)),
      get: jest.fn(),
    };

    const metaMock: any = {
      sendMessage: jest.fn().mockResolvedValue({ success: true, wamid: 'wamid.test' }),
    };

    const svc = new N8nLifecycleService(
      prismaMock,
      { get: jest.fn().mockReturnValue('') } as any,
      metaMock,
      undefined,
      redisMock,
      undefined,
    );

    jest.spyOn(svc, 'getTodayBirthdays').mockResolvedValue({
      todayIst: '2026-12-06',
      todayMmDd: '12-06',
      totalToday: N,
      optedInToday: N,
      sentTodayCount: 0,
      clients: targets as any,
      templates: [],
      n8n: {} as any,
    });

    const result = await svc.sendTodayBirthdays({});

    expect(result.dispatched).toBe(N);
    expect(prismaMock.client.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.client.findFirst).not.toHaveBeenCalled();
    expect(redisMock.mget).toHaveBeenCalledTimes(1);
    expect(redisMock.get).not.toHaveBeenCalled();
    expect(prismaMock.messageLog.createMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.messageLog.create).not.toHaveBeenCalled();
  });
});
