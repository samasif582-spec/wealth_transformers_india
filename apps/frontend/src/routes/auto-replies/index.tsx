import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  MessageCircle,
  BookOpen,
  ShieldAlert,
  BellOff,
  FlaskConical,
  Plus,
  Trash2,
  Save,
  RotateCcw,
  Send,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Badge } from '../../components/ui/Badge';
import { toast } from '../../components/ui/useToast';

interface FaqRule {
  id: string;
  title: string;
  keywords: string[];
  response: string;
  enabled: boolean;
}

interface AutoReplyConfig {
  enabled: boolean;
  greetingTriggers: string[];
  greetingMessage: string;
  fallbackMessage: string;
  maxUnescortedTurns: number;
  escalationKeywords: string[];
  escalationMessage: string;
  stopConfirmationMessage: string;
  startConfirmationMessage: string;
  faqRules: FaqRule[];
  version?: number;
}

interface SimulationResult {
  matchedRule: string;
  escalated: boolean;
  replyText: string;
  enabled: boolean;
}

type EditorTab = 'greeting' | 'faqs' | 'escalation' | 'consent' | 'simulator';

const GLASS_CARD =
  'rounded-[28px] bg-white/85 dark:bg-[#1C1C1E]/85 backdrop-blur-2xl border border-black/[0.06] dark:border-white/[0.10] shadow-[0_8px_30px_rgb(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgb(0,0,0,0.35)]';

const INPUT_CLASS =
  'w-full rounded-2xl bg-black/[0.03] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.10] px-4 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0071E3]/40 focus:border-[#0071E3] transition-all';

export function parseCommaTags(raw: string, uppercase = false): string[] {
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => (uppercase ? item.toUpperCase() : item)),
    ),
  );
}

