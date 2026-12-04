import React, { useState, useEffect } from 'react';
import {
  Receipt,
  AlertTriangle,
  CheckCircle2,
  Share2,
  TrendingUp,
  Download,
  IndianRupee,
  RefreshCw,
  Mail,
  ShieldAlert,
  Send,
  Building2,
  FileSpreadsheet,
  HardDrive,
  Database,
  MessageSquare,
} from 'lucide-react';
import { StatsCard } from '../../components/ui/StatsCard';
import { Badge } from '../../components/ui/Badge';
import { toast } from '../../components/ui/useToast';
import { apiClient } from '../../lib/api-client';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

interface BillingUsage {
  billingCycle: string;
  cycleStartDate: string;
  cycleEndDate: string;
  monthlyQuota: number;
  totalMessagesSent: number;
  deliveredMessages: number;
  failedMessages: number;
  quotaUsagePercentage: number;
  isOverLimit: boolean;
  overageMessagesCount: number;
  rates: {
    utilityInr: number;
    marketingInr: number;
    authenticationInr: number;
    serviceInr: number;
    gstRatePercent: number;
  };
  breakdown: {
    utilityCount: number;
    utilityCostInr: number;
    marketingCount: number;
    marketingCostInr: number;
    authenticationCount: number;
    authenticationCostInr: number;
    serviceCount: number;
    serviceCostInr: number;
  };
  customChats?: {
    outboundCount: number;
    inboundCount: number;
    totalCount: number;
  };
  storage?: {
    chatJsonBytes: number;
    mediaBytes: number;
    totalChatDiskBytes: number;
    postgresDbBytes: number;
    storageQuotaBytes: number;
    usagePercentage: number;
    chatFilesCount: number;
    mediaFilesCount: number;
    hostDiskTotalBytes: number;
    hostDiskFreeBytes: number;
  };
  financials: {
    basePackageCostInr: number;
    metaUsageCostExclGstInr?: number;
    extraCostExclGstInr: number;
    extraGstInr: number;
    totalExtraCostInr: number;
    totalNetInvoiceInr: number;
  };
  alerts: string[];
}

interface ExtraCostReport {
  reportId: string;
  generatedAt: string;
  companyName: string;
  billingCycle: string;
  hsnSacCode: string;
  usageSummary: BillingUsage;
  campaignAttributions: Array<{
    campaignId: string | null;
    campaignName: string;
    category: string;
    messageCount: number;
    totalCostInr: number;
  }>;
  overLimitDetails: {
    triggered: boolean;
    excessCount: number;
    estimatedExtraCostInr: number;
    recommendedActions: string[];
  };
}

