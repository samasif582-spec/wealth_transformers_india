import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Pause,
  Play,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Clock,
  User,
} from 'lucide-react';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { toast } from '../../components/ui/useToast';
import { apiClient } from '../../lib/api-client';

interface RecipientLog {
  id: string;
  clientName: string;
  phone: string;
  category: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'UNDELIVERABLE';
  wamid?: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  errorMessage?: string;
}

interface AuditTimelineItem {
  id: string;
  title: string;
  detail: string;
  actorLabel: string;
  timestamp: string;
  tsMs: number;
  badgeVariant: 'success' | 'info' | 'warning' | 'danger' | 'purple' | 'default';
}

export const CampaignDetailPage: React.FC = () => {
  const { campaignId } = useParams<{ campaignId: string }>();
  const [campaign, setCampaign] = useState<any>(null);
  const [deliveryCounts, setDeliveryCounts] = useState({
    QUEUED: 0,
    SENT: 0,
    DELIVERED: 0,
    READ: 0,
    FAILED: 0,
    UNDELIVERABLE: 0,
  });
  const [loading, setLoading] = useState(true);

  // Paginated Per-Recipient Delivery Progression state
  const [recipients, setRecipients] = useState<RecipientLog[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsStatus, setLogsStatus] = useState<string>('ALL');
  const [logsSearch, setLogsSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(logsSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [logsSearch]);

  useEffect(() => {
    setLogsPage(1);
  }, [logsStatus, debouncedSearch]);

  const fetchCampaignMeta = useCallback(async () => {
    if (!campaignId) return;
    try {
      setLoading(true);
      const res = await apiClient.get(`/campaigns/${campaignId}`);
      const data = res.data;
      setCampaign(data);
      const counts = data.statusCounts ?? data.deliverySummary;
      if (counts) {
        setDeliveryCounts(counts);
      }
    } catch (err: any) {
      toast.error('Query Failed', err.response?.data?.message || err.message || 'Could not fetch campaign details');
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  const fetchCampaignLogs = useCallback(async () => {
    if (!campaignId) return;
    try {
      setLoadingLogs(true);
      const params: Record<string, any> = { page: logsPage, limit: 25 };
      if (logsStatus !== 'ALL') params.status = logsStatus;
      if (debouncedSearch) params.search = debouncedSearch;

      const res = await apiClient.get(`/campaigns/${campaignId}/logs`, { params });
      const payload = res.data;
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      setLogsTotal(payload?.total ?? rows.length);
      setRecipients(
        rows.map((l: any) => ({
          id: l.id,
          clientName: l.client?.fullName || 'Client',
          phone: l.client?.whatsappNumber || 'N/A',
          category: l.client?.categoryTier || 'RETAIL',
          status: l.deliveryStatus,
          wamid: l.metaMessageId || undefined,
          sentAt: l.sentAt ? new Date(l.sentAt).toLocaleTimeString() : undefined,
          deliveredAt: l.deliveredAt ? new Date(l.deliveredAt).toLocaleTimeString() : undefined,
          readAt: l.readAt ? new Date(l.readAt).toLocaleTimeString() : undefined,
          failedAt: l.failedAt ? new Date(l.failedAt).toLocaleTimeString() : undefined,
          errorMessage: l.errorMessage || undefined,
        })),
      );
    } catch (err: any) {
      toast.error('Logs Fetch Error', err.response?.data?.message || err.message);
    } finally {
      setLoadingLogs(false);
    }
  }, [campaignId, logsPage, logsStatus, debouncedSearch]);

  useEffect(() => {
    void fetchCampaignMeta();
  }, [fetchCampaignMeta]);

  useEffect(() => {
    void fetchCampaignLogs();
  }, [fetchCampaignLogs]);

  // Auto-poll every 4 seconds while campaign is EXECUTING
  const isRunning = campaign?.status === 'EXECUTING' || campaign?.status === 'RUNNING';
  useEffect(() => {
    if (!isRunning) return;
    const interval = setInterval(() => {
      if (!document.hidden) {
        void fetchCampaignMeta();
        void fetchCampaignLogs();
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [isRunning, fetchCampaignMeta, fetchCampaignLogs]);

  const handleManualRefresh = () => {
    void fetchCampaignMeta();
    void fetchCampaignLogs();
  };

  const togglePause = async () => {
    if (!campaign) return;
    try {
      if (campaign.status === 'PAUSED') {
        await apiClient.post(`/campaigns/${campaign.id}/resume`);
        toast.success('Campaign Resumed', 'Dispatch resumed for active audience');
      } else {
        await apiClient.post(`/campaigns/${campaign.id}/pause`);
        toast.info('Campaign Paused', 'Dispatch suspended for active audience');
      }
      handleManualRefresh();
    } catch (err: any) {
      toast.error('Action Failed', err.response?.data?.message || err.message);
    }
  };

  const handleExportCsv = async () => {
    if (!campaignId) return;
    try {
      const res = await apiClient.get(`/analytics/campaigns/${campaignId}/export`, {
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `campaign-${campaignId}-delivery-logs.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success('Export Complete', 'Full delivery recipient report downloaded');
    } catch (err: any) {
      toast.error('Export Error', err.response?.data?.message || err.message);
    }
  };

  const totalAudience = campaign?.resolvedRecipientCount || 0;

  // Deduplicated Campaign Audit Log merging stateTransitions + auditLogs
  const auditTimeline = useMemo<AuditTimelineItem[]>(() => {
    const items: AuditTimelineItem[] = [];
    const seenKeys = new Map<string, number>();

    const transitions = Array.isArray(campaign?.stateTransitions) ? campaign.stateTransitions : [];
    for (const t of transitions) {
      const tsMs = new Date(t.transitionedAt).getTime();
      const status = String(t.toStatus || '').toUpperCase();
      const actor = t.actor?.fullName || t.actor?.email || 'System Worker';
      const variantMap: Record<string, AuditTimelineItem['badgeVariant']> = {
        COMPLETED: 'success',
        EXECUTING: 'info',
        APPROVED: 'info',
        PAUSED: 'warning',
        REJECTED: 'danger',
        CANCELLED: 'danger',
      };
      seenKeys.set(status, tsMs);
      items.push({
        id: `tr-${t.id}`,
        title: t.fromStatus ? `${t.fromStatus} → ${t.toStatus}` : `Status: ${t.toStatus}`,
        detail: t.note || 'Campaign state transition recorded',
        actorLabel: actor,
        timestamp: new Date(t.transitionedAt).toLocaleString('en-IN'),
        tsMs,
        badgeVariant: variantMap[status] ?? 'default',
      });
    }

    const logs = Array.isArray(campaign?.auditLogs) ? campaign.auditLogs : [];
    for (const a of logs) {
      const tsMs = new Date(a.createdAt).getTime();
      const afterStatus = String(a.afterState?.status || '').toUpperCase();
      // Deduplicate if a stateTransition for the same status occurred within 5 seconds
      const existingTs = afterStatus ? seenKeys.get(afterStatus) : undefined;
      if (existingTs !== undefined && Math.abs(existingTs - tsMs) <= 5000) {
        continue;
      }
      const actor = a.actor?.fullName || a.actor?.email || 'System';
      const detailParts: string[] = [];
      if (a.afterState?.name) detailParts.push(`Campaign: ${a.afterState.name}`);
      if (a.afterState?.status) detailParts.push(`Status: ${a.afterState.status}`);
      if (a.afterState?.reason) detailParts.push(`Reason: ${a.afterState.reason}`);

      items.push({
        id: `al-${a.id}`,
        title: `${a.actionType} Campaign`,
        detail: detailParts.join(' • ') || 'Audit entry recorded',
        actorLabel: actor,
        timestamp: new Date(a.createdAt).toLocaleString('en-IN'),
        tsMs,
        badgeVariant: a.actionType === 'CREATE' ? 'purple' : a.actionType === 'DELETE' ? 'danger' : 'default',
      });
    }

    return items.sort((a, b) => b.tsMs - a.tsMs);
  }, [campaign]);

  const columns: Column<RecipientLog>[] = [
    {
      key: 'clientName',
      header: 'Recipient',
      render: (r) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{r.clientName}</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 font-mono">{r.phone}</p>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Segment',
      render: (r) => <Badge variant="purple">{r.category}</Badge>,
    },
    {
      key: 'status',
      header: 'Monotonic Status (P3)',
      render: (r) => {
        const variants: Record<string, any> = {
          READ: 'purple',
          DELIVERED: 'success',
          SENT: 'info',
          QUEUED: 'default',
          FAILED: 'danger',
          UNDELIVERABLE: 'danger',
        };
        return <Badge variant={variants[r.status] ?? 'default'}>{r.status}</Badge>;
      },
    },
    {
      key: 'sentAt',
      header: 'Timeline (Lifecycle)',
      render: (r) => (
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          {!r.sentAt && !r.deliveredAt && !r.readAt && !r.failedAt && <span>Queued</span>}
          {r.sentAt && <span>Sent: {r.sentAt}</span>}
          {r.deliveredAt && <span> → Dlv: {r.deliveredAt}</span>}
          {r.readAt && <span className="text-blue-600 dark:text-blue-400 font-semibold"> → Read: {r.readAt}</span>}
          {r.failedAt && (
            <span className="text-rose-500 font-semibold" title={r.errorMessage}>
              {r.sentAt ? ' → ' : ''}Failed: {r.failedAt}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'wamid',
      header: 'Meta WAMID',
      render: (r) => (
        <span className="font-mono text-[11px] text-slate-400 truncate max-w-[160px] block" title={r.wamid || ''}>
          {r.wamid || '—'}
        </span>
      ),
    },
  ];

  const statusBadgeVariant =
    campaign?.status === 'COMPLETED'
      ? 'success'
      : isRunning
        ? 'info'
        : campaign?.status === 'PAUSED'
          ? 'warning'
          : campaign?.status === 'REJECTED' || campaign?.status === 'CANCELLED'
            ? 'danger'
            : 'default';

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div>
        <Link
          to="/campaigns"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 mb-2 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Broadcasts
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{campaign?.name || 'Campaign Report'}</h1>
              <Badge variant={statusBadgeVariant}>
                {campaign?.status || 'LOADING'}
              </Badge>
            </div>
            <p className="text-xs font-mono text-slate-400 dark:text-slate-500 mt-1">ID: {campaignId}</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleManualRefresh}
              disabled={loading || loadingLogs}
              className="p-2 text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              title="Refresh Campaign Report"
            >
              <RefreshCw className={`w-4 h-4 ${loading || loadingLogs ? 'animate-spin' : ''}`} />
            </button>
            {(isRunning || campaign?.status === 'PAUSED') && (
              <button
                onClick={togglePause}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  isRunning
                    ? 'bg-amber-100 hover:bg-amber-200 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                }`}
              >
                {isRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isRunning ? 'Pause Outbound' : 'Resume Outbound'}
              </button>
            )}
            <button
              onClick={handleExportCsv}
              className="flex items-center gap-2 px-4 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-sm font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" /> Export CSV
            </button>
          </div>
        </div>
      </div>

      {/* KPI Funnel Grid */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs text-center">
          <span className="text-xs uppercase font-semibold text-slate-400 dark:text-slate-500">Total Audience (P1)</span>
          <p className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{totalAudience}</p>
          <span className="text-[11px] text-slate-400 dark:text-slate-500">Opted-in verified</span>
        </div>
        <div className="bg-blue-50 dark:bg-blue-950/40 p-4 rounded-xl border border-blue-200 dark:border-blue-900/60 text-center">
          <span className="text-xs uppercase font-semibold text-blue-600 dark:text-blue-400">Dispatched (Sent)</span>
          <p className="text-2xl font-bold text-blue-700 dark:text-blue-200 mt-1">
            {deliveryCounts.SENT + deliveryCounts.DELIVERED + deliveryCounts.READ}
          </p>
          <span className="text-[11px] text-blue-500 dark:text-blue-400">Meta Gateway</span>
        </div>
        <div className="bg-emerald-50 dark:bg-emerald-950/40 p-4 rounded-xl border border-emerald-200 dark:border-emerald-900/60 text-center">
          <span className="text-xs uppercase font-semibold text-emerald-600 dark:text-emerald-400">Delivered</span>
          <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-200 mt-1">
            {deliveryCounts.DELIVERED + deliveryCounts.READ}
          </p>
          <span className="text-[11px] text-emerald-500 dark:text-emerald-400">Device Receipt</span>
        </div>
        <div className="bg-purple-50 dark:bg-purple-950/40 p-4 rounded-xl border border-purple-200 dark:border-purple-900/60 text-center">
          <span className="text-xs uppercase font-semibold text-purple-600 dark:text-purple-400">Read / Opened</span>
          <p className="text-2xl font-bold text-purple-700 dark:text-purple-200 mt-1">{deliveryCounts.READ}</p>
          <span className="text-[11px] text-purple-500 dark:text-purple-400">Blue Ticks</span>
        </div>
        <div className="bg-rose-50 dark:bg-rose-950/40 p-4 rounded-xl border border-rose-200 dark:border-rose-900/60 text-center">
          <span className="text-xs uppercase font-semibold text-rose-600 dark:text-rose-400">Bounced / Failed</span>
          <p className="text-2xl font-bold text-rose-700 dark:text-rose-200 mt-1">
            {deliveryCounts.FAILED + deliveryCounts.UNDELIVERABLE}
          </p>
          <span className="text-[11px] text-rose-500 dark:text-rose-400">Undeliverables</span>
        </div>
      </div>

      {/* Recipient Roster */}
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">Per-Recipient Delivery Progression</h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Property P3: Monotonic status transitions enforced via Meta Webhooks ({logsTotal.toLocaleString()} records)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={logsSearch}
                onChange={(e) => setLogsSearch(e.target.value)}
                placeholder="Search recipient, phone, WAMID..."
                className="pl-8 pr-3 py-1.5 rounded-full text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
              />
            </div>
            <SegmentedControl
              id="campaign-logs-status"
              size="sm"
              value={logsStatus}
              onChange={(v) => setLogsStatus(v)}
              options={[
                { value: 'ALL', label: 'All' },
                { value: 'SENT', label: 'Sent' },
                { value: 'DELIVERED', label: 'Delivered' },
                { value: 'READ', label: 'Read' },
                { value: 'FAILED', label: 'Failed' },
              ]}
            />
          </div>
        </div>
        <DataTable
          columns={columns}
          data={recipients}
          loading={loadingLogs && recipients.length === 0}
          total={logsTotal}
          page={logsPage}
          limit={25}
          onPageChange={setLogsPage}
          emptyTitle="No message logs for this filter"
          emptySubtitle="Message logs appear as recipients are dispatched."
        />
      </div>

      {/* Campaign Audit Log */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-500" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">Campaign Audit Log</h2>
          </div>
          <span className="text-xs text-slate-400 font-mono">{auditTimeline.length} event(s)</span>
        </div>
        {auditTimeline.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">No audit events recorded for this campaign yet.</p>
        ) : (
          <div className="space-y-2.5">
            {auditTimeline.map((item) => (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/50 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Badge variant={item.badgeVariant}>{item.title}</Badge>
                    <span className="text-slate-700 dark:text-slate-200 font-medium">{item.detail}</span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <User className="w-3 h-3" /> {item.actorLabel}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Clock className="w-3 h-3" /> {item.timestamp}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
