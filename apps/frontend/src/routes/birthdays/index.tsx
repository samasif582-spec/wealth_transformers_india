import React, { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Cake,
  Power,
  Moon,
  Sun,
  Play,
  Send,
  RefreshCw,
  Clock,
  CheckCircle2,
  Users,
  Sparkles,
  ShieldCheck,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { StatsCard } from '../../components/ui/StatsCard';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { RetryBanner } from '../../components/ui/RetryBanner';
import { toast } from '../../components/ui/useToast';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { getCachedValueSync, setCachedValue } from '../messages/chat-cache';

interface BirthdayClient {
  id: string;
  fullName: string;
  whatsappNumber: string;
  categoryTier: string;
  communicationConsent: string;
  dateOfBirth: string;
  sentToday: boolean;
  sentStatus: string | null;
  sentAt: string | null;
}

interface BirthdayTemplate {
  id: string;
  name: string;
  category: string;
  language: string;
  body: string;
}

interface N8nLog {
  id: string;
  timestamp: string;
  action: 'WAKE' | 'PARSE' | 'DISPATCH' | 'SLEEP' | 'CYCLE';
  status: 'SUCCESS' | 'WARNING' | 'ERROR';
  details: string;
}

interface N8nStatus {
  serverStatus: 'SLEEPING' | 'WAKING' | 'RUNNING' | 'PARSING' | 'STOPPING';
  scheduleTimeIst: string;
  autoSleepAfterRun: boolean;
  enabled: boolean;
  lastWakeAt: string | null;
  lastSleepAt: string | null;
  lastRunDateIst: string | null;
  lastRunSummary: string | null;
  todayIst: string;
  todayMmDd: string;
  logs: N8nLog[];
}

export const BirthdayWishesPage: React.FC = () => {
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [runningCycle, setRunningCycle] = useState(false);
  const [togglingPower, setTogglingPower] = useState(false);
  const [sendingClientId, setSendingClientId] = useState<string | null>(null);
  const [sendingAll, setSendingAll] = useState(false);
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [autoSleep, setAutoSleep] = useState(true);
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [savingSchedule, setSavingSchedule] = useState(false);

  const {
    data: birthdayData,
    isLoading: loading,
    isFetching,
    isError,
    refetch: fetchBirthdays,
  } = useQuery<any>({
    queryKey: ['birthdays', 'today'],
    staleTime: 60_000,
    gcTime: 10 * 60_000,
    initialData: () => getCachedValueSync<any>('wt:birthdays:today'),
    queryFn: async () => {
      const res = await apiClient.get('/automation/birthdays/today');
      void setCachedValue('wt:birthdays:today', res.data);
      return res.data;
    },
  });

  const clients: BirthdayClient[] = birthdayData?.clients || [];
  const templates: BirthdayTemplate[] = birthdayData?.templates || [];
  const todayIst: string = birthdayData?.todayIst || '';
  const todayMmDd: string = birthdayData?.todayMmDd || '';
  const optedInToday: number = birthdayData?.optedInToday || 0;
  const sentTodayCount: number = birthdayData?.sentTodayCount || 0;
  const n8n: N8nStatus | null = birthdayData?.n8n || null;

  useEffect(() => {
    if (!birthdayData) return;
    if (!selectedTemplateId && birthdayData.templates?.length > 0) {
      setSelectedTemplateId(birthdayData.templates[0].id);
    }
    if (birthdayData.n8n) {
      setScheduleTime(birthdayData.n8n.scheduleTimeIst || '09:00');
      setAutoSleep(Boolean(birthdayData.n8n.autoSleepAfterRun));
      setScheduleEnabled(Boolean(birthdayData.n8n.enabled));
    }
  }, [birthdayData, selectedTemplateId]);

  const handleRunCycle = async () => {
    try {
      setRunningCycle(true);
      const res = await apiClient.post('/automation/n8n/run-cycle', { force: false });
      toast.success('Daily Birthday Cycle Complete', res.data?.message || 'Wake → Parse → Send → Sleep finished');
      await fetchBirthdays();
    } catch (err: any) {
      toast.error('Cycle Failed', err.response?.data?.message || err.message);
    } finally {
      setRunningCycle(false);
    }
  };

  const handleTogglePower = async () => {
    if (!n8n) return;
    try {
      setTogglingPower(true);
      const isSleeping = n8n.serverStatus === 'SLEEPING';
      const res = await apiClient.post(isSleeping ? '/automation/n8n/wake' : '/automation/n8n/sleep');
      toast.info(isSleeping ? 'n8n Server Awake' : 'n8n Server Sleeping', res.data?.message);
      await fetchBirthdays();
    } catch (err: any) {
      toast.error('Power Action Failed', err.response?.data?.message || err.message);
    } finally {
      setTogglingPower(false);
    }
  };

  const handleSendSingle = async (client: BirthdayClient) => {
    try {
      setSendingClientId(client.id);
      const res = await apiClient.post('/automation/birthdays/send', {
        clientIds: [client.id],
        templateId: selectedTemplateId || undefined,
        force: client.sentToday,
      });
      toast.success('Birthday Wish Sent', res.data?.message || `Sent to ${client.fullName}`);
      await fetchBirthdays();
    } catch (err: any) {
      toast.error('Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSendingClientId(null);
    }
  };

  const handleSendAll = async () => {
    try {
      setSendingAll(true);
      const res = await apiClient.post('/automation/birthdays/send', {
        templateId: selectedTemplateId || undefined,
        force: false,
      });
      toast.success('Birthday Wishes Dispatched', res.data?.message);
      await fetchBirthdays();
    } catch (err: any) {
      toast.error('Bulk Send Failed', err.response?.data?.message || err.message);
    } finally {
      setSendingAll(false);
    }
  };

  const handleSaveSchedule = async () => {
    try {
      setSavingSchedule(true);
      await apiClient.patch('/automation/n8n/schedule', {
        scheduleTimeIst: scheduleTime,
        autoSleepAfterRun: autoSleep,
        enabled: scheduleEnabled,
      });
      toast.success('Schedule Updated', `Daily n8n wake set to ${scheduleTime} IST (Auto-Sleep: ${autoSleep ? 'ON' : 'OFF'})`);
      await fetchBirthdays();
    } catch (err: any) {
      toast.error('Schedule Save Failed', err.response?.data?.message || err.message);
    } finally {
      setSavingSchedule(false);
    }
  };

  const columns: Column<BirthdayClient>[] = [
    {
      key: 'fullName',
      header: 'Client',
      render: (c) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{c.fullName}</p>
          <p className="text-xs font-mono text-slate-400">{c.whatsappNumber}</p>
        </div>
      ),
    },
    {
      key: 'dateOfBirth',
      header: 'Birth Date',
      render: (c) => (
        <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
          {new Date(c.dateOfBirth).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          })}
        </span>
      ),
    },
    {
      key: 'categoryTier',
      header: 'Tier',
      render: (c) => <Badge variant={c.categoryTier === 'HNI' ? 'purple' : 'info'}>{c.categoryTier}</Badge>,
    },
    {
      key: 'communicationConsent',
      header: 'Consent',
      render: (c) => (
        <Badge variant={c.communicationConsent === 'OPTED_IN' ? 'success' : 'danger'}>
          {c.communicationConsent}
        </Badge>
      ),
    },
    {
      key: 'sentToday',
      header: 'Today Status',
      render: (c) =>
        c.sentToday ? (
          <Badge variant="success">Sent Today</Badge>
        ) : (
          <Badge variant="warning">Pending</Badge>
        ),
    },
    {
      key: 'id',
      header: 'Action',
      className: 'text-right',
      render: (c) => (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={c.communicationConsent !== 'OPTED_IN' || sendingClientId === c.id}
            onClick={() => handleSendSingle(c)}
            className={`${c.sentToday ? 'apple-btn-secondary' : 'apple-btn-primary'} inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer`}
          >
            <Send className="w-3.5 h-3.5" />
            {sendingClientId === c.id ? 'Sending...' : c.sentToday ? 'Resend' : 'Send Wish'}
          </button>
        </div>
      ),
    },
  ];

  const isSleeping = !n8n || n8n.serverStatus === 'SLEEPING';

  return (
    <ErrorBoundary>
      <div className="space-y-6 max-w-7xl mx-auto">
        {/* Apple HIG Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900 dark:text-white flex items-center gap-2">
                <Cake className="w-6 h-6 text-rose-500" />
                Birthday Wishes
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1 rounded-full border ${
                  isSleeping
                    ? 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25'
                }`}
              >
                {isSleeping ? <Moon className="w-3 h-3" /> : <Sun className="w-3 h-3 animate-pulse" />}
                n8n: {n8n?.serverStatus || 'SLEEPING'}
                {isSleeping ? ' • Cost Saver' : ''}
              </span>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Auto-parses only clients whose Date of Birth matches today ({todayMmDd || '...'} IST). n8n wakes daily, dispatches wishes, and sleeps to save server cost.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void fetchBirthdays()}
              disabled={isFetching}
              className="apple-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleTogglePower}
              disabled={togglingPower}
              className="apple-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Power className="w-3.5 h-3.5" />
              {isSleeping ? 'Wake n8n' : 'Sleep n8n'}
            </button>
            <button
              type="button"
              onClick={handleRunCycle}
              disabled={runningCycle}
              className="apple-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className={`w-3.5 h-3.5 ${runningCycle ? 'animate-pulse' : ''}`} />
              {runningCycle ? 'Running Cycle...' : 'Run Daily Cycle (Wake → Parse → Send → Sleep)'}
            </button>
          </div>
        </div>

        {isError && (
          <RetryBanner
            message={
              birthdayData
                ? 'Could not refresh birthday wishes — showing cached data.'
                : 'Could not load birthday wishes — backend may be restarting.'
            }
            onRetry={() => void fetchBirthdays()}
            isRetrying={isFetching}
          />
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
          <StatsCard
            title="Today's Birthdays"
            value={loading ? '...' : clients.length}
            subtitle={`Date: ${todayIst || '...'} (IST)`}
            icon={<Cake className="w-5 h-5" />}
            color="purple"
          />
          <StatsCard
            title="Eligible Opted-In"
            value={loading ? '...' : optedInToday}
            subtitle="DPDP verified recipients"
            icon={<Users className="w-5 h-5" />}
            color="emerald"
          />
          <StatsCard
            title="Wishes Sent Today"
            value={loading ? '...' : sentTodayCount}
            subtitle="Duplicate-send protected"
            icon={<CheckCircle2 className="w-5 h-5" />}
            color="blue"
          />
          <StatsCard
            title="n8n Auto-Sleep"
            value={autoSleep ? 'Active' : 'Manual'}
            subtitle={`Daily wake: ${scheduleTime} IST`}
            icon={<Moon className="w-5 h-5" />}
            color="amber"
          />
        </div>

        {/* Template Selector + Send All Action Bar */}
        <div className="apple-glass rounded-[22px] p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0">
              <Sparkles className="w-4 h-4 text-amber-500" />
              Approved Birthday Template:
            </div>
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="flex-1 max-w-md px-3.5 py-2 rounded-full text-xs font-medium bg-black/[0.03] dark:bg-white/[0.06] border border-black/[0.06] dark:border-white/[0.08] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
            >
              {templates.length === 0 ? (
                <option value="">No approved birthday/utility templates found</option>
              ) : (
                templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.category} • {t.language})
                  </option>
                ))
              )}
            </select>
          </div>
          <button
            type="button"
            disabled={sendingAll || optedInToday === 0 || !selectedTemplateId}
            onClick={handleSendAll}
            className="apple-btn-primary inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingAll ? 'Dispatching...' : `Send Today's Birthday Wishes (${optedInToday})`}
          </button>
        </div>

        {/* Today's Birthday Clients Table */}
        <DataTable
          columns={columns}
          data={clients}
          loading={loading}
          total={clients.length}
          emptyTitle="No Birthdays Today"
          emptySubtitle={`No active clients have a Date of Birth matching ${todayMmDd || 'today'} (IST). Only matching clients are ever messaged.`}
        />

        {/* n8n Daily Auto-Startup & Auto-Sleep Configuration + Run Logs */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 apple-glass rounded-[22px] p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#0071E3]" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                n8n Cost-Saving Daily Schedule
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Automatically wakes n8n once daily at the scheduled IST time, parses today's birthdays, dispatches wishes, and puts n8n back to sleep.
            </p>

            <div className="space-y-3 pt-1">
              <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-200">
                <span>Daily Auto-Run Enabled</span>
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="w-4 h-4 accent-[#0071E3] cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-200">
                <span>Auto-Sleep n8n After Parsing &amp; Dispatch</span>
                <input
                  type="checkbox"
                  checked={autoSleep}
                  onChange={(e) => setAutoSleep(e.target.checked)}
                  className="w-4 h-4 accent-[#0071E3] cursor-pointer"
                />
              </label>

              <div className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-200">
                <span>Daily Wake Time (IST)</span>
                <input
                  type="time"
                  value={scheduleTime}
                  onChange={(e) => setScheduleTime(e.target.value)}
                  className="px-3 py-1.5 rounded-full bg-black/[0.04] dark:bg-white/[0.08] border border-black/[0.06] dark:border-white/[0.08] text-xs font-mono"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={handleSaveSchedule}
                disabled={savingSchedule}
                className="apple-btn-primary cursor-pointer disabled:opacity-50"
              >
                {savingSchedule ? 'Saving...' : 'Save Schedule'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 apple-glass rounded-[22px] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-500" />
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  n8n Wake / Parse / Sleep Logs
                </h2>
              </div>
              {n8n?.lastRunSummary && (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {n8n.lastRunSummary}
                </span>
              )}
            </div>

            {!n8n?.logs || n8n.logs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                No n8n lifecycle events recorded yet. Click "Run Daily Cycle" or wait for {scheduleTime} IST.
              </div>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {n8n.logs.map((log) => (
                  <div
                    key={log.id}
                    className="p-2.5 rounded-xl bg-black/[0.02] dark:bg-white/[0.04] border border-black/[0.04] dark:border-white/[0.06] flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge
                        variant={
                          log.status === 'SUCCESS'
                            ? 'success'
                            : log.status === 'WARNING'
                            ? 'warning'
                            : 'danger'
                        }
                      >
                        {log.action}
                      </Badge>
                      <span className="text-slate-700 dark:text-slate-200 truncate">{log.details}</span>
                    </div>
                    <span className="text-[10.5px] font-mono text-slate-400 shrink-0">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </ErrorBoundary>
  );
};
