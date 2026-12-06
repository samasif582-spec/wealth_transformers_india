import { DeliveryStatus } from '@prisma/client';
import { WebhooksService } from './webhooks.service';
import { ClientsService } from '../clients/clients.service';
import { mapMetaStatusError } from './meta-error-mapper';

describe('WhatsApp Message Status (Tick) Parity', () => {
  it('maps Meta error codes to operator-readable messages', () => {
    expect(mapMetaStatusError({ code: 131026 })?.friendlyMessage).toContain('undeliverable');
    expect(mapMetaStatusError({ code: 131047 })?.requiresTemplateWindow).toBe(true);
    expect(mapMetaStatusError({ code: 131049 })?.requiresTemplateWindow).toBe(true);
    expect(mapMetaStatusError({ code: 131056 })?.friendlyMessage).toContain('Pair rate limit');
    expect(mapMetaStatusError({ code: 133016 })?.friendlyMessage).toContain('Account rate limit');
    expect(mapMetaStatusError({ code: 132012 })?.friendlyMessage).toContain('Template parameter');
  });

  it('persists message_status_events without PII, keeps monotonic status on out-of-order DELIVERED after READ, and emits slim SSE', async () => {
    const statusEventsCreated: any[] = [];
    const prisma: any = {
      messageLog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'log-1',
          clientId: 'client-1',
          metaMessageId: 'wamid.test1',
          deliveryStatus: DeliveryStatus.READ,
          errorCode: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      messageStatusEvent: {
        create: jest.fn(async ({ data }: any) => {
          statusEventsCreated.push(data);
          return data;
        }),
      },
      client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const chatStorage: any = {
      updateMessageStatusByWamid: jest.fn().mockResolvedValue('client-1'),
    };
    const chatEvents: any = { emit: jest.fn() };

    const service = new WebhooksService(
      prisma,
      {} as any,
      {} as any,
      chatStorage,
      chatEvents,
    );

    // Out-of-order DELIVERED arriving after READ
    await service.handleStatusUpdate({
      id: 'wamid.test1',
      status: 'delivered',
      timestamp: '1700000100',
      recipient_id: '919876543210',
    });

    expect(statusEventsCreated).toHaveLength(1);
    expect(statusEventsCreated[0]).toEqual({
      wamid: 'wamid.test1',
      clientId: 'client-1',
      messageLogId: 'log-1',
      status: DeliveryStatus.DELIVERED,
      occurredAt: new Date(1700000100 * 1000),
      errorCode: null,
      errorMessage: null,
    });
    expect((statusEventsCreated[0] as any).rawPayload).toBeUndefined();
    expect((statusEventsCreated[0] as any).recipientId).toBeUndefined();
    // Monotonic guard: MessageLog stays READ and does not regress
    expect(prisma.messageLog.update).not.toHaveBeenCalled();
    expect(chatEvents.emit).not.toHaveBeenCalled();
  });

  it('emits slim SSE delta and persists mapped error on FAILED webhook', async () => {
    const prisma: any = {
      messageLog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'log-2',
          clientId: 'client-2',
          metaMessageId: 'wamid.fail1',
          deliveryStatus: DeliveryStatus.SENT,
          errorCode: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      messageStatusEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
      client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const chatStorage: any = {
      updateMessageStatusByWamid: jest.fn().mockResolvedValue('client-2'),
    };
    const chatEvents: any = { emit: jest.fn() };

    const service = new WebhooksService(
      prisma,
      {} as any,
      {} as any,
      chatStorage,
      chatEvents,
    );

    await service.handleStatusUpdate({
      id: 'wamid.fail1',
      status: 'failed',
      timestamp: '1700000200',
      errors: [{ code: 131047, title: 'Re-engagement message' }],
    });

    expect(prisma.messageLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deliveryStatus: DeliveryStatus.FAILED,
          errorCode: '131047',
        }),
      }),
    );
    expect(chatEvents.emit).toHaveBeenCalledWith({
      type: 'message:status',
      clientId: 'client-2',
      wamid: 'wamid.fail1',
      status: DeliveryStatus.FAILED,
      timestamp: new Date(1700000200 * 1000).toISOString(),
      errorCode: '131047',
      errorMessage: expect.stringContaining('24h Customer Service Window closed'),
    });
    // Slim SSE: must NOT include statusEvents array
    expect(chatEvents.emit.mock.calls[0][0].statusEvents).toBeUndefined();
  });

  it('prunes message_status_events older than 365 days', async () => {
    const prisma: any = {
      messageStatusEvent: {
        deleteMany: jest.fn().mockResolvedValue({ count: 42 }),
      },
    };
    const service = new WebhooksService(prisma, {} as any, {} as any, {} as any);
    const pruned = await service.pruneOldStatusEvents(365);
    expect(pruned).toBe(42);
    expect(prisma.messageStatusEvent.deleteMany).toHaveBeenCalledWith({
      where: { occurredAt: { lt: expect.any(Date) } },
    });
  });

  it('ClientsService.getMessageStatusEvents returns ordered timeline on demand', async () => {
    const prisma: any = {
      client: { findFirst: jest.fn().mockResolvedValue({ id: 'client-1' }) },
      messageLog: {
        findFirst: jest.fn().mockResolvedValue({
          deliveryStatus: DeliveryStatus.READ,
        }),
      },
      chatMessage: { findFirst: jest.fn().mockResolvedValue(null) },
      messageStatusEvent: {
        findMany: jest.fn().mockResolvedValue([
          { status: DeliveryStatus.SENT, occurredAt: new Date('2026-12-06T10:00:00Z'), errorCode: null, errorMessage: null },
          { status: DeliveryStatus.DELIVERED, occurredAt: new Date('2026-12-06T10:00:04Z'), errorCode: null, errorMessage: null },
          { status: DeliveryStatus.READ, occurredAt: new Date('2026-12-06T10:00:15Z'), errorCode: null, errorMessage: null },
        ]),
      },
    };
    const service = new ClientsService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const result = await service.getMessageStatusEvents('client-1', 'wamid.test1');
    expect(result.currentStatus).toBe('READ');
    expect(result.events).toHaveLength(3);
    expect(result.events.map((e) => e.status)).toEqual(['SENT', 'DELIVERED', 'READ']);
  });
});
