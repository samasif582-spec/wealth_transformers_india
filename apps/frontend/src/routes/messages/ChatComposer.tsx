import React, { useState, useRef } from 'react';
import { Send, Sparkles, Paperclip, FileText, X, Zap, Smile } from 'lucide-react';
import { toast } from '../../components/ui/useToast';
import { compressImageIfNeeded } from './chat-cache';

const EMOJI_CATEGORIES = [
  {
    label: 'Smileys',
    emojis: ['😀', '😃', '😄', '😊', '🙂', '😉', '😍', '🤩', '🥳', '🤗', '🤔', '😌', '🙏', '🤝', '👍', '👏'],
  },
  {
    label: 'Celebration',
    emojis: ['🎉', '🎊', '🎂', '🎁', '🎈', '🪔', '✨', '🌟', '🚀', '💐', '🌸', '🏆', '❤️', '🧡', '💚', '💙'],
  },
  {
    label: 'Business & Finance',
    emojis: ['💰', '💵', '📈', '📊', '💼', '🏦', '📄', '📑', '✅', '☑️', '⚡', '🔔', '📞', '📩', '🔒', '🛡️'],
  },
];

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

export interface PendingAttachment {
  file: File;
  localUrl: string;
  mediaType: 'image' | 'document';
  filename: string;
}

interface ChatComposerProps {
  clientName: string;
  communicationConsent: 'OPTED_IN' | 'OPTED_OUT' | 'PENDING';
  windowOpen: boolean;
  onOpenTemplatePicker: () => void;
  onSend: (text: string, attachment: PendingAttachment | null) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = React.memo(
  ({ clientName, communicationConsent, windowOpen, onOpenTemplatePicker, onSend }) => {
    const isOptedOut = communicationConsent === 'OPTED_OUT';
    const [draft, setDraft] = useState('');
    const [showQuickReplies, setShowQuickReplies] = useState(false);
    const [showEmojiPicker, setShowEmojiPicker] = useState(false);
    const [emojiTab, setEmojiTab] = useState(0);
    const [pendingAttachment, setPendingAttachment] = useState<PendingAttachment | null>(null);
    const [preparingMedia, setPreparingMedia] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const textInputRef = useRef<HTMLInputElement>(null);

    const insertEmoji = (emoji: string) => {
      const input = textInputRef.current;
      if (input && typeof input.selectionStart === 'number') {
        const start = input.selectionStart;
        const end = input.selectionEnd ?? start;
        const next = draft.slice(0, start) + emoji + draft.slice(end);
        setDraft(next);
        requestAnimationFrame(() => {
          input.focus();
          const pos = start + emoji.length;
          input.setSelectionRange(pos, pos);
        });
      } else {
        setDraft((prev) => prev + emoji);
      }
    };

    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const rawFile = e.target.files?.[0];
      e.target.value = '';
      if (!rawFile) return;
      if (rawFile.size > 16 * 1024 * 1024) {
        toast.error('File too large', 'Maximum allowed size is 16 MB');
        return;
      }

      try {
        setPreparingMedia(true);
        const processed = await compressImageIfNeeded(rawFile);
        const localUrl = URL.createObjectURL(processed);
        const isImage = processed.type.startsWith('image/');
        setPendingAttachment((prev) => {
          if (prev?.localUrl) URL.revokeObjectURL(prev.localUrl);
          return {
            file: processed,
            localUrl,
            mediaType: isImage ? 'image' : 'document',
            filename: rawFile.name,
          };
        });
      } finally {
        setPreparingMedia(false);
      }
    };

    const clearAttachment = () => {
      setPendingAttachment((prev) => {
        if (prev?.localUrl) URL.revokeObjectURL(prev.localUrl);
        return null;
      });
    };

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const text = draft.trim();
      if (!text && !pendingAttachment) return;
      const attachmentToSend = pendingAttachment;
      setDraft('');
      setPendingAttachment(null);
      onSend(text, attachmentToSend);
    };