export const AutoRepliesPage: React.FC = () => {
  const [config, setConfig] = useState<AutoReplyConfig | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');
  const [activeTab, setActiveTab] = useState<EditorTab>('greeting');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);

  const [greetingTriggersText, setGreetingTriggersText] = useState('');
  const [escalationKeywordsText, setEscalationKeywordsText] = useState('');

  // Simulator state
  const [simMessage, setSimMessage] = useState('hi');
  const [simTurnCount, setSimTurnCount] = useState(1);
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  const hydrateForm = (data: AutoReplyConfig) => {
    setConfig(data);
    setSavedSnapshot(JSON.stringify(data));
    setGreetingTriggersText(data.greetingTriggers.join(', '));
    setEscalationKeywordsText(data.escalationKeywords.join(', '));
    setConflictError(null);
  };

  const fetchConfig = async () => {
    setIsLoading(true);
    try {
      const { data } = await apiClient.get<AutoReplyConfig>('/auto-replies/config');
      hydrateForm(data);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to load auto-reply configuration.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchConfig();
  }, []);

  const currentPayload = useMemo<AutoReplyConfig | null>(() => {
    if (!config) return null;
    return {
      ...config,
      greetingTriggers: parseCommaTags(greetingTriggersText),
      escalationKeywords: parseCommaTags(escalationKeywordsText, true),
    };
  }, [config, greetingTriggersText, escalationKeywordsText]);

  const isDirty = useMemo(() => {
    if (!currentPayload || !savedSnapshot) return false;
    return JSON.stringify(currentPayload) !== savedSnapshot;
  }, [currentPayload, savedSnapshot]);

  const handleSave = async () => {
    if (!currentPayload) return;
    setIsSaving(true);
    try {
      const { data } = await apiClient.put<AutoReplyConfig>('/auto-replies/config', currentPayload);
      hydrateForm(data);
      toast.success('Auto-reply templates & FAQ rules saved live.');
    } catch (err: any) {
      if (err.response?.status === 409) {
        const msg = 'Record changed by another operator — reload and retry';
        setConflictError(msg);
        toast.error(msg);
      } else {
        toast.error(err.response?.data?.message || 'Failed to save configuration.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetUnsaved = () => {
    if (!savedSnapshot) return;
    const parsed = JSON.parse(savedSnapshot) as AutoReplyConfig;
    hydrateForm(parsed);
    toast.info('Reverted unsaved changes.');
  };

  const handleAddFaq = () => {
    if (!config) return;
    const newRule: FaqRule = {
      id: `faq-${Date.now()}`,
      title: 'New FAQ Topic',
      keywords: ['pricing', 'charges'],
      response:
        'Thank you for asking! Please share your preferred plan or reply "AGENT" to speak with our advisory desk.',
      enabled: true,
    };
    setConfig({
      ...config,
      faqRules: [...config.faqRules, newRule],
    });
  };

  const handleUpdateFaq = (id: string, patch: Partial<FaqRule>) => {
    if (!config) return;
    setConfig({
      ...config,
      faqRules: config.faqRules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    });
  };

  const handleDeleteFaq = (id: string) => {
    if (!config) return;
    setConfig({
      ...config,
      faqRules: config.faqRules.filter((rule) => rule.id !== id),
    });
  };

  const handleSimulate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!simMessage.trim()) return;
    setSimRunning(true);
    try {
      const { data } = await apiClient.post<SimulationResult>('/auto-replies/test', {
        message: simMessage,
        turnCount: simTurnCount,
      });
      setSimResult(data);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Simulation request failed.');
    } finally {
      setSimRunning(false);
    }
  };

  if (isLoading || !config) {
    return (
      <div className="p-6 lg:p-10 max-w-6xl mx-auto space-y-6">
        <div className="h-24 rounded-[28px] bg-black/[0.04] dark:bg-white/[0.06] animate-pulse" />
        <div className="h-96 rounded-[28px] bg-black/[0.04] dark:bg-white/[0.06] animate-pulse" />
      </div>
    );
  }

  return (
    <div className="p-6 lg:p-10 max-w-6xl mx-auto space-y-6">
      {/* Apple HIG Frosted Header */}
      <div className={`${GLASS_CARD} p-6 sm:p-7 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5`}>
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-[#0071E3]/10 dark:bg-[#0A84FF]/15 text-[#0071E3] dark:text-[#0A84FF] flex items-center justify-center shrink-0">
            <Bot className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
                Auto-Replies &amp; FAQs
              </h1>
              <Badge variant={config.enabled ? 'success' : 'neutral'}>
                {config.enabled ? 'Auto-Responder Active' : 'Paused'}
              </Badge>
              {isDirty && <Badge variant="warning">Unsaved Changes</Badge>}
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Configure instant WhatsApp greeting messages (&ldquo;hi&rdquo;, &ldquo;start&rdquo;), FAQ keyword rules, authority escalation, and STOP/START confirmations.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setConfig({ ...config, enabled: !config.enabled })}
            className={`px-4 py-2 rounded-full text-xs font-medium transition-all border cursor-pointer ${
              config.enabled
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                : 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20'
            }`}
          >
            {config.enabled ? 'Enabled Globally' : 'Disabled Globally'}
          </button>

          {isDirty && (
            <button
              type="button"
              onClick={handleResetUnsaved}
              className="inline-flex items-center px-3.5 py-2 rounded-full text-xs font-medium bg-black/[0.05] dark:bg-white/[0.08] text-slate-700 dark:text-slate-200 hover:bg-black/[0.09] dark:hover:bg-white/[0.14] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              Revert
            </button>
          )}

          <button
            type="button"
            onClick={handleSave}
            disabled={!isDirty || isSaving}
            className="inline-flex items-center px-4 py-2 rounded-full text-xs font-semibold bg-[#0071E3] hover:bg-[#0077ED] text-white shadow-sm disabled:opacity-45 disabled:cursor-not-allowed transition-all cursor-pointer"
          >
            <Save className="w-3.5 h-3.5 mr-1.5" />
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>

      {/* Optimistic Locking Conflict Banner */}
      {conflictError && (
        <div
          role="alert"
          className="rounded-2xl bg-amber-500/12 border border-amber-500/30 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-800 dark:text-amber-200"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="font-medium">{conflictError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={fetchConfig}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
            >
              Reload Latest
            </button>
            <button
              type="button"
              onClick={() => setConflictError(null)}
              className="px-3 py-1.5 rounded-full text-xs font-medium bg-black/[0.06] dark:bg-white/[0.10] hover:bg-black/[0.1] transition-colors cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Apple Segmented Control */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <SegmentedControl<EditorTab>
          id="auto-reply-tabs"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            {
              value: 'greeting',
              label: 'Greeting & Fallback',
              icon: <MessageCircle className="w-3.5 h-3.5" />,
            },
            {
              value: 'faqs',
              label: 'FAQ Rules',
              icon: <BookOpen className="w-3.5 h-3.5" />,
              badge: config.faqRules.filter((r) => r.enabled).length,
            },
            {
              value: 'escalation',
              label: 'Escalation',
              icon: <ShieldAlert className="w-3.5 h-3.5" />,
            },
            {
              value: 'consent',
              label: 'STOP / START Replies',
              icon: <BellOff className="w-3.5 h-3.5" />,
            },
            {
              value: 'simulator',
              label: 'Live Simulator',
              icon: <FlaskConical className="w-3.5 h-3.5" />,
            },
          ]}
        />
      </div>

      {/* Tab 1: Greeting & Fallback */}
      {activeTab === 'greeting' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className={`${GLASS_CARD} p-6 space-y-5`}>
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-[#0071E3] dark:text-[#0A84FF]" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Welcome Greeting
              </h2>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Trigger Keywords (comma-separated)
              </label>
              <input
                type="text"
                value={greetingTriggersText}
                onChange={(e) => setGreetingTriggersText(e.target.value)}
                placeholder="hi, hello, hey, namaste, good morning"
                className={INPUT_CLASS}
              />
              <p className="text-[11px] text-slate-400">
                When a client sends any of these greetings (or after opting in via START), they receive this welcome template immediately.
              </p>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Greeting Reply Message
              </label>
              <textarea
                rows={6}
                value={config.greetingMessage}
                onChange={(e) => setConfig({ ...config, greetingMessage: e.target.value })}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className={`${GLASS_CARD} p-6 space-y-5`}>
            <div className="flex items-center gap-2.5">
              <MessageCircle className="w-4 h-4 text-slate-500 dark:text-slate-300" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Default Fallback Reply
              </h2>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Fallback Message (when no FAQ or greeting matches)
              </label>
              <textarea
                rows={8}
                value={config.fallbackMessage}
                onChange={(e) => setConfig({ ...config, fallbackMessage: e.target.value })}
                className={INPUT_CLASS}
              />
              <p className="text-[11px] text-slate-400">
                Sent when the client&apos;s inbound message doesn&apos;t match a greeting, FAQ rule, or escalation trigger.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: FAQ Rules */}
      {activeTab === 'faqs' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Rules are evaluated top-to-bottom. First matching enabled rule replies to the client.
            </p>
            <button
              type="button"
              onClick={handleAddFaq}
              className="inline-flex items-center px-4 py-2 rounded-full text-xs font-semibold bg-[#0071E3] hover:bg-[#0077ED] text-white shadow-sm transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4 mr-1.5" />
              Add FAQ Rule
            </button>
          </div>

          {config.faqRules.length === 0 ? (
            <div className={`${GLASS_CARD} p-12 text-center space-y-2`}>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                No FAQ rules configured yet
              </p>
              <p className="text-xs text-slate-400">
                Click &ldquo;Add FAQ Rule&rdquo; to create automated answers for common client questions.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {config.faqRules.map((rule, index) => (
                <div key={rule.id} className={`${GLASS_CARD} p-5 space-y-4`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 flex-1 min-w-[220px]">
                      <span className="text-xs font-semibold text-slate-400 w-6">
                        #{index + 1}
                      </span>
                      <input
                        type="text"
                        value={rule.title}
                        onChange={(e) => handleUpdateFaq(rule.id, { title: e.target.value })}
                        placeholder="FAQ Title"
                        className="flex-1 rounded-xl bg-black/[0.03] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.10] px-3 py-2 text-sm font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0071E3]/40"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleUpdateFaq(rule.id, { enabled: !rule.enabled })}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border cursor-pointer transition-colors ${
                          rule.enabled
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                            : 'bg-slate-500/10 text-slate-500 border-slate-500/20'
                        }`}
                      >
                        {rule.enabled ? 'Active' : 'Muted'}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteFaq(rule.id)}
                        className="p-2 rounded-xl text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title="Delete FAQ rule"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Match Keywords (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={rule.keywords.join(', ')}
                        onChange={(e) =>
                          handleUpdateFaq(rule.id, {
                            keywords: parseCommaTags(e.target.value),
                          })
                        }
                        placeholder="account, kyc, demat"
                        className={INPUT_CLASS}
                      />
                    </div>

                    <div className="lg:col-span-2 space-y-1.5">
                      <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Automated Response
                      </label>
                      <textarea
                        rows={3}
                        value={rule.response}
                        onChange={(e) => handleUpdateFaq(rule.id, { response: e.target.value })}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Escalation */}
      {activeTab === 'escalation' && (
        <div className={`${GLASS_CARD} p-6 space-y-5`}>
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              SEBI Compliance &amp; Authority Escalation
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Max Unescorted Turns Before Escalation
              </label>
              <input
                type="number"
                min={1}
                max={15}
                value={config.maxUnescortedTurns}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    maxUnescortedTurns: Math.max(1, Math.min(15, Number(e.target.value) || 3)),
                  })
                }
                className={INPUT_CLASS}
              />
              <p className="text-[11px] text-slate-400">
                If a client sends this many consecutive messages in 24h without resolution, escalate to authority.
              </p>
            </div>

            <div className="lg:col-span-2 space-y-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Sensitive Escalation Keywords (comma-separated)
              </label>
              <input
                type="text"
                value={escalationKeywordsText}
                onChange={(e) => setEscalationKeywordsText(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Authority Handoff Message
            </label>
            <textarea
              rows={7}
              value={config.escalationMessage}
              onChange={(e) => setConfig({ ...config, escalationMessage: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>
        </div>
      )}

      {/* Tab 4: STOP / START Replies */}
      {activeTab === 'consent' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className={`${GLASS_CARD} p-6 space-y-3`}>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              STOP / Opt-Out Confirmation
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sent once when a client replies STOP, UNSUBSCRIBE, or CANCEL.
            </p>
            <textarea
              rows={5}
              value={config.stopConfirmationMessage}
              onChange={(e) => setConfig({ ...config, stopConfirmationMessage: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>

          <div className={`${GLASS_CARD} p-6 space-y-3`}>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              START / Opt-In Confirmation
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sent once when a client replies START, YES, or SUBSCRIBE.
            </p>
            <textarea
              rows={5}
              value={config.startConfirmationMessage}
              onChange={(e) => setConfig({ ...config, startConfirmationMessage: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>
        </div>
      )}

      {/* Tab 5: Live Simulator */}
      {activeTab === 'simulator' && (
        <div className={`${GLASS_CARD} p-6 space-y-5`}>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Live Auto-Reply Simulator
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Tests against the currently saved configuration on the backend. Save changes first if you edited rules above.
              </p>
            </div>
            {isDirty && (
              <Badge variant="warning">Save changes to test latest edits</Badge>
            )}
          </div>

          <form onSubmit={handleSimulate} className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
            <div className="md:col-span-2 space-y-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Simulated Client Message
              </label>
              <input
                type="text"
                value={simMessage}
                onChange={(e) => setSimMessage(e.target.value)}
                placeholder='Try "hi", "how to open demat account", or "stock tip"'
                className={INPUT_CLASS}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Turn Number
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={simTurnCount}
                onChange={(e) => setSimTurnCount(Math.max(1, Number(e.target.value) || 1))}
                className={INPUT_CLASS}
              />
            </div>

            <button
              type="submit"
              disabled={simRunning}
              className="inline-flex items-center justify-center px-4 py-3 rounded-2xl text-xs font-semibold bg-[#0071E3] hover:bg-[#0077ED] text-white shadow-sm disabled:opacity-50 transition-all cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 mr-1.5" />
              {simRunning ? 'Testing...' : 'Run Test'}
            </button>
          </form>

          {simResult && (
            <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.06] dark:border-white/[0.08] p-5 space-y-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                {simResult.escalated ? (
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                )}
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Matched Rule: {simResult.matchedRule}
                </span>
                <Badge variant={simResult.escalated ? 'warning' : 'success'}>
                  {simResult.escalated ? 'Escalated to Authority' : 'Auto-Replied'}
                </Badge>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                {simResult.replyText || '(Auto-responder is globally disabled — no reply would be sent)'}
              </pre>
            </div>
          )}
        </div>
      )}

    </div>
  );
};
