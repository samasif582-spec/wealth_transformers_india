import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Search,
  Send,
  MessageSquare,
  Phone,
  Check,
  CheckCheck,
  AlertCircle,
  Clock,
  RefreshCw,
  Sparkles,
  Paperclip,
  FileText,
  X,
  Zap,
  ExternalLink,
  RotateCcw,
  Download,
  ShieldCheck,
  ChevronUp,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { toast } from '../../components/ui/useToast';
import { Modal } from '../../components/ui/Modal';
import { Badge } from '../../components/ui/Badge';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';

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

interface ClientMessageItem {
  id: string;
  type: 'custom' | 'campaign';
  direction: 'outbound' | 'inbound';
  body: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'document' | 'video' | 'audio';
  filename?: string;
  status: string;
  wamid?: string;
  errorMessage?: string;
  campaignType?: string;
  campaignName?: string;
  footerText?: string;
  buttons?: Array<{ type: string; text: string; url?: string }>;
  timestamp: string;
}

interface ApprovedTemplateItem {
  id: string;
  name: string;
  category: string;
  language: string;
  body: string;
  headline?: string | null;
  headerMediaUrl?: string | null;
}

const QUICK_REPLIES = [
  {
    label: 'Advisory Callback',
    text: 'Hello {{name}}, thank you for reaching out to Wealth Transformers India Pvt Ltd. Our relationship manager will connect with you shortly regarding your portfolio inquiry.',
  },
  {
    label: 'Portfolio Review',
    text: 'Dear {{name}}, your quarterly wealth portfolio review is ready. Would you like to schedule a 15-minute consultation this week?',
  },
  {
    label: 'KYC Update',
    text: 'Dear {{name}}, as per SEBI guidelines, please ensure your KYC details are up to date for uninterrupted advisory services. Reply if you need assistance.',
  },
  {
    label: 'Thank You',
    text: 'Thank you for your confirmation, {{name}}. We appreciate your continued trust in Wealth Transformers India Pvt Ltd.',
  },
];

function renderTextWithLinks(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, i) =>
    urlRegex.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="underline text-[#0071E3] dark:text-[#0A84FF] hover:opacity-80 break-all"
      >
        {part}
      </a>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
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

function renderTicks(status?: string | null) {
  if (!status) return null;
  const s = status.toUpperCase();
  if (s === 'FAILED') return <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />;
  if (s === 'READ') return <CheckCheck className="w-3.5 h-3.5 text-[#53BDEB] shrink-0" />;
  if (s === 'DELIVERED') return <CheckCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  if (s === 'SENT') return <Check className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  return <Clock className="w-3 h-3 text-slate-400 shrink-0" />;
}

interface MessageBubbleProps {
  m: ClientMessageItem;
  isRetrying: boolean;
  onLightbox: (url: string) => void;
  onRetry: (m: ClientMessageItem) => void;
}