    return (
      <>
        {showQuickReplies && (
          <div className="px-4 py-2.5 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 overflow-x-auto">
              {QUICK_REPLIES.map((qr) => (
                <button
                  key={qr.label}
                  type="button"
                  onClick={() => {
                    setDraft(qr.text.replace(/\{\{name\}\}/g, clientName));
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

        {pendingAttachment && (
          <div className="px-4 py-2.5 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {pendingAttachment.mediaType === 'image' ? (
                <img
                  src={pendingAttachment.localUrl}
                  alt={pendingAttachment.filename}
                  className="w-10 h-10 rounded-xl object-cover border border-black/10 dark:border-white/10"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-rose-500/10 flex items-center justify-center">
                  <FileText className="w-5 h-5 text-rose-500" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {pendingAttachment.filename}
                </p>
                <p className="text-[11px] text-slate-400">
                  Instant send ready ({(pendingAttachment.file.size / 1024).toFixed(0)} KB)
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={clearAttachment}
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

        {isOptedOut && (
          <div className="px-4 py-2 bg-rose-500/10 border-t border-rose-500/20 text-xs font-semibold text-rose-600 dark:text-rose-400 flex items-center justify-center gap-2">
            <span>🚫 Client Opted Out (STOP) — Outbound messaging blocked per DPDP</span>
          </div>
        )}

        {showEmojiPicker && !isOptedOut && (
          <div className="mx-4 mb-2 p-3 rounded-2xl apple-glass border border-black/[0.08] dark:border-white/[0.1] shadow-lg max-w-sm">
            <div className="flex items-center justify-between gap-1 mb-2 pb-1.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <div className="flex items-center gap-1">
                {EMOJI_CATEGORIES.map((cat, idx) => (
                  <button
                    key={cat.label}
                    type="button"
                    onClick={() => setEmojiTab(idx)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer ${
                      emojiTab === idx
                        ? 'bg-[#00A884] text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowEmojiPicker(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                title="Close Emoji Picker"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-8 gap-1">
              {EMOJI_CATEGORIES[emojiTab].emojis.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => insertEmoji(em)}
                  className="h-8 w-8 flex items-center justify-center rounded-lg text-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer"
                >
                  {em}
                </button>
              ))}
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            if (isOptedOut) {
              e.preventDefault();
              return;
            }
            setShowEmojiPicker(false);
            handleSubmit(e);
          }}
          className="px-4 py-3 apple-glass border-t border-black/[0.06] dark:border-white/[0.08] flex items-center gap-2"
        >
          <button
            type="button"
            disabled={isOptedOut}
            onClick={() => {
              setShowEmojiPicker((v) => !v);
              setShowQuickReplies(false);
            }}
            className={`p-2 rounded-full transition-all active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              showEmojiPicker
                ? 'bg-[#00A884] text-white'
                : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300'
            }`}
            title="Emojis"
          >
            <Smile className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={isOptedOut}
            onClick={() => {
              setShowQuickReplies((v) => !v);
              setShowEmojiPicker(false);
            }}
            className={`p-2 rounded-full transition-all active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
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
            disabled={isOptedOut}
            onClick={onOpenTemplatePicker}
            className="p-2 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300 transition-all active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title="Send Approved Template"
          >
            <Sparkles className="w-4 h-4 text-amber-500" />
          </button>
          <button
            type="button"
            disabled={preparingMedia || isOptedOut}
            onClick={() => fileInputRef.current?.click()}
            className="p-2 rounded-full hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-500 dark:text-slate-300 transition-all active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title="Attach Photo or Document"
          >
            <Paperclip className={`w-4 h-4 ${preparingMedia ? 'animate-pulse text-[#00A884]' : ''}`} />
          </button>
          <input
            ref={textInputRef}
            type="text"
            disabled={isOptedOut}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              isOptedOut
                ? 'Messaging disabled — client opted out (STOP)'
                : windowOpen
                  ? 'Type a free-form message...'
                  : '24h window closed — type a message or use Send Template...'
            }
            className="flex-1 px-4 py-2 rounded-full text-sm bg-black/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white border border-black/[0.06] dark:border-white/[0.08] focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            type="submit"
            disabled={isOptedOut || (!draft.trim() && !pendingAttachment)}
            className="p-2.5 rounded-full bg-gradient-to-b from-[#00A884] to-[#008f6f] hover:brightness-110 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-all active:scale-95 shadow-sm cursor-pointer"
            title="Send Message"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </>
    );
  },
);
ChatComposer.displayName = 'ChatComposer';
