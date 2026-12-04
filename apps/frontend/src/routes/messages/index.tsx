import React, { useState, useEffect, useRef } from 'react';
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
  Image as ImageIcon,
  FileText,
  X,
  Zap,
  ExternalLink,
  RotateCcw,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { toast } from '../../components/ui/useToast';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';

interface ClientItem {
  id: string;
  fullName: string;
  whatsappNumber: string;
  email?: string | null;
  categoryTier: 'RETAIL' | 'HNI' | 'CORPORATE' | 'PROSPECT';
  communicationConsent: 'OPTED_IN' | 'OPTED_OUT' | 'PENDING';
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
  timestamp: string;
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
        className="underline text-sky-600 dark:text-sky-400 hover:opacity-80 break-all"
      >
        {part}
      </a>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    ),
  );
}

export const CustomMessagesPage: React.FC = () => {
  const [clients, setClients] = useState<ClientItem[]>([]);
  const [loadingClients, setLoadingClients] = useState(true);
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | 'OPTED_IN' | 'HNI' | 'RETAIL'>('ALL');
  const [selectedClient, setSelectedClient] = useState<ClientItem | null>(null);

  const [messages, setMessages] = useState<ClientMessageItem[]>([]);
  const [windowOpen, setWindowOpen] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [attachType, setAttachType] = useState<'image' | 'document'>('image');
  const [attachUrl, setAttachUrl] = useState('');
  const [attachFilename, setAttachFilename] = useState('');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const fetchClients = async () => {
    try {
      setLoadingClients(true);
      const params: Record<string, any> = { limit: 2000 };
      if (search.trim()) params.q = search.trim();
      const res = await apiClient.get<{ data: ClientItem[] }>('/clients', { params });
      const list = Array.isArray(res.data) ? res.data : res.data?.data || [];
      setClients(list);
      if (!selectedClient && list.length > 0) {
        setSelectedClient(list[0]);
      }
    } catch (err: any) {
      toast.error('Failed to load clients', err.message);
    } finally {
      setLoadingClients(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(fetchClients, 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchMessages = async (clientId: string, silent = false) => {
    try {
      if (!silent) setLoadingMessages(true);
      const res = await apiClient.get<{
        messages: ClientMessageItem[];
        windowOpen?: boolean;
      }>(`/clients/${clientId}/messages`);
      setMessages(res.data?.messages || []);
      setWindowOpen(Boolean(res.data?.windowOpen));
    } catch (err: any) {
      if (!silent) toast.error('Failed to load chat history', err.message);
    } finally {
      if (!silent) setLoadingMessages(false);
    }
  };

  useEffect(() => {
    if (!selectedClient) return;
    fetchMessages(selectedClient.id);
    const interval = setInterval(() => fetchMessages(selectedClient.id, true), 5000);
    return () => clearInterval(interval);
  }, [selectedClient?.id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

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
      }
      setDraft('');
      setAttachUrl('');
      setAttachFilename('');
      setShowAttachModal(false);

      if (!res.data?.success) {
        toast.error('Delivery Notice', res.data?.errorMessage || 'Message queued with warning');
      }
    } catch (err: any) {
      toast.error('Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSending(false);
    }
  };

  const filteredClients = clients.filter((c) => {
    if (tierFilter === 'OPTED_IN') return c.communicationConsent === 'OPTED_IN';
    if (tierFilter === 'HNI') return c.categoryTier === 'HNI';
    if (tierFilter === 'RETAIL') return c.categoryTier === 'RETAIL';
    return true;
  });

  const handleRetry = async (m: ClientMessageItem) => {
    if (!selectedClient) return;
    try {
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
      }
      if (res.data?.success) {
        toast.success('Message Resent', 'Delivered to WhatsApp');
      } else {
        toast.error('Retry Failed', res.data?.errorMessage || 'Still unable to send');
      }
    } catch (err: any) {
      toast.error('Retry Failed', err.response?.data?.message || err.message);
    }
  };

  const renderTicks = (status: string) => {
    const s = status.toUpperCase();
    if (s === 'FAILED') return <AlertCircle className="w-3.5 h-3.5 text-rose-500" />;
    if (s === 'READ') return <CheckCheck className="w-3.5 h-3.5 text-[#53BDEB]" />;
    if (s === 'DELIVERED') return <CheckCheck className="w-3.5 h-3.5 text-slate-400" />;
    if (s === 'SENT') return <Check className="w-3.5 h-3.5 text-slate-400" />;
    return <Clock className="w-3 h-3 text-slate-400" />;
  };

  return (
    <ErrorBoundary>
    <div className="h-[calc(100vh-7.5rem)] flex rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B21] shadow-sm">
      {/* LEFT PANE: WhatsApp Chats Sidebar */}
      <div className="w-80 sm:w-96 flex flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B21]">
        <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5 bg-slate-50/70 dark:bg-[#202C33]">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-[#00A884]" />
              WhatsApp Chats
            </h2>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              {filteredClients.length} clients
            </span>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or +91 number..."
              className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-[#00A884]"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto">
            {(['ALL', 'OPTED_IN', 'HNI', 'RETAIL'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTierFilter(t)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  tierFilter === t
                    ? 'bg-[#00A884] text-white'
                    : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300/70 dark:hover:bg-slate-700'
                }`}
              >
                {t === 'ALL' ? 'All' : t === 'OPTED_IN' ? 'Opted-In' : t}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
          {loadingClients ? (
            <div className="p-6 text-center text-xs text-slate-400">Loading clients...</div>
          ) : filteredClients.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">No matching clients found.</div>
          ) : (
            filteredClients.map((c) => {
              const active = selectedClient?.id === c.id;
              return (
                <button
                  key={c.id}
                  onClick={() => setSelectedClient(c)}
                  className={`w-full text-left px-3.5 py-3 flex items-center gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-100 dark:bg-[#2A3942]'
                      : 'hover:bg-slate-50 dark:hover:bg-[#202C33]/60'
                  }`}
                >
                  <div className="w-10 h-10 rounded-full bg-[#00A884]/15 text-[#00A884] font-bold text-sm flex items-center justify-center shrink-0">
                    {c.fullName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {c.fullName}
                      </p>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                        {c.categoryTier}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate mt-0.5">
                      {c.whatsappNumber}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* RIGHT PANE: WhatsApp Chat Window */}
      <div className="flex-1 flex flex-col bg-[#EFEAE2] dark:bg-[#0B141A]">
        {!selectedClient ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 p-8 text-center">
            <MessageSquare className="w-12 h-12 mb-3 opacity-30" />
            <p className="text-sm font-medium">Select a client to start chatting on WhatsApp</p>
          </div>
        ) : (
          <>
            {/* Chat Header */}
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#202C33] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-[#00A884] text-white font-bold text-sm flex items-center justify-center shrink-0">
                  {selectedClient.fullName.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    {selectedClient.fullName}
                  </h3>
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono flex items-center gap-1">
                      <Phone className="w-3 h-3" /> {selectedClient.whatsappNumber}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
                    windowOpen
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                  }`}
                >
                  {windowOpen ? '24h Free Chat Open' : '24h Window Closed (Template Recommended)'}
                </span>
                <button
                  onClick={() => fetchMessages(selectedClient.id)}
                  className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer"
                  title="Refresh messages"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingMessages ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Messages Thread */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5">
              {messages.length === 0 ? (
                <div className="text-center py-12">
                  <span className="inline-block px-3 py-1.5 rounded-lg bg-white/80 dark:bg-[#202C33] text-xs text-slate-500 dark:text-slate-400 shadow-xs">
                    No messages yet. Send a message below to start the conversation.
                  </span>
                </div>
              ) : (
                messages.map((m) => {
                  const isOut = m.direction === 'outbound';
                  return (
                    <div
                      key={m.id}
                      className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[78%] sm:max-w-[65%] rounded-xl px-3 py-2 shadow-xs text-[13px] leading-relaxed ${
                          isOut
                            ? 'bg-[#D9FDD3] dark:bg-[#005C4B] text-slate-900 dark:text-white rounded-tr-none'
                            : 'bg-white dark:bg-[#202C33] text-slate-900 dark:text-white rounded-tl-none'
                        }`}
                      >
                        {m.type === 'campaign' && (
                          <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1 flex items-center gap-1">
                            <Sparkles className="w-3 h-3" /> Automated Template
                          </div>
                        )}

                        {m.mediaUrl && m.mediaType === 'image' && (
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(m.mediaUrl!)}
                            className="block mb-1.5 rounded-lg overflow-hidden cursor-pointer"
                          >
                            <img
                              src={m.mediaUrl}
                              alt="Attachment"
                              className="max-h-64 rounded-lg object-cover"
                            />
                          </button>
                        )}

                        {m.mediaUrl && m.mediaType === 'document' && (
                          <a
                            href={m.mediaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 p-2 mb-1.5 rounded-lg bg-black/5 dark:bg-black/20 hover:bg-black/10 transition-colors"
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

                        {m.status?.toUpperCase() === 'FAILED' && (
                          <div className="mt-1.5 pt-1.5 border-t border-rose-500/25 flex items-center justify-between gap-2 text-[11px] text-rose-600 dark:text-rose-300">
                            <span className="truncate">
                              Unsent: {m.errorMessage || 'Delivery failed'}
                            </span>
                            {m.type === 'custom' && (
                              <button
                                type="button"
                                onClick={() => handleRetry(m)}
                                className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" /> Retry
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
                })
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Quick Replies Bar */}
            {showQuickReplies && (
              <div className="px-4 py-2 bg-white dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 overflow-x-auto">
                {QUICK_REPLIES.map((qr) => (
                  <button
                    key={qr.label}
                    type="button"
                    onClick={() => {
                      setDraft(qr.text.replace(/\{\{name\}\}/g, selectedClient.fullName));
                      setShowQuickReplies(false);
                    }}
                    className="px-3 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-[#00A884]/15 text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                  >
                    {qr.label}
                  </button>
                ))}
              </div>
            )}

            {/* Local Disk Attachment Preview Bar */}
            {showAttachModal && attachUrl && (
              <div className="px-4 py-2.5 bg-white dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {attachType === 'image' ? (
                    <img
                      src={attachUrl}
                      alt={attachFilename}
                      className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-700"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-lg bg-rose-500/10 flex items-center justify-center">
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
                  className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer"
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

            {/* Composer */}
            <form
              onSubmit={handleSend}
              className="px-3 py-2.5 bg-slate-50 dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
            >
              <button
                type="button"
                onClick={() => setShowQuickReplies((v) => !v)}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer"
                title="Quick Replies"
              >
                <Zap className="w-5 h-5" />
              </button>
              <button
                type="button"
                disabled={uploadingMedia}
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer disabled:opacity-50"
                title="Attach Photo or Document from Computer"
              >
                <Paperclip className={`w-5 h-5 ${uploadingMedia ? 'animate-pulse text-[#00A884]' : ''}`} />
              </button>
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Type a message..."
                className="flex-1 px-4 py-2 rounded-full text-sm bg-white dark:bg-[#2A3942] text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-[#00A884]"
              />
              <button
                type="submit"
                disabled={sending || (!draft.trim() && !attachUrl.trim())}
                className="p-2.5 rounded-full bg-[#00A884] hover:bg-[#008f6f] text-white disabled:opacity-40 transition-colors cursor-pointer"
                title="Send"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </>
        )}
      </div>

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
        >
          <img
            src={lightboxUrl}
            alt="Full preview"
            className="max-w-[90vw] max-h-[85vh] rounded-lg object-contain"
          />
        </div>
      )}
    </div>
    </ErrorBoundary>
  );
};