const MessageBubble = React.memo<MessageBubbleProps>(({ m, isRetrying, onLightbox, onRetry }) => {
  const isOut = m.direction === 'outbound';
  return (
    <div className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[78%] sm:max-w-[65%] rounded-2xl px-3.5 py-2.5 shadow-xs text-[13px] leading-relaxed ${
          isOut
            ? 'bg-[#D9FDD3] dark:bg-[#005C4B] text-slate-900 dark:text-white rounded-tr-sm'
            : 'bg-white dark:bg-[#202C33] text-slate-900 dark:text-white rounded-tl-sm border border-black/[0.04] dark:border-white/[0.05]'
        }`}
      >
        {m.type === 'campaign' && (
          <div className="flex items-center justify-between gap-2 mb-1.5 pb-1 border-b border-black/[0.06] dark:border-white/[0.08]">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
              <Sparkles className="w-3 h-3" /> {m.campaignType ? `${m.campaignType} Template` : 'Template Message'}
            </span>
            {m.campaignName && (
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-300/70 truncate max-w-[160px]">
                {m.campaignName}
              </span>
            )}
          </div>
        )}

        {m.mediaUrl && m.mediaType === 'image' && (
          <button
            type="button"
            onClick={() => onLightbox(m.mediaUrl!)}
            className="block mb-1.5 rounded-xl overflow-hidden cursor-pointer hover:opacity-95 transition-opacity"
          >
            <img
              src={m.mediaUrl}
              alt="Attachment"
              loading="lazy"
              className="max-h-64 rounded-xl object-cover"
            />
          </button>
        )}

        {m.mediaUrl && m.mediaType === 'document' && (
          <a
            href={m.mediaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 p-2.5 mb-1.5 rounded-xl bg-black/5 dark:bg-black/20 hover:bg-black/10 transition-colors"
          >
            <FileText className="w-5 h-5 text-rose-500 shrink-0" />
            <span className="text-xs font-medium truncate flex-1">
              {m.filename || 'Document.pdf'}
            </span>
            <ExternalLink className="w-3.5 h-3.5 opacity-60" />
          </a>
        )}

        {m.body && (
          <p className="whitespace-pre-wrap break-words">
            {renderTextWithLinks(m.body)}
          </p>
        )}

        {m.footerText && (
          <p className="mt-1.5 pt-1.5 border-t border-black/[0.05] dark:border-white/[0.08] text-[10.5px] text-slate-500 dark:text-slate-300/75 leading-snug">
            {m.footerText}
          </p>
        )}

        {Array.isArray(m.buttons) && m.buttons.length > 0 && (
          <div className="mt-2 pt-1.5 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-col gap-1">
            {m.buttons.map((btn, bIdx) =>
              btn.url ? (
                <a
                  key={bIdx}
                  href={btn.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-black/[0.04] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.14] text-[#0071E3] dark:text-[#0A84FF] text-xs font-semibold transition-colors"
                >
                  <ExternalLink className="w-3 h-3" />
                  {btn.text}
                </a>
              ) : (
                <span
                  key={bIdx}
                  className="flex items-center justify-center py-1.5 px-2.5 rounded-lg bg-black/[0.04] dark:bg-white/[0.08] text-[#0071E3] dark:text-[#0A84FF] text-xs font-semibold"
                >
                  {btn.text}
                </span>
              ),
            )}
          </div>
        )}

        {m.status?.toUpperCase() === 'FAILED' && (
          <div className="mt-2 pt-1.5 border-t border-rose-500/25 flex items-center justify-between gap-2 text-[11px] text-rose-600 dark:text-rose-300">
            <span className="truncate max-w-[220px]" title={m.errorMessage || 'Delivery failed'}>
              Unsent: {m.errorMessage || 'Delivery failed'}
            </span>
            {m.type === 'custom' && (
              <button
                type="button"
                disabled={isRetrying}
                onClick={() => onRetry(m)}
                className="px-2.5 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 font-semibold flex items-center gap-1 shrink-0 transition-all active:scale-95 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`} />
                {isRetrying ? 'Retrying...' : 'Retry'}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-1 mt-1 text-[10px] text-slate-500 dark:text-slate-300/70">
          <span>
            {new Date(m.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
          {isOut && renderTicks(m.status)}
        </div>
      </div>
    </div>
  );
});
MessageBubble.displayName = 'MessageBubble';

export const CustomMessagesPage: React.FC = () => {
  const [clients, setClients] = useState<ClientChatItem[]>([]);
  const [totalClients, setTotalClients] = useState(0);
  const [clientPage, setClientPage] = useState(1);
  const [hasMoreClients, setHasMoreClients] = useState(false);
  const [loadingClients, setLoadingClients] = useState(true);
  const [loadingMoreClients, setLoadingMoreClients] = useState(false);
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | 'OPTED_IN' | 'HNI' | 'RETAIL'>('ALL');
  const [selectedClient, setSelectedClient] = useState<ClientChatItem | null>(null);

  const [messages, setMessages] = useState<ClientMessageItem[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [windowOpen, setWindowOpen] = useState(false);
  const [windowExpiresAt, setWindowExpiresAt] = useState<string | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [attachType, setAttachType] = useState<'image' | 'document'>('image');
  const [attachUrl, setAttachUrl] = useState('');
  const [attachFilename, setAttachFilename] = useState('');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Meta 24h Window explainer & Approved Template Picker
  const [showWindowModal, setShowWindowModal] = useState(false);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  const [approvedTemplates, setApprovedTemplates] = useState<ApprovedTemplateItem[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [sendingTemplate, setSendingTemplate] = useState(false);

  const threadContainerRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastSignatureRef = useRef<string>('');

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    chatEndRef.current?.scrollIntoView({ behavior });
  };

  const isNearBottom = () => {
    const el = threadContainerRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) {
      toast.error('File too large', 'Maximum allowed size is 16 MB');
      return;
    }
    try {
      setUploadingMedia(true);
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiClient.post<{
        url: string;
        mediaType: 'image' | 'document';
        filename: string;
      }>('/clients/chat-media', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setAttachUrl(res.data.url);
      setAttachType(res.data.mediaType);
      setAttachFilename(res.data.filename);
      setShowAttachModal(true);
    } catch (err: any) {
      toast.error('Upload failed', err.response?.data?.message || err.message);
    } finally {
      setUploadingMedia(false);
      e.target.value = '';
    }
  };

  const fetchChatList = useCallback(async (pageToLoad = 1, append = false, silent = false) => {
    if (silent && document.hidden) return;
    try {
      if (!silent) {
        if (append) setLoadingMoreClients(true);
        else setLoadingClients(true);
      }

      const params: Record<string, any> = {
        page: pageToLoad,
        limit: 40,
        filter: tierFilter,
      };
      if (search.trim()) params.q = search.trim();

      const res = await apiClient.get<{
        data: ClientChatItem[];
        total: number;
        page: number;
        hasMore: boolean;
      }>('/clients/chats', { params });

      const list = res.data?.data || [];
      setClients((prev) => (append ? [...prev, ...list] : list));
      setTotalClients(res.data?.total ?? list.length);
      setHasMoreClients(Boolean(res.data?.hasMore));
      if (!silent) setClientPage(pageToLoad);

      if (!append && !selectedClient && list.length > 0) {
        setSelectedClient(list[0]);
      }
    } catch (err: any) {
      if (!silent) toast.error('Failed to load chats', err.message);
    } finally {
      if (!silent) {
        setLoadingClients(false);
        setLoadingMoreClients(false);
      }
    }
  }, [search, tierFilter, selectedClient]);

  // 300ms search debounce + filter reload
  useEffect(() => {
    const t = setTimeout(() => {
      fetchChatList(1, false);
    }, 300);
    return () => clearTimeout(t);
  }, [search, tierFilter]);

  const fetchMessages = useCallback(async (clientId: string, silent = false) => {
    if (silent && document.hidden) return;
    try {
      if (!silent) setLoadingMessages(true);
      const [msgRes, clientRes] = await Promise.all([
        apiClient.get<{
          messages: ClientMessageItem[];
          hasMore?: boolean;
          windowOpen?: boolean;
          windowExpiresAt?: string | null;
        }>(`/clients/${clientId}/messages`, { params: { limit: 50 } }),
        silent ? Promise.resolve(null) : apiClient.get<ClientChatItem>(`/clients/${clientId}`),
      ]);

      const incoming = msgRes.data?.messages || [];
      const last = incoming[incoming.length - 1];
      const signature = `${clientId}:${incoming.length}:${last?.id || ''}:${last?.status || ''}:${Boolean(msgRes.data?.windowOpen)}`;

      if (!silent || signature !== lastSignatureRef.current) {
        const shouldAutoScroll = !silent || isNearBottom();
        lastSignatureRef.current = signature;
        setMessages(incoming);
        setHasMoreMessages(Boolean(msgRes.data?.hasMore));
        setWindowOpen(Boolean(msgRes.data?.windowOpen));
        setWindowExpiresAt(msgRes.data?.windowExpiresAt || null);
        if (shouldAutoScroll) {
          requestAnimationFrame(() => scrollToBottom(silent ? 'smooth' : 'auto'));
        }
      }

      setLastSyncedAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      );
      if (clientRes?.data?.id) {
        setSelectedClient((prev) => (prev ? { ...prev, ...clientRes.data } : clientRes.data));
      }
    } catch (err: any) {
      if (!silent) toast.error('Failed to load chat history', err.message);
    } finally {
      if (!silent) setLoadingMessages(false);
    }
  }, []);

  const loadOlderMessages = async () => {
    if (!selectedClient || messages.length === 0 || loadingOlder) return;
    try {
      setLoadingOlder(true);
      const oldestTs = messages[0].timestamp;
      const res = await apiClient.get<{
        messages: ClientMessageItem[];
        hasMore?: boolean;
      }>(`/clients/${selectedClient.id}/messages`, {
        params: { limit: 50, before: oldestTs },
      });
      const older = res.data?.messages || [];
      if (older.length > 0) {
        setMessages((prev) => [...older, ...prev]);
      }
      setHasMoreMessages(Boolean(res.data?.hasMore));
    } catch (err: any) {
      toast.error('Failed to load older messages', err.message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleManualRefresh = async () => {
    if (!selectedClient) return;
    await Promise.all([fetchMessages(selectedClient.id, false), fetchChatList(1, false)]);
    toast.success('Chat Synced', `Latest Meta delivery ticks & replies loaded for ${selectedClient.fullName}`);
  };

  useEffect(() => {
    if (!selectedClient) return;
    lastSignatureRef.current = '';
    fetchMessages(selectedClient.id, false);
    const interval = setInterval(() => {
      fetchMessages(selectedClient.id, true);
      fetchChatList(1, false, true);
    }, 5000);
    return () => clearInterval(interval);
  }, [selectedClient?.id, fetchMessages, fetchChatList]);

  const openTemplatePicker = async () => {
    setShowWindowModal(false);
    setShowTemplatePicker(true);
    try {
      setLoadingTemplates(true);
      const res = await apiClient.get('/templates', { params: { status: 'APPROVED', limit: 100 } });
      const raw = Array.isArray(res.data) ? res.data : res.data?.data || [];
      const mapped: ApprovedTemplateItem[] = raw.map((t: any) => {
        const v = t.versions?.[0];
        return {
          id: t.id,
          name: t.name,
          category: t.category,
          language: t.language || 'en',
          body: v?.bodyText || t.body || '',
          headline: v?.headerText || t.headline || null,
          headerMediaUrl: (v?.variableSchema as any)?.headerMediaUrl || t.headerMediaUrl || null,
        };
      });
      setApprovedTemplates(mapped);
      if (mapped.length > 0 && !selectedTemplateId) {
        setSelectedTemplateId(mapped[0].id);
      }
    } catch (err: any) {
      toast.error('Failed to load templates', err.message);
    } finally {
      setLoadingTemplates(false);
    }
  };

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
        setMessages((prev) => [...prev, res.data.item]);
        requestAnimationFrame(() => scrollToBottom('smooth'));
      }
      if (res.data?.success) {
        toast.success('Template Dispatched', `Approved template sent to ${selectedClient.fullName}`);
        setShowTemplatePicker(false);
        fetchChatList(1, false);
      } else {
        toast.error('Template Delivery Notice', res.data?.errorMessage || 'Unable to deliver template');
      }
    } catch (err: any) {
      toast.error('Template Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSendingTemplate(false);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedClient) return;
    const text = draft.trim();
    if (!text && !attachUrl.trim()) return;

    try {
      setSending(true);
      const payload: Record<string, any> = {};
      if (text) payload.message = text;
      if (attachUrl.trim()) {
        payload.mediaUrl = attachUrl.trim();
        payload.mediaType = attachType;
        if (attachType === 'document' && attachFilename.trim()) {
          payload.filename = attachFilename.trim();
        }
      }

      const res = await apiClient.post<{
        success: boolean;
        errorMessage?: string;
        item: ClientMessageItem;
      }>(`/clients/${selectedClient.id}/message`, payload);

      if (res.data?.item) {
        setMessages((prev) => [...prev, res.data.item]);
        requestAnimationFrame(() => scrollToBottom('smooth'));
      }
      setDraft('');
      setAttachUrl('');
      setAttachFilename('');
      setShowAttachModal(false);
      fetchChatList(1, false);

      if (!res.data?.success) {
        toast.error('Delivery Notice', res.data?.errorMessage || 'Message queued with warning');
      }
    } catch (err: any) {
      toast.error('Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSending(false);
    }
  };

  const handleRetry = useCallback(async (m: ClientMessageItem) => {
    if (!selectedClient || retryingId === m.id) return;
    try {
      setRetryingId(m.id);
      const payload: Record<string, any> = { message: m.body };
      if (m.mediaUrl && m.mediaType) {
        payload.mediaUrl = m.mediaUrl;
        payload.mediaType = m.mediaType;
        if (m.filename) payload.filename = m.filename;
      }
      const res = await apiClient.post<{ success: boolean; errorMessage?: string; item: ClientMessageItem }>(
        `/clients/${selectedClient.id}/message`,
        payload,
      );
      if (res.data?.item) {
        setMessages((prev) => [...prev, res.data.item]);
        requestAnimationFrame(() => scrollToBottom('smooth'));
      }
      if (res.data?.success) {
        toast.success('Message Resent', 'Delivered to WhatsApp');
      } else {
        toast.error('Retry Failed', res.data?.errorMessage || 'Still unable to send');
      }
    } catch (err: any) {
      toast.error('Retry Failed', err.response?.data?.message || err.message);
    } finally {
      setRetryingId(null);
    }
  }, [selectedClient, retryingId]);

  const selectedTemplateObj = approvedTemplates.find((t) => t.id === selectedTemplateId);

  return (
    <ErrorBoundary>
      <div className="h-[calc(100vh-7.5rem)] flex rounded-[24px] overflow-hidden border border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#111B21] shadow-apple-card dark:shadow-apple-card-dark">
        {/* LEFT PANE: WhatsApp Business Recency-Sorted Sidebar */}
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
                  onClick={() => fetchChatList(1, false)}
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
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or +91 number..."
                className="w-full pl-9 pr-8 py-2 text-xs rounded-full bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  title="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(['ALL', 'OPTED_IN', 'HNI', 'RETAIL'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTierFilter(t)}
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
                {clients.map((c) => {
                  const active = selectedClient?.id === c.id;
                  const consentColor =
                    c.communicationConsent === 'OPTED_IN'
                      ? 'bg-emerald-500'
                      : c.communicationConsent === 'OPTED_OUT'
                      ? 'bg-rose-500'
                      : 'bg-amber-400';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedClient({ ...c, unreadCount: 0 });
                        setClients((prev) =>
                          prev.map((item) =>
                            item.id === c.id ? { ...item, unreadCount: 0 } : item,
                          ),
                        );
                      }}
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
                          {(c.unreadCount || 0) > 0 && c.id !== selectedClient?.id && (
                            <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#00A884] text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                              {c.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {hasMoreClients && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      disabled={loadingMoreClients}
                      onClick={() => fetchChatList(clientPage + 1, true)}
                      className="apple-btn-secondary w-full cursor-pointer disabled:opacity-50"
                    >
                      {loadingMoreClients ? 'Loading...' : `Load More Clients (${clients.length}/${totalClients})`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* RIGHT PANE: WhatsApp Business Chat Window */}
        <div className="flex-1 flex flex-col bg-[#EFEAE2] dark:bg-[#0B141A]">
          {!selectedClient ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 p-8 text-center">
              <MessageSquare className="w-12 h-12 mb-3 opacity-30" />
              <p className="text-sm font-medium">Select a client to start chatting on WhatsApp</p>
            </div>
          ) : (
            <>
              {/* Apple HIG Vibrancy Chat Header */}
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
                      <Badge variant={selectedClient.communicationConsent === 'OPTED_IN' ? 'success' : 'danger'}>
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
                    title="Click to view Meta 24h Customer Service Window rules"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    {windowOpen
                      ? `24h Open • ${formatWindowCountdown(windowExpiresAt)}`
                      : '24h Window Closed (Template Recommended)'}
                  </button>

                  <button
                    type="button"
                    onClick={openTemplatePicker}
                    className={windowOpen ? 'apple-btn-secondary flex items-center gap-1.5' : 'apple-btn-primary flex items-center gap-1.5'}
                    title="Send a Meta-approved WhatsApp template"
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

              {/* Unified Chronological Timeline with Date Dividers */}
              <div ref={threadContainerRef} className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5">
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
                    const showDivider = currentDay !== prevDay;
                    return (
                      <React.Fragment key={m.id}>
                        {showDivider && (
                          <div className="flex justify-center my-3">
                            <span className="px-3 py-1 rounded-full apple-glass text-[11px] font-semibold text-slate-600 dark:text-slate-300 shadow-xs">
                              {currentDay}
                            </span>
                          </div>
                        )}
                        <MessageBubble
                          m={m}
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

              {/* Quick Replies Bar */}
              {showQuickReplies && (
                <div className="px-4 py-2.5 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 overflow-x-auto">
                    {QUICK_REPLIES.map((qr) => (
                      <button
                        key={qr.label}
                        type="button"
                        onClick={() => {
                          setDraft(qr.text.replace(/\{\{name\}\}/g, selectedClient.fullName));
                          setShowQuickReplies(false);
                        }}
                        className="apple-btn-secondary !px-3 !py-1.5 whitespace-nowrap cursor-pointer"
                      >
                        {qr.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowQuickReplies(false)}
                    className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-400 cursor-pointer shrink-0"
                    title="Close Quick Replies"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Local Disk Attachment Preview Bar */}
              {showAttachModal && attachUrl && (
                <div className="px-4 py-2.5 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {attachType === 'image' ? (
                      <img
                        src={attachUrl}
                        alt={attachFilename}
                        className="w-10 h-10 rounded-xl object-cover border border-black/10 dark:border-white/10"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-xl bg-rose-500/10 flex items-center justify-center">
                        <FileText className="w-5 h-5 text-rose-500" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {attachFilename}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Ready to send ({attachType === 'image' ? 'Photo' : 'Document'})
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAttachModal(false);
                      setAttachUrl('');
                      setAttachFilename('');
                    }}
                    className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-400 hover:text-slate-600 cursor-pointer"
                    title="Remove attachment"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.pdf,.doc,.docx,.xls,.xlsx"
                onChange={handleFileSelect}
                className="hidden"
              />

              {/* Apple HIG Composer */}
              <form
                onSubmit={handleSend}
                className="px-4 py-3 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center gap-2"
              >
                <button
                  type="button"
                  onClick={() => setShowQuickReplies((v) => !v)}
                  className={`p-2 rounded-full transition-all active:scale-95 cursor-pointer ${
                    showQuickReplies
                      ? 'bg-[#0071E3] text-white'
                      : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300'
                  }`}
                  title="Quick Replies"
                >
                  <Zap className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={openTemplatePicker}
                  className="p-2 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300 transition-all active:scale-95 cursor-pointer"
                  title="Send Approved Template"
                >
                  <Sparkles className="w-4 h-4 text-amber-500" />
                </button>
                <button
                  type="button"
                  disabled={uploadingMedia}
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300 transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                  title="Attach Photo or Document from Computer"
                >
                  <Paperclip className={`w-4 h-4 ${uploadingMedia ? 'animate-pulse text-[#00A884]' : ''}`} />
                </button>
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    windowOpen
                      ? 'Type a free-form message...'
                      : '24h window closed — type a message or use Send Template...'
                  }
                  className="flex-1 px-4 py-2 rounded-full text-sm bg-black/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white border border-black/[0.06] dark:border-white/[0.08] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
                />
                <button
                  type="submit"
                  disabled={sending || (!draft.trim() && !attachUrl.trim())}
                  className="p-2.5 rounded-full bg-gradient-to-b from-[#00A884] to-[#008f6f] hover:brightness-110 text-white disabled:opacity-40 transition-all active:scale-95 shadow-sm cursor-pointer"
                  title="Send Message"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          )}
        </div>

        {/* Meta 24h Customer Service Window Modal */}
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
                    ? `Client replied recently. Free-form text and media messages are open until ${new Date(windowExpiresAt).toLocaleString()}.`
                    : 'No inbound reply from this client in the last 24 hours. Meta Cloud API requires a pre-approved Template message to re-engage and open a new 24h window.'}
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
                onClick={openTemplatePicker}
                className="apple-btn-primary flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Send Approved Template
              </button>
            </div>
          </div>
        </Modal>

        {/* Send Approved Template Modal (1-on-1) */}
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
              <div className="py-8 text-center text-xs text-slate-400">Loading approved templates...</div>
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

        {/* Image Lightbox with Close & Download CTAs */}
        {lightboxUrl && (
          <div
            onClick={() => setLightboxUrl(null)}
            className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="fixed top-4 right-4 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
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
