import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  Send,
  MessageSquare,
  Phone,
  Clock,
  RefreshCw,
  Sparkles,
  X,
  Download,
  ShieldCheck,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { useAuthStore } from '../../stores/auth.store';
import { toast } from '../../components/ui/useToast';
import { Modal } from '../../components/ui/Modal';
import { Badge } from '../../components/ui/Badge';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { MessageBubble, ClientMessageItem, renderTicks } from './MessageBubble';
import { ChatComposer, PendingAttachment } from './ChatComposer';
import { getCachedValue, getCachedValueSync, setCachedValue, pickHigherStatus } from './chat-cache';

interface ClientChatItem {
  id: string;
  fullName: string;
  whatsappNumber: string;
  email?: string | null;
  categoryTier: 'RETAIL' | 'HNI' | 'CORPORATE' | 'PROSPECT';
  communicationConsent: 'OPTED_IN' | 'OPTED_OUT' | 'PENDING';
  lastMessage?: string | null;
  lastMessageAt?: string | null;
  lastMessageDirection?: 'inbound' | 'outbound' | null;
  lastMessageStatus?: string | null;
  unreadCount?: number;
}

interface MessagesPayload {
  messages: ClientMessageItem[];
  hasMore: boolean;
  windowOpen: boolean;
  windowExpiresAt: string | null;
}

interface ApprovedTemplateItem {
  id: string;
  name: string;
  category: string;
  language: string;
  body: string;
}

function formatDateDivider(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - target) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatSidebarTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - target) / 86400000);
  if (diffDays === 0) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

function formatWindowCountdown(expiresAt?: string | null): string {
  if (!expiresAt) return '';
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) return 'Expired';
  const totalMins = Math.floor(diffMs / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m left`;
}

const SidebarChatRow = React.memo<{
  c: ClientChatItem;
  active: boolean;
  onSelect: (c: ClientChatItem) => void;
}>(({ c, active, onSelect }) => {
  const consentColor =
    c.communicationConsent === 'OPTED_IN'
      ? 'bg-emerald-500'
      : c.communicationConsent === 'OPTED_OUT'
      ? 'bg-rose-500'
      : 'bg-amber-400';

  return (
    <button
      type="button"
      onClick={() => onSelect(c)}
      className={`w-full text-left px-4 py-3 flex items-center gap-3 transition-all cursor-pointer ${
        active
          ? 'bg-[#0071E3]/10 dark:bg-white/[0.09] border-l-2 border-[#0071E3]'
          : 'hover:bg-black/[0.02] dark:hover:bg-white/[0.04]'
      }`}
    >
      <div className="relative w-10 h-10 rounded-full bg-[#00A884]/15 text-[#00A884] font-bold text-sm flex items-center justify-center shrink-0">
        {c.fullName.slice(0, 2).toUpperCase()}
        <span
          className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-[#111B21] ${consentColor}`}
          title={`Consent: ${c.communicationConsent}`}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
            {c.fullName}
          </p>
          <span className="text-[10.5px] text-slate-400 font-mono shrink-0">
            {c.lastMessageAt ? formatSidebarTime(c.lastMessageAt) : c.categoryTier}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1 mt-0.5">
          <div className="flex items-center gap-1 min-w-0">
            {c.lastMessageDirection === 'outbound' && renderTicks(c.lastMessageStatus)}
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {c.lastMessage || c.whatsappNumber}
            </p>
          </div>
          {(c.unreadCount || 0) > 0 && !active && (
            <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#00A884] text-white text-[10px] font-bold flex items-center justify-center shrink-0">
              {c.unreadCount}
            </span>
          )}
        </div>
      </div>
    </button>
  );
});
SidebarChatRow.displayName = 'SidebarChatRow';

