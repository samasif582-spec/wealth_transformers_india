import React from 'react';
import {
  Check,
  CheckCheck,
  AlertCircle,
  Clock,
  Sparkles,
  FileText,
  ExternalLink,
  RotateCcw,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i;

/**
 * Sanitizes href URLs so only http:, https:, or relative /api/... paths are permitted.
 */
export function sanitizeSafeHref(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('/api/')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves chat media URLs while restricting to safe image data URIs, http(s), or relative / paths.
 */
export function resolveMediaUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;

  if (SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (trimmed.startsWith('/api/')) {
      const base = (apiClient.defaults.baseURL || '').replace(/\/api\/v1\/?$/, '');
      return base ? `${base}${trimmed}` : trimmed;
    }
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export interface ClientMessageItem {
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

export function renderTicks(status?: string | null) {
  if (!status) return null;
  const s = status.toUpperCase();
  if (s === 'FAILED') return <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />;
  if (s === 'READ') return <CheckCheck className="w-3.5 h-3.5 text-[#53BDEB] shrink-0" />;
  if (s === 'DELIVERED') return <CheckCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  if (s === 'SENT') return <Check className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  return <Clock className="w-3 h-3 text-slate-400 shrink-0" />;
}

function renderTextWithLinks(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, i) =>
    part.startsWith('http://') || part.startsWith('https://') ? (
      <a
        key={i}
        href={sanitizeSafeHref(part)}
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

interface MessageBubbleProps {
  m: ClientMessageItem;
  isRetrying: boolean;
  onLightbox: (url: string) => void;
  onRetry: (m: ClientMessageItem) => void;
}

export const MessageBubble = React.memo<MessageBubbleProps>(
  ({ m, isRetrying, onLightbox, onRetry }) => {
    const isOut = m.direction === 'outbound';
    const resolvedMediaUrl = resolveMediaUrl(m.mediaUrl);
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
                <Sparkles className="w-3 h-3" />{' '}
                {m.campaignType ? `${m.campaignType} Template` : 'Template Message'}
              </span>
              {m.campaignName && (
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-300/70 truncate max-w-[160px]">
                  {m.campaignName}
                </span>
              )}
            </div>
          )}

          {resolvedMediaUrl && m.mediaType === 'image' && (
            <button
              type="button"
              onClick={() => onLightbox(resolvedMediaUrl)}
              className="block mb-1.5 rounded-xl overflow-hidden cursor-pointer hover:opacity-95 transition-opacity bg-black/5 dark:bg-white/5 min-h-[120px]"
            >
              <img
                src={resolvedMediaUrl}
                alt="Attachment"
                loading="lazy"
                className="max-h-64 min-h-[120px] rounded-xl object-cover"
              />
            </button>
          )}

          {resolvedMediaUrl && m.mediaType === 'document' && (
            <a
              href={sanitizeSafeHref(resolvedMediaUrl)}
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
            <p className="whitespace-pre-wrap break-words">{renderTextWithLinks(m.body)}</p>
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
                    href={sanitizeSafeHref(btn.url)}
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
  },
);
MessageBubble.displayName = 'MessageBubble';
