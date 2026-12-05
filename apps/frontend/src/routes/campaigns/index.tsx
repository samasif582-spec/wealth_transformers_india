import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Plus,
  Send,
  Eye,
  Pause,
  Play,
  RotateCcw,
  CheckCircle,
  Clock,
  Search,
  Filter,
  RefreshCw,
  X,
  Download,
  Trash2,
  Archive,
  CheckCircle2,
} from 'lucide-react';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { StatsCard } from '../../components/ui/StatsCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Modal } from '../../components/ui/Modal';
import { toast } from '../../components/ui/useToast';
import { useAuthStore } from '../../stores/auth.store';
import { apiClient } from '../../lib/api-client';

export interface CampaignRow {
  id: string;
  name: string;
  campaignType: string;
  status: string;
  resolvedRecipientCount: number;
  scheduledAt?: string | null;
  createdAt: string;
  template?: {
    id: string;
    name: string;
    category: string;
  };
  _count?: {
    recipients: number;
    messageLogs: number;
  };
}

export const CampaignsPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [optedInReach, setOptedInReach] = useState<number>(0);
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const fetchSeqRef = React.useRef(0);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmAction, setConfirmAction] = useState<{
    mode: 'DELETE' | 'BACKUP_DELETE';
    ids: string[];
  } | null>(null);
  const [activeJob, setActiveJob] = useState<{
    jobId: string;
    type: 'EXPORT' | 'DELETE' | 'BACKUP_DELETE';
    status: 'RUNNING' | 'COMPLETED' | 'FAILED';
    percent: number;
    currentStep: string;
    processedCount: number;
    totalCount: number;
    freedRows: number;
    downloadReady: boolean;
    filename: string;
    error?: string;
  } | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const fetchCampaigns = async () => {
    const seq = ++fetchSeqRef.current;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      setLoading(true);
      const params: any = { page, limit: 20 };
      if (debouncedSearch) params.search = debouncedSearch;
      if (typeFilter !== 'ALL') params.type = typeFilter;

      const [campRes, statsRes, pendingRes] = await Promise.allSettled([
        apiClient.get('/campaigns', { params, signal: controller.signal }),
        apiClient.get('/clients/stats', { signal: controller.signal }),
        apiClient.get('/campaigns', {
          params: { status: 'PENDING_APPROVAL', limit: 1 },
          signal: controller.signal,
        }),
      ]);

      if (seq !== fetchSeqRef.current) return;

      if (campRes.status === 'fulfilled') {
        const cData = campRes.value.data;
        const list: CampaignRow[] = Array.isArray(cData) ? cData : cData.data || [];
        setCampaigns(list);
        setTotalCount(cData.total ?? list.length);
      } else if ((campRes.reason as any)?.name !== 'CanceledError' && (campRes.reason as any)?.code !== 'ERR_CANCELED') {
        toast.error(
          'Filter Query Failed',
          (campRes.reason as any)?.response?.data?.message || (campRes.reason as any)?.message || 'Could not load campaigns',
        );
      }

      if (statsRes.status === 'fulfilled') {
        const s = statsRes.value.data;
        setOptedInReach(s.optedIn ?? s.opted_in ?? 0);
      }

      if (pendingRes.status === 'fulfilled') {
        const pData = pendingRes.value.data;
        setPendingApprovalCount(
          pData.total ?? (Array.isArray(pData) ? pData.length : pData.data?.length || 0),
        );
      }
    } catch (err: any) {
      if (err?.name !== 'CanceledError' && err?.code !== 'ERR_CANCELED') {
        toast.error('Query Failed', err.message || 'Could not fetch campaigns');
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, typeFilter]);

  useEffect(() => {
    void fetchCampaigns();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [debouncedSearch, typeFilter, page]);

  // Auto-poll every 5s while any campaign is EXECUTING so status flips to COMPLETED automatically
  useEffect(() => {
    const hasActive = campaigns.some(
      (c) => c.status === 'EXECUTING' || c.status === 'RUNNING' || c.status === 'QUEUED',
    );
    if (!hasActive) return;
    const interval = setInterval(() => {
      if (!document.hidden) {
        void fetchCampaigns();
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [campaigns, debouncedSearch, typeFilter, page]);

  const togglePause = async (campaign: CampaignRow) => {
    try {
      if (campaign.status === 'PAUSED') {
        await apiClient.post(`/campaigns/${campaign.id}/resume`);
        toast.success('Campaign Resumed', `${campaign.name} dispatch resumed`);
      } else {
        await apiClient.post(`/campaigns/${campaign.id}/pause`);
        toast.info('Campaign Paused', `${campaign.name} dispatch paused`);
      }
      fetchCampaigns();
    } catch (err: any) {
      toast.error('Action Failed', err.response?.data?.message || err.message);
    }
  };

  const handleDispatch = async (id: string) => {
    if (dispatchingId === id) return;
    try {
      setDispatchingId(id);
      await apiClient.post(`/campaigns/${id}/send`);
      toast.success('Campaign Dispatched', 'Messages enqueued to BullMQ queue');
      fetchCampaigns();
    } catch (err: any) {
      toast.error('Dispatch Failed', err.response?.data?.message || err.message);
    } finally {
      setDispatchingId(null);
    }
  };

  const downloadJobZip = async (jobId: string, filename?: string) => {
    try {
      setDownloadingZip(true);
      const res = await apiClient.get(`/campaigns/jobs/${jobId}/download`, {
        responseType: 'blob',
      });
      const blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename || 'campaigns-backup.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    } catch (err: any) {
      toast.error('Download Failed', err.response?.data?.message || err.message);
    } finally {
      setDownloadingZip(false);
    }
  };

  const startJob = async (
    mode: 'EXPORT' | 'DELETE' | 'BACKUP_DELETE',
    ids: string[],
  ) => {
    try {
      const endpoint =
        mode === 'EXPORT'
          ? '/campaigns/jobs/export'
          : mode === 'DELETE'
          ? '/campaigns/jobs/delete'
          : '/campaigns/jobs/backup-delete';

      const startRes = await apiClient.post<{ jobId: string }>(endpoint, { ids });
      const jobId = startRes.data.jobId;
      let autoDownloaded = false;

      setActiveJob({
        jobId,
        type: mode,
        status: 'RUNNING',
        percent: 5,
        currentStep: 'Initializing job...',
        processedCount: 0,
        totalCount: ids.length,
        freedRows: 0,
        downloadReady: false,
        filename: 'campaigns-backup.zip',
      });

      const poll = async () => {
        try {
          const stRes = await apiClient.get(`/campaigns/jobs/${jobId}`);
          const job = stRes.data;
          setActiveJob(job);

          if (job.downloadReady && !autoDownloaded) {
            autoDownloaded = true;
            void downloadJobZip(jobId, job.filename);
          }

          if (job.status === 'RUNNING') {
            setTimeout(poll, 300);
          } else {
            if (job.status === 'COMPLETED') {
              setSelectedIds(new Set());
              fetchCampaigns();
            } else if (job.status === 'FAILED') {
              toast.error('Job Failed', job.error || 'Operation failed');
            }
          }
        } catch (err: any) {
          toast.error('Progress Error', err.message);
        }
      };

      setTimeout(poll, 250);
    } catch (err: any) {
      toast.error('Operation Blocked', err.response?.data?.message || err.message);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (campaigns.length > 0 && selectedIds.size === campaigns.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(campaigns.map((c) => c.id)));
    }
  };

  const isActiveCampaignStatus = (status: string) =>
    ['EXECUTING', 'RUNNING', 'SENDING', 'QUEUED'].includes(status);

  const activeCount = campaigns.filter(
    (c) => c.status === 'RUNNING' || c.status === 'EXECUTING' || c.status === 'APPROVED',
  ).length;

  const columns: Column<CampaignRow>[] = [
    {
      key: 'select',
      header: (
        <input
          type="checkbox"
          checked={campaigns.length > 0 && selectedIds.size === campaigns.length}
          onChange={toggleSelectAll}
          className="w-4 h-4 accent-[#0071E3] cursor-pointer"
          title="Select all on page"
        />
      ) as any,
      render: (c) => (
        <input
          type="checkbox"
          checked={selectedIds.has(c.id)}
          onChange={() => toggleSelect(c.id)}
          className="w-4 h-4 accent-[#0071E3] cursor-pointer"
        />
      ),
    },
    {
      key: 'name',
      header: 'Campaign & Template',
      render: (c) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{c.name}</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 font-mono mt-0.5">
            {c.template?.name ? `Template: ${c.template.name}` : `ID: ${c.id.slice(0, 8)}...`}
          </p>
        </div>
      ),
    },
    {
      key: 'campaignType',
      header: 'Classification',
      render: (c) => {
        const variants: Record<string, any> = {
          PROMOTIONAL: 'info',
          FESTIVAL: 'purple',
          BIRTHDAY: 'success',
          ANNOUNCEMENT: 'warning',
          ANNIVERSARY: 'cyan',
          SERVICE_NOTIFICATION: 'default',
        };
        return <Badge variant={variants[c.campaignType] ?? 'default'}>{c.campaignType}</Badge>;
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (c) => {
        const variants: Record<string, any> = {
          EXECUTING: 'info',
          RUNNING: 'info',
          COMPLETED: 'success',
          APPROVED: 'success',
          PENDING_APPROVAL: 'warning',
          PAUSED: 'default',
          DRAFT: 'default',
          REJECTED: 'danger',
          CANCELLED: 'danger',
        };
        return <Badge variant={variants[c.status] ?? 'default'}>{c.status}</Badge>;
      },
    },
    {
      key: 'resolvedRecipientCount',
      header: 'Audience Dispatched (P1)',
      render: (c) => (
        <div>
          <span className="font-semibold text-slate-800 dark:text-slate-200">
            {(c.resolvedRecipientCount || c._count?.recipients || 0).toLocaleString()} clients
          </span>
          <p className="text-[11px] text-slate-400 dark:text-slate-500">Opted-in verified</p>
        </div>
      ),
    },
    {
      key: 'createdAt',
      header: 'Schedule / Date',
      render: (c) => (
        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
          {c.scheduledAt
            ? new Date(c.scheduledAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })
            : new Date(c.createdAt).toLocaleDateString('en-IN')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      className: 'text-right',
      render: (c) => (
        <div className="flex items-center justify-end gap-2">
          {(c.status === 'APPROVED' ||
            (c.status === 'DRAFT' &&
              c.campaignType !== 'PROMOTIONAL' &&
              c.campaignType !== 'FESTIVAL')) && (
            <button
              onClick={() => handleDispatch(c.id)}
              disabled={dispatchingId === c.id}
              className="apple-btn-primary flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              title="Dispatch to Audience"
            >
              <Send className="w-3 h-3" /> {dispatchingId === c.id ? 'Sending...' : 'Send'}
            </button>
          )}
          {c.status === 'PENDING_APPROVAL' && (
            <button
              onClick={() => navigate('/dashboard')}
              className="text-[11px] font-semibold px-3 py-1.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25 hover:bg-amber-500/20 transition-colors cursor-pointer"
              title="Review on Dashboard"
            >
              Awaiting Admin
            </button>
          )}
          {(c.status === 'RUNNING' || c.status === 'EXECUTING' || c.status === 'PAUSED') && (
            <button
              onClick={() => togglePause(c)}
              className="apple-btn-secondary"
              title={c.status === 'PAUSED' ? 'Resume Campaign' : 'Pause Campaign'}
            >
              {c.status === 'PAUSED' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {c.status === 'PAUSED' ? 'Resume' : 'Pause'}
            </button>
          )}
          <button
            onClick={() => navigate(`/campaigns/${c.id}`)}
            className="apple-btn-secondary"
          >
            <Eye className="w-3.5 h-3.5" /> Details
          </button>
          <button
            type="button"
            onClick={() => startJob('EXPORT', [c.id])}
            className="p-2 rounded-full border border-black/[0.08] dark:border-white/[0.1] hover:bg-black/[0.04] dark:hover:bg-white/[0.08] text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
            title="Export ZIP Backup (PDF, Excel, CSV)"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={isActiveCampaignStatus(c.status)}
            onClick={() => setConfirmAction({ mode: 'DELETE', ids: [c.id] })}
            className="p-2 rounded-full border border-rose-500/20 text-rose-500 hover:bg-rose-500/10 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
            title={
              isActiveCampaignStatus(c.status)
                ? 'Cannot delete an active broadcast'
                : 'Delete & cleanup storage'
            }
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Send Broadcast</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Dispatch WhatsApp offers, advisory alerts, and market updates to all clients with SEBI compliance and live status
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={fetchCampaigns}
            disabled={loading}
            className="apple-btn-secondary"
            title="Refresh Campaigns"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <Link
            to="/templates"
            className="apple-btn-secondary flex items-center gap-1.5"
          >
            Templates
          </Link>
          <Link
            to="/campaigns/new"
            className="apple-btn-primary flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" /> New Broadcast
          </Link>
        </div>
      </div>

      {/* KPI Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatsCard
          title="Total Broadcasts"
          value={loading ? '...' : totalCount.toString()}
          subtitle={`${activeCount} executing active`}
          icon={<Send className="w-5 h-5" />}
          color="blue"
        />
        <StatsCard
          title="Target Audience Reach"
          value={loading ? '...' : optedInReach.toLocaleString()}
          change="Opted-in only (P1)"
          changeType="positive"
          icon={<CheckCircle className="w-5 h-5" />}
          color="emerald"
        />
        <StatsCard
          title="Supervisory Approvals"
          value={loading ? '...' : pendingApprovalCount.toString()}
          subtitle="Pending admin review"
          icon={<Clock className="w-5 h-5" />}
          color="amber"
        />
        <StatsCard
          title="SEBI Risk Compliance"
          value={
            loading
              ? '...'
              : campaigns.length === 0
              ? '100.0%'
              : `${(
                  (campaigns.filter(
                    (c) => c.status !== 'REJECTED' && Boolean(c.template?.id),
                  ).length /
                    campaigns.length) *
                  100
                ).toFixed(1)}%`
          }
          subtitle="Verified templates & footers"
          icon={<CheckCircle className="w-5 h-5" />}
          color="purple"
        />
      </div>

      {/* Search & Filter Toolbar */}
      <div className="bg-white/80 dark:bg-[#15171C]/80 backdrop-blur-2xl p-4 rounded-[22px] border border-black/5 dark:border-white/10 shadow-apple-card dark:shadow-apple-card-dark flex flex-col md:flex-row gap-4 items-center justify-between">
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search campaigns by name..."
            className="w-full pl-10 pr-8 py-2 text-sm border border-black/10 dark:border-white/10 rounded-[14px] focus:outline-none focus:ring-2 focus:ring-blue-500/20 bg-black/[0.02] dark:bg-white/[0.04] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setPage(1);
              }}
              className="absolute right-2.5 top-2.5 p-0.5 rounded-full text-slate-400 hover:text-slate-600 cursor-pointer"
              title="Clear search"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="w-full md:w-auto">
          <SegmentedControl
            value={typeFilter}
            onChange={(val) => {
              setTypeFilter(val);
              setPage(1);
            }}
            options={[
              { value: 'ALL', label: 'All' },
              { value: 'PROMOTIONAL', label: 'Promotional' },
              { value: 'FESTIVAL', label: 'Festival' },
              { value: 'BIRTHDAY', label: 'Birthday' },
              { value: 'ANNOUNCEMENT', label: 'Announcement' },
            ]}
          />
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="apple-glass rounded-[20px] px-4 py-3 flex flex-wrap items-center justify-between gap-3 border border-[#0071E3]/25">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-white">
            <span className="px-2.5 py-0.5 rounded-full bg-[#0071E3] text-white">
              {selectedIds.size} selected
            </span>
            <span>Choose a backup or storage cleanup action:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => startJob('EXPORT', Array.from(selectedIds))}
              className="apple-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export ZIP
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmAction({ mode: 'BACKUP_DELETE', ids: Array.from(selectedIds) })
              }
              className="apple-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" /> Backup &amp; Delete
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmAction({ mode: 'DELETE', ids: Array.from(selectedIds) })
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/25 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 cursor-pointer"
              title="Clear selection"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Table */}
      <DataTable
        columns={columns}
        data={campaigns}
        loading={loading}
        total={totalCount}
        page={page}
        limit={20}
        onPageChange={setPage}
        emptyTitle="No campaigns found"
        emptySubtitle="Create your first campaign with verified Meta templates."
      />

      {/* Delete / Backup & Delete Confirmation */}
      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          if (!confirmAction) return;
          const { mode, ids } = confirmAction;
          setConfirmAction(null);
          void startJob(mode, ids);
        }}
        title={
          confirmAction?.mode === 'BACKUP_DELETE'
            ? 'Backup to ZIP & Cleanup Storage'
            : 'Permanently Delete Campaign(s)'
        }
        message={
          confirmAction?.mode === 'BACKUP_DELETE'
            ? `This will first export ${confirmAction.ids.length} campaign(s) (PDF, Excel, CSV, JSON) into a compressed ZIP archive, and then permanently delete their DB logs, recipients, and chat references.`
            : `Permanently delete ${confirmAction?.ids.length || 0} campaign(s) and their MessageLog / recipient records? Active sending/queued campaigns are automatically blocked.`
        }
        confirmLabel={
          confirmAction?.mode === 'BACKUP_DELETE' ? 'Backup & Delete' : 'Delete Permanently'
        }
        variant="danger"
      />

      {/* Real Dynamic Export / Cleanup Progress Modal */}
      <Modal
        isOpen={Boolean(activeJob)}
        onClose={() => {
          if (activeJob?.status !== 'RUNNING') setActiveJob(null);
        }}
        title={
          activeJob?.type === 'EXPORT'
            ? 'Exporting Campaign ZIP Backup'
            : activeJob?.type === 'BACKUP_DELETE'
            ? 'Backup & Storage Cleanup'
            : 'Storage Cleanup Progress'
        }
        description="Live backend progress for archive generation and database cleanup."
        size="md"
      >
        {activeJob && (
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-slate-700 dark:text-slate-200 truncate pr-2">
                  {activeJob.currentStep}
                </span>
                <span className="font-mono text-[#0071E3] dark:text-[#0A84FF] shrink-0">
                  {activeJob.percent}%
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    activeJob.status === 'FAILED'
                      ? 'bg-rose-500'
                      : activeJob.status === 'COMPLETED'
                      ? 'bg-emerald-500'
                      : 'bg-gradient-to-r from-[#0071E3] to-[#00A884]'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, activeJob.percent))}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-2xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.05] dark:border-white/[0.06]">
                <p className="text-slate-400">Campaigns Processed</p>
                <p className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                  {activeJob.processedCount} / {activeJob.totalCount}
                </p>
              </div>
              <div className="p-3 rounded-2xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.05] dark:border-white/[0.06]">
                <p className="text-slate-400">
                  {activeJob.type === 'EXPORT' ? 'Archive Status' : 'DB Rows Cleaned'}
                </p>
                <p className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                  {activeJob.type === 'EXPORT'
                    ? activeJob.downloadReady
                      ? 'Ready'
                      : 'Building...'
                    : activeJob.freedRows.toLocaleString()}
                </p>
              </div>
            </div>

            {activeJob.status === 'COMPLETED' && (
              <div className="flex items-center gap-2 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Operation completed successfully.</span>
              </div>
            )}

            {activeJob.status === 'FAILED' && (
              <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-300">
                {activeJob.error || 'An error occurred during the operation.'}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
              {activeJob.downloadReady && (
                <button
                  type="button"
                  disabled={downloadingZip}
                  onClick={() => downloadJobZip(activeJob.jobId, activeJob.filename)}
                  className="apple-btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingZip ? 'Downloading...' : 'Download ZIP'}
                </button>
              )}
              <button
                type="button"
                disabled={activeJob.status === 'RUNNING'}
                onClick={() => setActiveJob(null)}
                className="apple-btn-secondary cursor-pointer disabled:opacity-40"
              >
                {activeJob.status === 'RUNNING' ? 'Processing...' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
