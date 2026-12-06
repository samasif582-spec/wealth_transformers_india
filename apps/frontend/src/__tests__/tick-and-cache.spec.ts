import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { renderTicks, type ClientMessageItem } from '../routes/messages/MessageBubble';
import {
  pickHigherStatus,
  getCachedValueSync,
  setCachedValue,
  clearAllPiiCaches,
} from '../routes/messages/chat-cache';

vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
}));

interface MessagesPayload {
  messages: ClientMessageItem[];
  hasMore?: boolean;
}

function applyMessageStatusEvent(
  queryClient: QueryClient,
  evt: {
    clientId: string;
    status: string;
    clientMessageId?: string;
    wamid?: string;
    errorCode?: string;
    errorMessage?: string;
    message?: Partial<ClientMessageItem>;
  },
): MessagesPayload | undefined {
  const patchMsg = evt.message;
  const next = queryClient.setQueryData<MessagesPayload>(['messages', evt.clientId], (old) => {
    if (!old) return old;
    const nextPayload: MessagesPayload = {
      ...old,
      messages: old.messages.map((m) => {
        const isMatch =
          (patchMsg?.id && m.id === patchMsg.id) ||
          (evt.clientMessageId && m.id === evt.clientMessageId) ||
          (evt.wamid && m.wamid === evt.wamid);
        if (!isMatch) return m;
        return {
          ...m,
          ...(patchMsg || {}),
          ...(evt.errorCode ? { errorCode: evt.errorCode } : {}),
          ...(evt.errorMessage ? { errorMessage: evt.errorMessage } : {}),
          status: pickHigherStatus(m.status, patchMsg?.status || evt.status),
        };
      }),
    };
    void setCachedValue(`wt:msgs:${evt.clientId}`, nextPayload);
    return nextPayload;
  });
  return next;
}

describe('renderTicks', () => {
  it('returns null when status is null or undefined', () => {
    expect(renderTicks(null)).toBeNull();
    expect(renderTicks(undefined)).toBeNull();
  });

  it('renders a slate Clock icon for QUEUED', () => {
    const { container } = render(renderTicks('QUEUED')!);
    const svg = container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveClass('lucide-clock', 'text-slate-400');
  });

  it('renders a single slate Check icon for SENT', () => {
    const { container } = render(renderTicks('SENT')!);
    const svg = container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveClass('lucide-check', 'text-slate-400');
    expect(svg).not.toHaveClass('lucide-check-check');
  });

  it('renders a slate CheckCheck icon for DELIVERED', () => {
    const { container } = render(renderTicks('DELIVERED')!);
    const svg = container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveClass('lucide-check-check', 'text-slate-400');
  });

  it('renders a blue (#53BDEB) CheckCheck icon for READ', () => {
    const { container } = render(renderTicks('READ')!);
    const svg = container.querySelector('svg');
    expect(svg).toBeInTheDocument();
    expect(svg).toHaveClass('lucide-check-check', 'text-[#53BDEB]');
  });

  it('renders a rose AlertCircle icon for FAILED and UNDELIVERABLE', () => {
    for (const status of ['FAILED', 'UNDELIVERABLE']) {
      const { container } = render(renderTicks(status)!);
      const svg = container.querySelector('svg');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveClass('text-rose-500');
    }
  });
});

describe('pickHigherStatus', () => {
  it('upgrades status monotonically along the delivery lifecycle', () => {
    expect(pickHigherStatus('QUEUED', 'SENT')).toBe('SENT');
    expect(pickHigherStatus('SENT', 'DELIVERED')).toBe('DELIVERED');
    expect(pickHigherStatus('DELIVERED', 'READ')).toBe('READ');
    expect(pickHigherStatus('READ', 'FAILED')).toBe('FAILED');
    expect(pickHigherStatus('FAILED', 'UNDELIVERABLE')).toBe('UNDELIVERABLE');
  });

  it('never downgrades a higher status to a lower status', () => {
    expect(pickHigherStatus('READ', 'DELIVERED')).toBe('READ');
    expect(pickHigherStatus('READ', 'SENT')).toBe('READ');
    expect(pickHigherStatus('DELIVERED', 'QUEUED')).toBe('DELIVERED');
    expect(pickHigherStatus('FAILED', 'READ')).toBe('FAILED');
    expect(pickHigherStatus('UNDELIVERABLE', 'FAILED')).toBe('UNDELIVERABLE');
  });

  it('handles missing current or incoming values and case-insensitive inputs', () => {
    expect(pickHigherStatus(undefined, 'SENT')).toBe('SENT');
    expect(pickHigherStatus('DELIVERED', undefined)).toBe('DELIVERED');
    expect(pickHigherStatus(undefined, undefined)).toBe('QUEUED');
    expect(pickHigherStatus('read', 'sent')).toBe('read');
  });
});

describe('SSE message:status cache merge', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    window.localStorage.clear();
    queryClient = new QueryClient();
  });

  it('merges SSE message:status updates monotonically by wamid and persists to cache', () => {
    const clientId = 'client-123';
    const initial: MessagesPayload = {
      messages: [
        {
          id: 'msg-1',
          type: 'custom',
          direction: 'outbound',
          body: 'Hello investor',
          status: 'SENT',
          wamid: 'wamid.abc',
          timestamp: '2026-12-06T10:00:00.000Z',
        },
        {
          id: 'msg-2',
          type: 'custom',
          direction: 'outbound',
          body: 'Follow up',
          status: 'READ',
          wamid: 'wamid.xyz',
          timestamp: '2026-12-06T10:01:00.000Z',
        },
      ],
    };
    queryClient.setQueryData(['messages', clientId], initial);

    // Upgrade msg-1 from SENT -> DELIVERED
    const afterDelivered = applyMessageStatusEvent(queryClient, {
      clientId,
      wamid: 'wamid.abc',
      status: 'DELIVERED',
    });
    expect(afterDelivered?.messages[0].status).toBe('DELIVERED');
    expect(afterDelivered?.messages[1].status).toBe('READ');

    // Out-of-order SENT event for msg-2 must NOT downgrade READ -> SENT
    const afterStaleSent = applyMessageStatusEvent(queryClient, {
      clientId,
      clientMessageId: 'msg-2',
      status: 'SENT',
    });
    expect(afterStaleSent?.messages[1].status).toBe('READ');

    // Persisted cache reflects updated status
    const cached = getCachedValueSync<MessagesPayload>(`wt:msgs:${clientId}`);
    expect(cached?.messages[0].status).toBe('DELIVERED');
    expect(cached?.messages[1].status).toBe('READ');
  });

  it('attaches errorCode and errorMessage when FAILED status arrives and clears PII on logout', async () => {
    const clientId = 'client-456';
    queryClient.setQueryData<MessagesPayload>(['messages', clientId], {
      messages: [
        {
          id: 'msg-err',
          type: 'custom',
          direction: 'outbound',
          body: 'SIP reminder',
          status: 'SENT',
          wamid: 'wamid.err',
          timestamp: '2026-12-06T10:05:00.000Z',
        },
      ],
    });

    const updated = applyMessageStatusEvent(queryClient, {
      clientId,
      wamid: 'wamid.err',
      status: 'FAILED',
      errorCode: '131026',
      errorMessage: 'Message undeliverable',
    });

    expect(updated?.messages[0].status).toBe('FAILED');
    expect(updated?.messages[0].errorCode).toBe('131026');
    expect(updated?.messages[0].errorMessage).toBe('Message undeliverable');

    await clearAllPiiCaches();
    expect(getCachedValueSync(`wt:msgs:${clientId}`)).toBeUndefined();
  });
});