export const CustomMessagesPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | 'OPTED_IN' | 'HNI' | 'RETAIL' | 'CORPORATE' | 'PROSPECT'>('ALL');
  const [extraClients, setExtraClients] = useState<ClientChatItem[]>([]);
  const [clientPage, setClientPage] = useState(1);
  const [loadingMoreClients, setLoadingMoreClients] = useState(false);

  const [selectedClient, setSelectedClient] = useState<ClientChatItem | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const [showWindowModal, setShowWindowModal] = useState(false);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [sendingTemplate, setSendingTemplate] = useState(false);

  const threadContainerRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const selectedClientRef = useRef<ClientChatItem | null>(null);
  selectedClientRef.current = selectedClient;
  const accessToken = useAuthStore((s) => s.accessToken);
  const prependAnchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const sseConnectedRef = useRef(false);

  // 300ms debounced search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Sidebar Chat List Query (memoized key prevents SSE reconnects on every render)
  const chatListKey = useMemo(
    () => ['chat-list', tierFilter, debouncedSearch] as const,
    [tierFilter, debouncedSearch],
  );
  const { data: chatListData, isFetching: loadingClients, refetch: refetchChats } = useQuery({
    queryKey: chatListKey,
    staleTime: 20_000,
    queryFn: async () => {
      const params: Record<string, any> = { page: 1, limit: 40, filter: tierFilter };
      if (debouncedSearch) params.q = debouncedSearch;
      const res = await apiClient.get<{
        data: ClientChatItem[];
        total: number;
        hasMore: boolean;
      }>('/clients/chats', { params });
      if (!debouncedSearch && tierFilter === 'ALL') {
        void setCachedValue('wt:chat-list:ALL', res.data);
      }
      return res.data;
    },
  });

  // Cold-start localStorage + IndexedDB hydration for sidebar
  useEffect(() => {
    if (debouncedSearch || tierFilter !== 'ALL') return;
    if (!queryClient.getQueryData(chatListKey)) {
      const syncCached = getCachedValueSync<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
        'wt:chat-list:ALL',
      );
      if (syncCached) {
        queryClient.setQueryData(chatListKey, syncCached);
        return;
      }
      void getCachedValue<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
        'wt:chat-list:ALL',
      ).then((cached) => {
        if (cached && !queryClient.getQueryData(chatListKey)) {
          queryClient.setQueryData(chatListKey, cached);
        }
      });
    }
  }, []);

  const clients = [...(chatListData?.data || []), ...extraClients];
  const totalClients = chatListData?.total ?? clients.length;
  const hasMoreClients =
    extraClients.length > 0 ? clients.length < totalClients : Boolean(chatListData?.hasMore);

  useEffect(() => {
    if (!selectedClient && clients.length > 0) {
      setSelectedClient(clients[0]);
    }
  }, [clients.length, selectedClient]);

  // Active Client Messages Query (0ms localStorage/IndexedDB render + background DB sync on every visit)
  const activeClientId = selectedClient?.id;
  const {
    data: msgData,
    isFetching: loadingMessages,
    refetch: refetchMessages,
  } = useQuery<MessagesPayload>({
    queryKey: ['messages', activeClientId],
    enabled: Boolean(activeClientId),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      const res = await apiClient.get<MessagesPayload>(
        `/clients/${activeClientId}/messages`,
        { params: { limit: 50 } },
      );
      const serverMessages = res.data?.messages || [];
      const current = queryClient.getQueryData<MessagesPayload>(['messages', activeClientId]);
      const serverIds = new Set(serverMessages.map((m) => m.id));
      const serverWamids = new Set(serverMessages.map((m) => m.wamid).filter(Boolean));
      // Preserve higher status if SSE beat the DB query, and keep any in-flight optimistic messages
      const reconciledServer = serverMessages.map((sm) => {
        const localMatch = current?.messages.find(
          (lm) => lm.id === sm.id || (sm.wamid && lm.wamid === sm.wamid),
        );
        return localMatch
          ? { ...sm, status: pickHigherStatus(localMatch.status, sm.status) }
          : sm;
      });
      const inFlightOptimistic = (current?.messages || []).filter(
        (lm) =>
          lm.id.startsWith('optimistic-') &&
          !serverIds.has(lm.id) &&
          (!lm.wamid || !serverWamids.has(lm.wamid)),
      );
      const payload: MessagesPayload = {
        messages: [...reconciledServer, ...inFlightOptimistic],
        hasMore: Boolean(res.data?.hasMore),
        windowOpen: Boolean(res.data?.windowOpen),
        windowExpiresAt: res.data?.windowExpiresAt || null,
      };
      setLastSyncedAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      );
      if (activeClientId) {
        void setCachedValue(`wt:msgs:${activeClientId}`, payload);
      }
      return payload;
    },
  });

  // Hydrate messages synchronously from localStorage (then IndexedDB) on chat switch
  useEffect(() => {
    if (!activeClientId) return;
    if (!queryClient.getQueryData(['messages', activeClientId])) {
      const syncCached = getCachedValueSync<MessagesPayload>(`wt:msgs:${activeClientId}`);
      if (syncCached) {
        queryClient.setQueryData(['messages', activeClientId], syncCached);
        return;
      }
      void getCachedValue<MessagesPayload>(`wt:msgs:${activeClientId}`).then((cached) => {
        if (cached && !queryClient.getQueryData(['messages', activeClientId])) {
          queryClient.setQueryData(['messages', activeClientId], cached);
        }
      });
    }
  }, [activeClientId, queryClient]);

  const messages = msgData?.messages || [];
  const hasMoreMessages = Boolean(msgData?.hasMore);
  const windowOpen = Boolean(msgData?.windowOpen);
  const windowExpiresAt = msgData?.windowExpiresAt || null;

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    chatEndRef.current?.scrollIntoView({ behavior });
  }, []);

  const isNearBottom = useCallback(() => {
    const el = threadContainerRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }, []);

  // Scroll anchoring on prepend + initial jump to bottom on chat switch
  useLayoutEffect(() => {
    const el = threadContainerRef.current;
    if (!el) return;
    if (prependAnchorRef.current) {
      const { prevHeight, prevTop } = prependAnchorRef.current;
      el.scrollTop = el.scrollHeight - prevHeight + prevTop;
      prependAnchorRef.current = null;
    }
  }, [messages.length]);

  useEffect(() => {
    if (activeClientId) {
      requestAnimationFrame(() => scrollToBottom('auto'));
    }
  }, [activeClientId, scrollToBottom]);

  // Sync selectedClient consent if chatListData updates via catch-up poll
  useEffect(() => {
    if (!selectedClient || !chatListData?.data) return;
    const fresh = chatListData.data.find((c) => c.id === selectedClient.id);
    if (fresh && fresh.communicationConsent !== selectedClient.communicationConsent) {
      setSelectedClient((prev) =>
        prev && prev.id === fresh.id
          ? { ...prev, communicationConsent: fresh.communicationConsent }
          : prev,
      );
    }
  }, [chatListData, selectedClient]);

  // Real-time SSE patching React Query cache directly (reactive to accessToken refresh + watchdog)
  useEffect(() => {
    const base = apiClient.defaults.baseURL || '';
    if (!accessToken || !base) return;

    let closed = false;
    let connecting = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEventAt = Date.now();
    let hasConnectedOnce = false;
    const pendingSidebarUpdates = new Map<
      string,
      { m: ClientMessageItem; incrementUnread: boolean }
    >();
    let sidebarFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let sidebarRefetchTimer: ReturnType<typeof setTimeout> | null = null;

    const flushSidebarUpdates = () => {
      sidebarFlushTimer = null;
      if (pendingSidebarUpdates.size === 0) return;
      const batch = new Map(pendingSidebarUpdates);
      pendingSidebarUpdates.clear();

      let needsServerRefetch = false;
      queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
        chatListKey,
        (old) => {
          if (!old) return old;
          const remaining = [...old.data];
          const promoted: ClientChatItem[] = [];
          for (const [cid, { m, incrementUnread }] of batch.entries()) {
            const idx = remaining.findIndex((c) => c.id === cid);
            if (idx === -1) {
              needsServerRefetch = true;
              continue;
            }
            const [target] = remaining.splice(idx, 1);
            promoted.push({
              ...target,
              lastMessage: m.body || (m.filename ? `📎 ${m.filename}` : '📎 Media'),
              lastMessageAt: m.timestamp,
              lastMessageDirection: m.direction,
              lastMessageStatus: m.status,
              unreadCount: incrementUnread ? (target.unreadCount || 0) + 1 : target.unreadCount || 0,
            });
          }
          promoted.sort(
            (a, b) =>
              new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime(),
          );
          return { ...old, data: [...promoted, ...remaining] };
        },
      );

      if (needsServerRefetch && !sidebarRefetchTimer) {
        sidebarRefetchTimer = setTimeout(() => {
          sidebarRefetchTimer = null;
          void refetchChats();
        }, 1200);
      }
    };

    const connect = async () => {
      if (closed || connecting) return;
      connecting = true;
      try {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (es) {
          es.close();
          es = null;
        }

        const ticketRes = await apiClient.post<{ ticket: string; expiresIn: number }>(
          '/clients/events/ticket',
        );
        if (closed) return;

        const ticket = ticketRes.data?.ticket;
        if (!ticket) {
          throw new Error('Missing SSE ticket');
        }

        const instance = new EventSource(
          `${base}/clients/events?ticket=${encodeURIComponent(ticket)}`,
        );
        if (closed) {
          instance.close();
          return;
        }
        es = instance;

        instance.onopen = () => {
          if (closed) return;
          sseConnectedRef.current = true;
          lastEventAt = Date.now();
          if (hasConnectedOnce) {
            void refetchChats();
            if (selectedClientRef.current?.id) {
              void refetchMessages();
            }
          }
          hasConnectedOnce = true;
        };

        instance.onerror = () => {
          sseConnectedRef.current = false;
          instance.close();
          if (es === instance) es = null;
          if (!closed && !reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              void connect();
            }, 3000);
          }
        };

        instance.onmessage = (ev) => {
        lastEventAt = Date.now();
        try {
          const evt = JSON.parse(ev.data);
          if (evt.type === 'ping') return;

        if (evt.type === 'message:new' && evt.message && evt.clientId) {
          const m = evt.message as ClientMessageItem;
          const activeId = selectedClientRef.current?.id;

          queryClient.setQueryData<MessagesPayload>(['messages', evt.clientId], (old) => {
            if (!old) return old;
            const existingIdx = old.messages.findIndex(
              (x) =>
                x.id === m.id ||
                (evt.clientMessageId && x.id === evt.clientMessageId) ||
                (m.wamid && x.wamid === m.wamid),
            );
            let nextMessages: ClientMessageItem[];
            if (existingIdx !== -1) {
              nextMessages = old.messages.map((x, idx) =>
                idx === existingIdx
                  ? { ...x, ...m, status: pickHigherStatus(x.status, m.status) }
                  : x,
              );
            } else {
              nextMessages = [...old.messages, m];
            }
            const nextPayload: MessagesPayload = {
              ...old,
              messages: nextMessages,
              windowOpen: m.direction === 'inbound' ? true : old.windowOpen,
              windowExpiresAt:
                m.direction === 'inbound'
                  ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
                  : old.windowExpiresAt,
            };
            void setCachedValue(`wt:msgs:${evt.clientId}`, nextPayload);
            return nextPayload;
          });

          if (evt.clientId === activeId && isNearBottom()) {
            requestAnimationFrame(() => scrollToBottom('smooth'));
          }

          if (m.type === 'campaign') {
            pendingSidebarUpdates.set(evt.clientId, {
              m,
              incrementUnread: m.direction === 'inbound' && evt.clientId !== activeId,
            });
            if (!sidebarFlushTimer) {
              sidebarFlushTimer = setTimeout(flushSidebarUpdates, 250);
            }
          } else {
            queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
              chatListKey,
              (old) => {
                if (!old) return old;
                const idx = old.data.findIndex((c) => c.id === evt.clientId);
                if (idx === -1) {
                  if (!sidebarRefetchTimer) {
                    sidebarRefetchTimer = setTimeout(() => {
                      sidebarRefetchTimer = null;
                      void refetchChats();
                    }, 500);
                  }
                  return old;
                }
                const target = old.data[idx];
                const updated: ClientChatItem = {
                  ...target,
                  lastMessage: m.body || (m.filename ? `📎 ${m.filename}` : '📎 Media'),
                  lastMessageAt: m.timestamp,
                  lastMessageDirection: m.direction,
                  lastMessageStatus: m.status,
                  unreadCount:
                    m.direction === 'inbound' && evt.clientId !== activeId
                      ? (target.unreadCount || 0) + 1
                      : target.unreadCount || 0,
                };
                return {
                  ...old,
                  data: [updated, ...old.data.filter((_, i) => i !== idx)],
                };
              },
            );
          }
        } else if (evt.type === 'message:status' && evt.clientId && evt.status) {
          const patchMsg = evt.message as Partial<ClientMessageItem> | undefined;
          queryClient.setQueryData<MessagesPayload>(['messages', evt.clientId], (old) => {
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

          queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
            chatListKey,
            (old) => {
              if (!old) return old;
              return {
                ...old,
                data: old.data.map((c) =>
                  c.id === evt.clientId
                    ? { ...c, lastMessageStatus: pickHigherStatus(c.lastMessageStatus || undefined, evt.status) }
                    : c,
                ),
              };
            },
          );
        } else if (evt.type === 'consent:updated' && evt.clientId && evt.communicationConsent) {
          const nextConsent = evt.communicationConsent as ClientChatItem['communicationConsent'];
          queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
            chatListKey,
            (old) => {
              if (!old) return old;
              return {
                ...old,
                data: old.data.map((c) =>
                  c.id === evt.clientId ? { ...c, communicationConsent: nextConsent } : c,
                ),
              };
            },
          );
          if (selectedClientRef.current?.id === evt.clientId) {
            setSelectedClient((prev) =>
              prev && prev.id === evt.clientId
                ? { ...prev, communicationConsent: nextConsent }
                : prev,
            );
          }
        }
      } catch {
        // ignore malformed SSE frame
      }
      };
      } catch {
        sseConnectedRef.current = false;
        if (!closed && !reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void connect();
          }, 3000);
        }
      } finally {
        connecting = false;
      }
    };

    void connect();

    // 35s SSE watchdog (only when tab is visible)
    const watchdog = setInterval(() => {
      if (!closed && !document.hidden && Date.now() - lastEventAt > 35_000) {
        sseConnectedRef.current = false;
        void connect();
      }
    }, 10_000);

    // Catch-up sync when tab returns to focus
    const handleVisibility = () => {
      if (!document.hidden && !closed) {
        void refetchChats();
        if (selectedClientRef.current?.id) {
          void refetchMessages();
        }
        if (!sseConnectedRef.current) {
          void connect();
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      closed = true;
      sseConnectedRef.current = false;
      clearInterval(watchdog);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (sidebarFlushTimer) clearTimeout(sidebarFlushTimer);
      if (sidebarRefetchTimer) clearTimeout(sidebarRefetchTimer);
      es?.close();
    };
  }, [accessToken, queryClient, chatListKey, isNearBottom, scrollToBottom, refetchChats, refetchMessages]);

  // Fast 5s fallback poll when SSE is disconnected (tab visible only)
  useEffect(() => {
    if (!activeClientId) return;
    const interval = setInterval(() => {
      if (!document.hidden && !sseConnectedRef.current) {
        void refetchMessages();
        void refetchChats();
      }
    }, 5_000);
    return () => clearInterval(interval);
  }, [activeClientId, refetchMessages, refetchChats]);

  const loadOlderMessages = async () => {
    if (!activeClientId || messages.length === 0 || loadingOlder) return;
    const el = threadContainerRef.current;
    if (el) {
      prependAnchorRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
    }
    try {
      setLoadingOlder(true);
      const oldestTs = messages[0].timestamp;
      const res = await apiClient.get<{ messages: ClientMessageItem[]; hasMore?: boolean }>(
        `/clients/${activeClientId}/messages`,
        { params: { limit: 50, before: oldestTs } },
      );
      const older = res.data?.messages || [];
      queryClient.setQueryData<MessagesPayload>(['messages', activeClientId], (old) =>
        old
          ? {
              ...old,
              messages: [...older, ...old.messages],
              hasMore: Boolean(res.data?.hasMore),
            }
          : old,
      );
    } catch (err: any) {
      prependAnchorRef.current = null;
      toast.error('Failed to load older messages', err.message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const loadMoreClients = async () => {
    if (loadingMoreClients) return;
    try {
      setLoadingMoreClients(true);
      const nextPage = clientPage + 1;
      const params: Record<string, any> = { page: nextPage, limit: 40, filter: tierFilter };
      if (debouncedSearch) params.q = debouncedSearch;
      const res = await apiClient.get<{ data: ClientChatItem[] }>('/clients/chats', { params });
      setExtraClients((prev) => [...prev, ...(res.data?.data || [])]);
      setClientPage(nextPage);
    } catch (err: any) {
      toast.error('Failed to load more clients', err.message);
    } finally {
      setLoadingMoreClients(false);
    }
  };

  // Approved Templates Query (cached)
  const { data: approvedTemplates = [], isFetching: loadingTemplates } = useQuery<
    ApprovedTemplateItem[]
  >({
    queryKey: ['approved-templates'],
    enabled: showTemplatePicker,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await apiClient.get('/templates', { params: { status: 'APPROVED', limit: 100 } });
      const raw = Array.isArray(res.data) ? res.data : res.data?.data || [];
      return raw.map((t: any) => {
        const v = t.versions?.[0];
        return {
          id: t.id,
          name: t.name,
          category: t.category,
          language: t.language || 'en',
          body: v?.bodyText || t.body || '',
        };
      });
    },
  });

  useEffect(() => {
    if (approvedTemplates.length > 0 && !selectedTemplateId) {
      setSelectedTemplateId(approvedTemplates[0].id);
    }
  }, [approvedTemplates, selectedTemplateId]);

  // 0ms Optimistic Send (Text & Background Media Upload)
  const handleSend = useCallback(
    async (text: string, attachment: PendingAttachment | null) => {
      const targetClient = selectedClientRef.current;
      if (!targetClient) return;

      const tempId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const nowIso = new Date().toISOString();

      const optimisticMsg: ClientMessageItem = {
        id: tempId,
        type: 'custom',
        direction: 'outbound',
        body: text || (attachment ? `📎 ${attachment.filename}` : '📎 Media'),
        mediaUrl: attachment?.localUrl,
        mediaType: attachment?.mediaType,
        filename: attachment?.filename,
        status: 'QUEUED',
        timestamp: nowIso,
      };

      queryClient.setQueryData<MessagesPayload>(['messages', targetClient.id], (old) => ({
        messages: [...(old?.messages || []), optimisticMsg],
        hasMore: old?.hasMore ?? false,
        windowOpen: old?.windowOpen ?? false,
        windowExpiresAt: old?.windowExpiresAt ?? null,
      }));
      requestAnimationFrame(() => scrollToBottom('smooth'));

      queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
        chatListKey,
        (old) => {
          if (!old) return old;
          const idx = old.data.findIndex((c) => c.id === targetClient.id);
          if (idx === -1) return old;
          const updated: ClientChatItem = {
            ...old.data[idx],
            lastMessage: optimisticMsg.body,
            lastMessageAt: nowIso,
            lastMessageDirection: 'outbound',
            lastMessageStatus: 'QUEUED',
          };
          return { ...old, data: [updated, ...old.data.filter((_, i) => i !== idx)] };
        },
      );

      try {
        let uploadedMedia: { url: string; mediaType: 'image' | 'document'; filename: string } | null =
          null;
        if (attachment) {
          const fd = new FormData();
          fd.append('file', attachment.file);
          const upRes = await apiClient.post<{
            url: string;
            mediaType: 'image' | 'document';
            filename: string;
          }>('/clients/chat-media', fd, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });
          uploadedMedia = upRes.data;
        }

        const payload: Record<string, any> = {
          clientMessageId: tempId,
        };
        if (text) payload.message = text;
        if (uploadedMedia) {
          payload.mediaUrl = uploadedMedia.url;
          payload.mediaType = uploadedMedia.mediaType;
          if (uploadedMedia.mediaType === 'document') {
            payload.filename = uploadedMedia.filename;
          }
        }

        const res = await apiClient.post<{
          success: boolean;
          item: ClientMessageItem;
        }>(`/clients/${targetClient.id}/message`, payload);

        if (res.data?.item) {
          const serverItem = res.data.item;
          queryClient.setQueryData<MessagesPayload>(['messages', targetClient.id], (old) => {
            if (!old) return old;
            const existingServer = old.messages.find((m) => m.id === serverItem.id);
            const existingTemp = old.messages.find((m) => m.id === tempId);
            const bestStatus = pickHigherStatus(
              existingServer?.status || existingTemp?.status,
              serverItem.status,
            );
            const mergedItem: ClientMessageItem = {
              ...(existingServer || serverItem),
              ...serverItem,
              status: bestStatus,
            };
            const nextMessages = existingServer
              ? old.messages
                  .filter((m) => m.id !== tempId)
                  .map((m) => (m.id === serverItem.id ? mergedItem : m))
              : old.messages.map((m) => (m.id === tempId ? mergedItem : m));
            const nextPayload: MessagesPayload = { ...old, messages: nextMessages };
            void setCachedValue(`wt:msgs:${targetClient.id}`, nextPayload);
            return nextPayload;
          });
        }
      } catch (err: any) {
        const errMsg = err.response?.data?.message || err.message;
        queryClient.setQueryData<MessagesPayload>(['messages', targetClient.id], (old) =>
          old
            ? {
                ...old,
                messages: old.messages.map((m) =>
                  m.id === tempId ? { ...m, status: 'FAILED', errorMessage: errMsg } : m,
                ),
              }
            : old,
        );
        toast.error('Send Failed', errMsg);
      } finally {
        if (attachment?.localUrl) {
          setTimeout(() => URL.revokeObjectURL(attachment.localUrl), 10_000);
        }
      }
    },
    [queryClient, chatListKey, scrollToBottom],
  );

  const handleSendApprovedTemplate = async () => {
    if (!selectedClient || !selectedTemplateId) return;
    try {
      setSendingTemplate(true);
      const res = await apiClient.post<{
        success: boolean;
        errorMessage?: string;
        item: ClientMessageItem;
      }>(`/clients/${selectedClient.id}/template`, { templateId: selectedTemplateId });

      if (res.data?.item) {
        queryClient.setQueryData<MessagesPayload>(['messages', selectedClient.id], (old) =>
          old ? { ...old, messages: [...old.messages, res.data.item] } : old,
        );
        requestAnimationFrame(() => scrollToBottom('smooth'));
      }
      if (res.data?.success) {
        toast.success('Template Dispatched', `Approved template sent to ${selectedClient.fullName}`);
        setShowTemplatePicker(false);
        void refetchChats();
      } else {
        toast.error('Template Delivery Notice', res.data?.errorMessage || 'Unable to deliver');
      }
    } catch (err: any) {
      toast.error('Template Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSendingTemplate(false);
    }
  };

  const handleRetry = useCallback(
    async (m: ClientMessageItem) => {
      const target = selectedClientRef.current;
      if (!target || retryingId === m.id) return;
      try {
        setRetryingId(m.id);
        const payload: Record<string, any> = { message: m.body };
        if (m.mediaUrl && m.mediaType && !m.mediaUrl.startsWith('blob:')) {
          payload.mediaUrl = m.mediaUrl;
          payload.mediaType = m.mediaType;
          if (m.filename) payload.filename = m.filename;
        }
        const res = await apiClient.post<{ item: ClientMessageItem }>(
          `/clients/${target.id}/message`,
          payload,
        );
        if (res.data?.item) {
          queryClient.setQueryData<MessagesPayload>(['messages', target.id], (old) =>
            old ? { ...old, messages: [...old.messages, res.data.item] } : old,
          );
          requestAnimationFrame(() => scrollToBottom('smooth'));
        }
      } catch (err: any) {
        toast.error('Retry Failed', err.response?.data?.message || err.message);
      } finally {
        setRetryingId(null);
      }
    },
    [retryingId, queryClient, scrollToBottom],
  );

  const handleSelectClient = useCallback(
    (c: ClientChatItem) => {
      setSelectedClient({ ...c, unreadCount: 0 });
      queryClient.setQueryData<{ data: ClientChatItem[]; total: number; hasMore: boolean }>(
        chatListKey,
        (old) =>
          old
            ? {
                ...old,
                data: old.data.map((item) =>
                  item.id === c.id ? { ...item, unreadCount: 0 } : item,
                ),
              }
            : old,
      );
    },
    [queryClient, chatListKey],
  );

  const handleManualRefresh = async () => {
    await Promise.all([refetchMessages(), refetchChats()]);
    if (selectedClient) {
      toast.success('Chat Synced', `Latest Meta ticks & replies loaded for ${selectedClient.fullName}`);
    }
  };

  const selectedTemplateObj = approvedTemplates.find((t) => t.id === selectedTemplateId);

  return (
    <ErrorBoundary>
      <div className="h-[calc(100vh-7.5rem)] flex rounded-[24px] overflow-hidden border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#111B21] shadow-apple-card dark:shadow-apple-card-dark">
        {/* LEFT PANE: WhatsApp Business Sidebar */}
        <div className="w-80 sm:w-96 flex flex-col border-r border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#111B21]">
          <div className="p-4 border-b border-black/[0.06] dark:border-white/[0.08] space-y-3 apple-glass-subtle">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold tracking-[-0.015em] text-slate-900 dark:text-white flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-[#00A884]" />
                WhatsApp Chats
              </h2>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                  {totalClients.toLocaleString()} clients
                </span>
                <button
                  type="button"
                  onClick={() => void refetchChats()}
                  disabled={loadingClients}
                  className="p-1.5 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300 transition-all active:scale-95 cursor-pointer"
                  title="Reload chat list"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingClients ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setExtraClients([]);
                  setClientPage(1);
                }}
                placeholder="Search name or +91 number..."
                className="w-full pl-9 pr-8 py-2 text-xs rounded-full bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setExtraClients([]);
                    setClientPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  title="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(['ALL', 'OPTED_IN', 'HNI', 'RETAIL', 'CORPORATE', 'PROSPECT'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTierFilter(t);
                    setExtraClients([]);
                    setClientPage(1);
                  }}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all active:scale-[0.97] cursor-pointer ${
                    tierFilter === t
                      ? 'bg-[#0071E3] text-white shadow-xs'
                      : 'bg-black/[0.04] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
                  }`}
                >
                  {t === 'ALL' ? 'All' : t === 'OPTED_IN' ? 'Opted-In' : t}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-black/[0.04] dark:divide-white/[0.05]">
            {loadingClients && clients.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">Loading chats...</div>
            ) : clients.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No matching clients found.</div>
            ) : (
              <>
                {clients.map((c) => (
                  <SidebarChatRow
                    key={c.id}
                    c={c}
                    active={selectedClient?.id === c.id}
                    onSelect={handleSelectClient}
                  />
                ))}
                {hasMoreClients && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      disabled={loadingMoreClients}
                      onClick={loadMoreClients}
                      className="apple-btn-secondary w-full cursor-pointer disabled:opacity-50"
                    >
                      {loadingMoreClients
                        ? 'Loading...'
                        : `Load More Clients (${clients.length}/${totalClients})`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* RIGHT PANE: WhatsApp Business Chat Window */}
        <div className="flex-1 flex flex-col bg-[#EFEAE2] dark:bg-[#0B141A] relative">
          {!selectedClient ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 p-8 text-center">
              <MessageSquare className="w-12 h-12 mb-3 opacity-30" />
              <p className="text-sm font-medium">Select a client to start chatting on WhatsApp</p>
            </div>
          ) : (
            <>
              {/* Header */}
              <div className="px-5 py-3 apple-glass border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[#00A884] to-[#008f6f] text-white font-bold text-sm flex items-center justify-center shrink-0 shadow-xs">
                    {selectedClient.fullName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold tracking-[-0.015em] text-slate-900 dark:text-white truncate">
                        {selectedClient.fullName}
                      </h3>
                      <Badge
                        variant={
                          selectedClient.communicationConsent === 'OPTED_IN'
                            ? 'success'
                            : selectedClient.communicationConsent === 'OPTED_OUT'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {selectedClient.communicationConsent}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <span className="font-mono flex items-center gap-1">
                        <Phone className="w-3 h-3" /> {selectedClient.whatsappNumber}
                      </span>
                      {lastSyncedAt && (
                        <span className="text-[11px] text-slate-400 font-mono hidden md:inline">
                          • Synced {lastSyncedAt}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowWindowModal(true)}
                    className={`text-[11px] font-semibold px-3 py-1.5 rounded-full border transition-all active:scale-[0.97] cursor-pointer flex items-center gap-1.5 ${
                      windowOpen
                        ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                        : 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 border-amber-500/30'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5" />
                    {windowOpen
                      ? `24h Open • ${formatWindowCountdown(windowExpiresAt)}`
                      : '24h Window Closed (Template Recommended)'}
                  </button>

                  <button
                    type="button"
                    disabled={selectedClient.communicationConsent === 'OPTED_OUT'}
                    onClick={() => setShowTemplatePicker(true)}
                    className={`${
                      windowOpen
                        ? 'apple-btn-secondary flex items-center gap-1.5'
                        : 'apple-btn-primary flex items-center gap-1.5'
                    } disabled:opacity-40 disabled:cursor-not-allowed`}
                    title={
                      selectedClient.communicationConsent === 'OPTED_OUT'
                        ? 'Client opted out (STOP) — template dispatch blocked'
                        : 'Send Approved Template'
                    }
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Send Template</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleManualRefresh}
                    disabled={loadingMessages}
                    className="apple-btn-secondary !px-2.5 !py-2 flex items-center justify-center cursor-pointer"
                    title="Refresh messages, delivery ticks & 24h window"
                  >
                    <RefreshCw className={`w-4 h-4 ${loadingMessages ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Message Thread */}
              <div
                ref={threadContainerRef}
                onScroll={() => setShowJumpToBottom(!isNearBottom())}
                className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5 [overflow-anchor:auto]"
              >
                {hasMoreMessages && (
                  <div className="text-center pb-2">
                    <button
                      type="button"
                      disabled={loadingOlder}
                      onClick={loadOlderMessages}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full apple-glass text-xs font-semibold text-slate-600 dark:text-slate-300 hover:brightness-105 cursor-pointer disabled:opacity-50"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      {loadingOlder ? 'Loading older messages...' : 'Load Older Messages'}
                    </button>
                  </div>
                )}

                {messages.length === 0 ? (
                  <div className="text-center py-12">
                    <span className="inline-block px-4 py-2 rounded-full apple-glass text-xs text-slate-500 dark:text-slate-300">
                      No messages yet. Send a message or approved template below to start the conversation.
                    </span>
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const currentDay = formatDateDivider(m.timestamp);
                    const prevDay = idx > 0 ? formatDateDivider(messages[idx - 1].timestamp) : null;
                    return (
                      <React.Fragment key={m.id}>
                        {currentDay !== prevDay && (
                          <div className="flex justify-center my-3">
                            <span className="px-3 py-1 rounded-full apple-glass text-[11px] font-semibold text-slate-600 dark:text-slate-300 shadow-xs">
                              {currentDay}
                            </span>
                          </div>
                        )}
                        <MessageBubble
                          m={m}
                          clientId={selectedClient?.id}
                          isRetrying={retryingId === m.id}
                          onLightbox={setLightboxUrl}
                          onRetry={handleRetry}
                        />
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={chatEndRef} />
              </div>

              {showJumpToBottom && (
                <button
                  type="button"
                  onClick={() => scrollToBottom('smooth')}
                  className="absolute bottom-20 right-6 p-2.5 rounded-full apple-glass shadow-lg text-slate-700 dark:text-white hover:scale-105 transition-transform cursor-pointer"
                  title="Jump to latest messages"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              )}

              <ChatComposer
                clientName={selectedClient.fullName}
                communicationConsent={selectedClient.communicationConsent}
                windowOpen={windowOpen}
                onOpenTemplatePicker={() => setShowTemplatePicker(true)}
                onSend={handleSend}
              />
            </>
          )}
        </div>

        {/* Meta 24h Window Modal */}
        <Modal
          isOpen={showWindowModal}
          onClose={() => setShowWindowModal(false)}
          title="Meta 24-Hour Customer Service Window"
          description="WhatsApp Business Cloud API messaging policy for this client."
          size="md"
        >
          <div className="space-y-4 text-sm text-slate-600 dark:text-slate-300">
            <div
              className={`p-3.5 rounded-2xl border flex items-start gap-3 ${
                windowOpen
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-300'
              }`}
            >
              <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {windowOpen ? '24h Free Chat Window is OPEN' : '24h Free Chat Window is CLOSED'}
                </p>
                <p className="text-xs mt-1 opacity-90">
                  {windowOpen && windowExpiresAt
                    ? `Free-form text and media messages are open until ${new Date(windowExpiresAt).toLocaleString()}.`
                    : 'No inbound reply in the last 24 hours. Meta Cloud API requires a pre-approved Template message to re-engage.'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowWindowModal(false)}
                className="apple-btn-secondary cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowWindowModal(false);
                  setShowTemplatePicker(true);
                }}
                className="apple-btn-primary flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Send Approved Template
              </button>
            </div>
          </div>
        </Modal>

        {/* Send Approved Template Modal */}
        <Modal
          isOpen={showTemplatePicker}
          onClose={() => setShowTemplatePicker(false)}
          title="Send Approved WhatsApp Template"
          description={
            selectedClient
              ? `Re-engage ${selectedClient.fullName} with a Meta-approved template.`
              : 'Select an approved template.'
          }
          size="lg"
        >
          <div className="space-y-4">
            {loadingTemplates ? (
              <div className="py-8 text-center text-xs text-slate-400">
                Loading approved templates...
              </div>
            ) : approvedTemplates.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No approved templates available. Create and approve a template first.
              </div>
            ) : (
              <>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {approvedTemplates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTemplateId(t.id)}
                      className={`w-full text-left p-3 rounded-2xl border transition-all cursor-pointer ${
                        selectedTemplateId === t.id
                          ? 'border-[#0071E3] bg-[#0071E3]/5 dark:bg-[#0071E3]/15'
                          : 'border-black/[0.06] dark:border-white/[0.08] hover:bg-black/[0.02] dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                          {t.name}
                        </span>
                        <Badge variant={t.category === 'MARKETING' ? 'purple' : 'info'}>
                          {t.category}
                        </Badge>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                        {t.body}
                      </p>
                    </button>
                  ))}
                </div>
                {selectedTemplateObj && selectedClient && (
                  <div className="p-3.5 rounded-2xl bg-[#EFEAE2] dark:bg-[#0B141A] border border-black/[0.06] dark:border-white/[0.08]">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                      Live Preview for {selectedClient.fullName}
                    </p>
                    <div className="bg-[#D9FDD3] dark:bg-[#005C4B] rounded-xl p-3 text-xs text-slate-900 dark:text-white whitespace-pre-wrap">
                      {selectedTemplateObj.body.replace(/\{\{1\}\}/g, selectedClient.fullName)}
                    </div>
                  </div>
                )}
              </>
            )}
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
              <button
                type="button"
                onClick={() => setShowTemplatePicker(false)}
                className="apple-btn-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!selectedTemplateId || sendingTemplate || approvedTemplates.length === 0}
                onClick={handleSendApprovedTemplate}
                className="apple-btn-primary flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingTemplate ? 'Sending...' : 'Send Template Now'}
              </button>
            </div>
          </div>
        </Modal>

        {/* Image Lightbox */}
        {lightboxUrl && (
          <div
            onClick={() => setLightboxUrl(null)}
            className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div
              className="fixed top-4 right-4 flex items-center gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <a
                href={lightboxUrl}
                download
                className="apple-btn-secondary !bg-white/15 !text-white !border-white/20 flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" /> Download
              </a>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="p-2 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer"
                title="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={lightboxUrl}
              alt="Full preview"
              onClick={(e) => e.stopPropagation()}
              className="max-w-[90vw] max-h-[85vh] rounded-2xl object-contain shadow-2xl"
            />
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
};