export const BillingPage: React.FC = () => {
  const [usage, setUsage] = useState<BillingUsage | null>(null);
  const [report, setReport] = useState<ExtraCostReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([
    'finance@wealthtransformers.in',
    'operations@wealthtransformers.in',
  ]);
  const [additionalEmail, setAdditionalEmail] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [sendingShare, setSendingShare] = useState(false);

  const fetchBillingData = async (cycle = selectedMonth) => {
    try {
      setLoading(true);
      const [usageRes, reportRes] = await Promise.allSettled([
        apiClient.get('/billing/usage', { params: { cycle } }),
        apiClient.get('/billing/extra-cost-report', { params: { cycle } }),
      ]);

      if (usageRes.status === 'fulfilled') {
        setUsage(usageRes.value.data);
      }
      if (reportRes.status === 'fulfilled') {
        setReport(reportRes.value.data);
      }
    } catch (err: any) {
      toast.error('Failed to load billing metrics', err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBillingData(selectedMonth);
  }, [selectedMonth]);

  const handleDownloadCsv = () => {
    if (!usage) return;
    const rows = [
      ['Billing Cycle', usage.billingCycle],
      ['Total Outbound Messages', String(usage.totalMessagesSent)],
      ['Delivered', String(usage.deliveredMessages)],
      ['Failed', String(usage.failedMessages)],
      ['Marketing Messages', String(usage.breakdown.marketingCount), `INR ${usage.breakdown.marketingCostInr}`],
      ['Utility Messages', String(usage.breakdown.utilityCount), `INR ${usage.breakdown.utilityCostInr}`],
      ['Authentication Messages', String(usage.breakdown.authenticationCount), `INR ${usage.breakdown.authenticationCostInr}`],
      ['Service / 24h Free Chat', String(usage.breakdown.serviceCount), 'INR 0'],
      ['Meta Usage Excl GST', '', `INR ${usage.financials.extraCostExclGstInr}`],
      [`GST (${usage.rates.gstRatePercent}%)`, '', `INR ${usage.financials.extraGstInr}`],
      ['Total Net Payable', '', `INR ${usage.financials.totalNetInvoiceInr}`],
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `whatsapp-billing-${selectedMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleShareReport = async () => {
    try {
      setSendingShare(true);
      const finalRecipients = [...recipients];
      if (additionalEmail.trim() && !finalRecipients.includes(additionalEmail.trim())) {
        finalRecipients.push(additionalEmail.trim());
      }

      const res = await apiClient.post('/billing/share-report', {
        recipients: finalRecipients,
        customMessage: customNote,
        billingCycle: usage?.billingCycle,
      });

      toast.success(
        'Report Shared Successfully',
        res.data.message || 'Dispatched to internal management.',
      );
      setIsShareModalOpen(false);
      setCustomNote('');
      setAdditionalEmail('');
    } catch (err: any) {
      toast.error('Share Failed', err.response?.data?.message || err.message);
    } finally {
      setSendingShare(false);
    }
  };

  const toggleRecipient = (email: string) => {
    setRecipients((prev) =>
      prev.includes(email) ? prev.filter((e) => e !== email) : [...prev, email],
    );
  };

  if (loading && !usage) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3">
          <RefreshCw className="w-8 h-8 text-emerald-500 animate-spin" />
          <p className="text-sm font-medium text-slate-500">
            Calculating WhatsApp conversation costs & limits...
          </p>
        </div>
      </div>
    );
  }

  const isOver = usage?.isOverLimit ?? false;
  const quotaUsedPct = usage?.quotaUsagePercentage ?? 0;

  return (
    <div className="p-8 space-y-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Bills & WhatsApp Usage
            </h1>
            <Badge variant={isOver ? 'danger' : 'success'}>
              {isOver ? 'Limit Exceeded' : 'Within Quota'}
            </Badge>
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Real-time conversation tier accounting, over-limit extra cost tracking, and internal team reporting.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="px-3 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white"
          />
          <button
            onClick={handleDownloadCsv}
            className="apple-btn-secondary"
            title="Download CSV Billing Report"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
          <button
            onClick={() => fetchBillingData()}
            className="apple-btn-secondary"
          >
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
          <button
            onClick={() => setIsShareModalOpen(true)}
            className="apple-btn-primary"
          >
            <Share2 className="w-4 h-4" />
            Send Report to Internal Team
          </button>
        </div>
      </div>

      {/* Over-Limit / Within Quota Banner */}
      {isOver ? (
        <div className="p-5 rounded-[24px] bg-rose-500/10 border border-rose-500/20 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-[14px] bg-rose-500 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-rose-800 dark:text-rose-200">
                Monthly Conversation Limit Exceeded!
              </h3>
              <p className="text-sm text-rose-700/90 dark:text-rose-300/90 mt-1">
                Your account exceeded the allocated plan quota of{' '}
                <span className="font-semibold">
                  {usage?.monthlyQuota.toLocaleString()} messages
                </span>{' '}
                by{' '}
                <span className="font-semibold underline">
                  {usage?.overageMessagesCount.toLocaleString()} extra messages
                </span>
                . Surcharges are being calculated at WhatsApp Tier rates.
              </p>
              <div className="mt-2 flex items-center gap-4 text-xs font-semibold text-rose-800 dark:text-rose-200">
                <span>Extra Cost: ₹{usage?.financials.extraCostExclGstInr.toLocaleString('en-IN')}</span>
                <span>•</span>
                <span>GST (18%): ₹{usage?.financials.extraGstInr.toLocaleString('en-IN')}</span>
                <span>•</span>
                <span className="underline">Total Extra: ₹{usage?.financials.totalExtraCostInr.toLocaleString('en-IN')}</span>
              </div>
            </div>
          </div>
          <button
            onClick={() => setIsShareModalOpen(true)}
            className="apple-btn-primary shrink-0 self-start md:self-center"
          >
            Notify Internal Team Now
          </button>
        </div>
      ) : (
        <div className="p-5 rounded-[24px] bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-[14px] bg-emerald-500 text-white flex items-center justify-center shadow-sm">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                Pay-As-You-Go Meta Cloud API Billing Active
              </h3>
              <p className="text-xs text-emerald-700/90 dark:text-emerald-400 mt-0.5">
                {usage?.monthlyQuota && usage.monthlyQuota > 0
                  ? `${Math.max(0, usage.monthlyQuota - (usage?.totalMessagesSent || 0)).toLocaleString()} messages remaining in configured threshold (${quotaUsedPct}% used).`
                  : `${usage?.totalMessagesSent?.toLocaleString() || 0} outbound messages tracked this cycle with real Meta category rates.`}
              </p>
            </div>
          </div>
          <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
            Cycle: {usage?.billingCycle}
          </span>
        </div>
      )}

      {/* Quota Progress Bar */}
      <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[26px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-3">
        <div className="flex items-center justify-between text-sm">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            Monthly Quota Utilization
          </span>
          <span className="font-mono font-bold text-slate-900 dark:text-white">
            {usage?.totalMessagesSent.toLocaleString()} / {usage?.monthlyQuota.toLocaleString()} messages ({quotaUsedPct}%)
          </span>
        </div>
        <div className="w-full h-3 rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
          <div
            className={`h-full transition-all duration-500 rounded-full ${
              isOver
                ? 'bg-rose-500 shadow-[0_0_12px_rgba(244,63,94,0.5)]'
                : quotaUsedPct >= 80
                ? 'bg-amber-500 shadow-[0_0_12px_rgba(245,158,11,0.5)]'
                : 'bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,0.5)]'
            }`}
            style={{ width: `${Math.min(100, quotaUsedPct)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>Billing Cycle: {usage?.billingCycle}</span>
          <span>Resets on: 1st of next month</span>
        </div>
      </div>

      {/* Key Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        <StatsCard
          title="Total Outbound Messages"
          value={usage?.totalMessagesSent.toLocaleString() || '0'}
          subtitle={`${usage?.deliveredMessages || 0} delivered, ${usage?.failedMessages || 0} failed`}
          icon={<Send className="w-5 h-5 text-emerald-500" />}
        />
        <StatsCard
          title="Meta Usage (Excl. GST)"
          value={`₹${(usage?.financials.extraCostExclGstInr || 0).toLocaleString('en-IN')}`}
          subtitle="Marketing + Utility + Auth templates"
          icon={<Building2 className="w-5 h-5 text-blue-500" />}
        />
        <StatsCard
          title={`GST (${usage?.rates.gstRatePercent ?? 18}%)`}
          value={`₹${(usage?.financials.extraGstInr || 0).toLocaleString('en-IN')}`}
          subtitle={
            (usage?.financials.basePackageCostInr || 0) > 0
              ? `Base ₹${usage?.financials.basePackageCostInr.toLocaleString('en-IN')} + Tax`
              : 'Tax on Meta Cloud API usage'
          }
          icon={<IndianRupee className="w-5 h-5 text-amber-500" />}
        />
        <StatsCard
          title="Total Net Payable"
          value={`₹${(usage?.financials.totalNetInvoiceInr || 0).toLocaleString('en-IN')}`}
          subtitle="Real-time cycle total (incl. GST)"
          icon={<Receipt className="w-5 h-5 text-purple-500" />}
        />
      </div>

      {/* Conversation Tier Breakdown (All 4 Meta Categories) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[24px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-purple-600 dark:text-purple-400">
              Marketing
            </span>
            <Badge variant="purple">₹{usage?.rates.marketingInr ?? 0}/msg</Badge>
          </div>
          <div>
            <p className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {usage?.breakdown.marketingCount.toLocaleString() || 0}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Offers, Festivals, Broadcasts</p>
          </div>
          <div className="pt-3 border-t border-black/5 dark:border-white/5 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Category Cost</span>
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              ₹{(usage?.breakdown.marketingCostInr ?? 0).toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[24px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              Utility
            </span>
            <Badge variant="info">₹{usage?.rates.utilityInr ?? 0}/msg</Badge>
          </div>
          <div>
            <p className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {usage?.breakdown.utilityCount.toLocaleString() || 0}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Birthdays, Anniversaries, Alerts</p>
          </div>
          <div className="pt-3 border-t border-black/5 dark:border-white/5 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Category Cost</span>
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              ₹{(usage?.breakdown.utilityCostInr ?? 0).toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[24px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
              Authentication
            </span>
            <Badge variant="warning">₹{usage?.rates.authenticationInr ?? 0}/msg</Badge>
          </div>
          <div>
            <p className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {usage?.breakdown.authenticationCount?.toLocaleString() || 0}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">OTPs & Security Verification</p>
          </div>
          <div className="pt-3 border-t border-black/5 dark:border-white/5 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Category Cost</span>
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              ₹{(usage?.breakdown.authenticationCostInr ?? 0).toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[24px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
              Service (24h Window)
            </span>
            <Badge variant="success">FREE (₹0)</Badge>
          </div>
          <div>
            <p className="text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {usage?.breakdown.serviceCount.toLocaleString() || 0}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {usage?.customChats?.outboundCount || 0} out / {usage?.customChats?.inboundCount || 0} in (1-on-1 Chats)
            </p>
          </div>
          <div className="pt-3 border-t border-black/5 dark:border-white/5 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Category Cost</span>
            <span className="font-semibold text-emerald-600 dark:text-emerald-400">
              ₹0 (Free)
            </span>
          </div>
        </div>
      </div>

      {/* Platform & Hosting Storage Utilization */}
      {usage?.storage && (
        <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-6 rounded-[26px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <HardDrive className="w-5 h-5 text-sky-500" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Platform & Hosting Storage Utilization
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Real disk usage across 1-on-1 chat JSON logs, media uploads, PostgreSQL, and host volume.
                </p>
              </div>
            </div>
            <span className="text-xs font-mono font-bold text-slate-800 dark:text-slate-200">
              {formatBytes(usage.storage.totalChatDiskBytes + usage.storage.postgresDbBytes)} / {formatBytes(usage.storage.storageQuotaBytes)} ({usage.storage.usagePercentage}%)
            </span>
          </div>

          <div className="w-full h-2.5 rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full bg-sky-500 rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(1, usage.storage.usagePercentage))}%` }}
            />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-1 text-xs">
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-black/5 dark:border-white/5">
              <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 mb-1">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-500" />
                Chat History Disk
              </div>
              <div className="text-base font-bold text-slate-900 dark:text-white">
                {formatBytes(usage.storage.chatJsonBytes)}
              </div>
              <div className="text-[11px] text-slate-400">{usage.storage.chatFilesCount} client thread(s)</div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-black/5 dark:border-white/5">
              <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 mb-1">
                <FileSpreadsheet className="w-3.5 h-3.5 text-purple-500" />
                Media Uploads Disk
              </div>
              <div className="text-base font-bold text-slate-900 dark:text-white">
                {formatBytes(usage.storage.mediaBytes)}
              </div>
              <div className="text-[11px] text-slate-400">{usage.storage.mediaFilesCount} photo/PDF file(s)</div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-black/5 dark:border-white/5">
              <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 mb-1">
                <Database className="w-3.5 h-3.5 text-blue-500" />
                PostgreSQL DB
              </div>
              <div className="text-base font-bold text-slate-900 dark:text-white">
                {formatBytes(usage.storage.postgresDbBytes)}
              </div>
              <div className="text-[11px] text-slate-400">Clients, templates & logs</div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-900/60 border border-black/5 dark:border-white/5">
              <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 mb-1">
                <HardDrive className="w-3.5 h-3.5 text-amber-500" />
                Host Volume Free
              </div>
              <div className="text-base font-bold text-slate-900 dark:text-white">
                {usage.storage.hostDiskFreeBytes > 0 ? formatBytes(usage.storage.hostDiskFreeBytes) : 'N/A'}
              </div>
              <div className="text-[11px] text-slate-400">
                {usage.storage.hostDiskTotalBytes > 0
                  ? `of ${formatBytes(usage.storage.hostDiskTotalBytes)} total`
                  : 'Container volume'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Campaign Attributions Table */}
      <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl rounded-[28px] border border-black/5 dark:border-white/10 overflow-hidden shadow-apple-card dark:shadow-apple-card-dark">
        <div className="p-5 border-b border-black/5 dark:border-white/5 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Campaign Cost Attribution
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Breakdown of message volume and WhatsApp cost per initiative.
            </p>
          </div>
          <span className="text-xs font-semibold px-2.5 py-1 bg-black/5 dark:bg-white/5 rounded-full text-slate-600 dark:text-slate-300 border border-black/5 dark:border-white/10">
            SAC Code 998413
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 text-xs uppercase font-semibold">
              <tr>
                <th className="px-6 py-3.5">Campaign Name</th>
                <th className="px-6 py-3.5">Category</th>
                <th className="px-6 py-3.5 text-right">Messages</th>
                <th className="px-6 py-3.5 text-right">Estimated Cost (INR)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
              {report?.campaignAttributions && report.campaignAttributions.length > 0 ? (
                report.campaignAttributions.map((c, i) => (
                  <tr key={i} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="px-6 py-4 font-medium text-slate-900 dark:text-white">
                      {c.campaignName}
                    </td>
                    <td className="px-6 py-4">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                          c.category === 'MARKETING'
                            ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'
                            : 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                        }`}
                      >
                        {c.category}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right font-mono font-medium">
                      {c.messageCount.toLocaleString()}
                    </td>
                    <td className="px-6 py-4 text-right font-mono font-bold text-slate-900 dark:text-white">
                      ₹{c.totalCostInr.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-slate-400 dark:text-slate-500 italic">
                    No campaigns dispatched in this cycle yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Share Report Modal */}
      {isShareModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full p-6 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-emerald-500 text-white">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    Send Report to Internal Team
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Transmits consumption and over-limit extra cost breakdown.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsShareModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4 text-sm">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
                  Select Internal Stakeholders
                </label>
                <div className="space-y-2">
                  {['finance@wealthtransformers.in', 'operations@wealthtransformers.in', 'director@wealthtransformers.in'].map((email) => (
                    <label
                      key={email}
                      className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={recipients.includes(email)}
                        onChange={() => toggleRecipient(email)}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 h-4 w-4"
                      />
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {email}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                  Add Additional Email
                </label>
                <input
                  type="email"
                  value={additionalEmail}
                  onChange={(e) => setAdditionalEmail(e.target.value)}
                  placeholder="team.member@wealthtransformers.in"
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                  Custom Notes (Optional)
                </label>
                <textarea
                  value={customNote}
                  onChange={(e) => setCustomNote(e.target.value)}
                  rows={3}
                  placeholder="E.g. Extra festival campaigns generated higher engagement than budgeted. Please review additional invoice allocation."
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden resize-none"
                />
              </div>

              {isOver && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                  <span className="font-bold">Over-Limit Warning:</span> An extra surcharge of ₹{usage?.financials.totalExtraCostInr.toLocaleString('en-IN')} will be highlighted in red on the generated report.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-black/5 dark:border-white/5">
              <button
                onClick={() => setIsShareModalOpen(false)}
                className="apple-btn-secondary"
              >
                Cancel
              </button>
              <button
                onClick={handleShareReport}
                disabled={sendingShare || recipients.length === 0}
                className="apple-btn-primary"
              >
                {sendingShare ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                {sendingShare ? 'Transmitting...' : 'Dispatch Report'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
