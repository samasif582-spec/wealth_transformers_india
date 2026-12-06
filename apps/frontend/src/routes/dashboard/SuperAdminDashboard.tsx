import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Users,
  Database,
  Activity,
  HardDrive,
  ShieldCheck,
  Send,
  AlertCircle,
  Plus,
  Unlock,
  RefreshCw,
  Sliders,
} from 'lucide-react';
import { StatsCard } from '../../components/ui/StatsCard';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { RetryBanner } from '../../components/ui/RetryBanner';
import { toast } from '../../components/ui/useToast';
import { apiClient } from '../../lib/api-client';
import { getCachedValueSync, setCachedValue } from '../messages/chat-cache';

interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  role: string;
  accountStatus?: string;
  lastLoginAt?: string | null;
}

interface SuperAdminCache {
  users: UserRecord[];
  clientStats: { total: number; optedIn: number; optedOut: number };
  healthStatus: any;
}

export const SuperAdminDashboard: React.FC = () => {
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [isHealthRefreshing, setIsHealthRefreshing] = useState(false);
  const [healthOverride, setHealthOverride] = useState<any>(null);
  const [newUser, setNewUser] = useState({ fullName: '', email: '', role: 'Admin', password: '' });
  const [unlockUserId, setUnlockUserId] = useState<string | null>(null);

  const {
    data: dashboardData,
    isLoading: loadingUsers,
    isFetching,
    isError,
    refetch: fetchDashboardData,
  } = useQuery<any>({
    queryKey: ['dashboard', 'superadmin'],
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    initialData: () => getCachedValueSync<any>('wt:dashboard:super'),
    queryFn: async () => {
      const [usersRes, statsRes, healthRes, billingRes, settingsRes] = await Promise.all([
        apiClient.get('/users'),
        apiClient.get('/clients/stats'),
        apiClient.get('/health'),
        apiClient.get('/billing/usage').catch(() => ({ data: null })),
        apiClient.get('/settings').catch(() => ({ data: [] })),
      ]);
      const uData = usersRes.data;
      const s = statsRes.data || {};
      const payload = {
        users: Array.isArray(uData) ? uData : uData?.data || [],
        clientStats: {
          total: s.total || 0,
          optedIn: s.opted_in || s.optedIn || 0,
          optedOut: s.opted_out || s.optedOut || 0,
        },
        healthStatus: healthRes.data,
        billingUsage: billingRes.data,
        settings: Array.isArray(settingsRes.data) ? settingsRes.data : [],
      };
      setHealthOverride(null);
      void setCachedValue('wt:dashboard:super', payload);
      return payload;
    },
  });

  const users = dashboardData?.users ?? [];
  const clientStats = dashboardData?.clientStats ?? { total: 0, optedIn: 0, optedOut: 0 };
  const healthStatus = healthOverride ?? dashboardData?.healthStatus ?? null;
  const setHealthStatus = (v: any) => setHealthOverride(v);
  const billingUsage = dashboardData?.billingUsage ?? null;
  const settingsList: Array<{ key: string; value: any }> = dashboardData?.settings ?? [];
  const metaPricing = settingsList.find((s) => s.key === 'meta_pricing')?.value;
  const gstVal = settingsList.find((s) => s.key === 'gst_rate')?.value;
  const gstPct = typeof gstVal === 'number' ? (gstVal <= 1 ? Math.round(gstVal * 100) : gstVal) : 18;
  const mktRate = Array.isArray(metaPricing)
    ? (metaPricing.find((p: any) => p.category?.toUpperCase() === 'MARKETING')?.rate_inr ?? 0.7854)
    : 0.7854;
  const utilRate = Array.isArray(metaPricing)
    ? (metaPricing.find((p: any) => p.category?.toUpperCase() === 'UTILITY')?.rate_inr ?? 0.1258)
    : 0.1258;
  const storageUsedGb = billingUsage?.storage?.usedBytes
    ? (billingUsage.storage.usedBytes / (1024 * 1024 * 1024)).toFixed(2)
    : '0.00';
  const storageQuotaGb = billingUsage?.storage?.quotaBytes
    ? (billingUsage.storage.quotaBytes / (1024 * 1024 * 1024)).toFixed(1)
    : '1.0';
  const storagePct = billingUsage?.storage?.usedPercentage != null
    ? Number(billingUsage.storage.usedPercentage).toFixed(1)
    : '0.0';

  const handleRefreshHealth = async () => {
    setIsHealthRefreshing(true);
    try {
      const res = await apiClient.get('/health');
      setHealthStatus(res.data);
      toast.success('System Status Verified', `Cluster ${res.data.status} (DB Latency: ${res.data.database?.latency_ms ?? 1}ms)`);
    } catch (err: any) {
      toast.error('Health Check Failed', err?.response?.data?.message || err?.message || 'Backend health probe unreachable');
    } finally {
      setIsHealthRefreshing(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUser.email || !newUser.fullName || !newUser.password) return;

    try {
      await apiClient.post('/users', {
        email: newUser.email,
        fullName: newUser.fullName,
        role: newUser.role,
        password: newUser.password,
      });

      toast.success('User Provisioned in Database', `${newUser.fullName} can now sign in as ${newUser.role}`);
      setIsInviteModalOpen(false);
      setNewUser({ fullName: '', email: '', role: 'Admin', password: '' });
      fetchDashboardData();
    } catch (err: any) {
      toast.error('Provisioning Error', err.response?.data?.message || 'Could not create user');
    }
  };

  const handleUnlockConfirm = async () => {
    if (!unlockUserId) return;
    try {
      await apiClient.post(`/users/${unlockUserId}/unlock`);
      toast.success('Account Unlocked', 'User lockout counter cleared in Redis');
      fetchDashboardData();
    } catch (err: any) {
      toast.error('Unlock Failed', err.response?.data?.message || 'Error unlocking account');
    } finally {
      setUnlockUserId(null);
    }
  };

  const userColumns: Column<UserRecord>[] = [
    {
      key: 'fullName',
      header: 'Full Name',
      render: (u) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{u.fullName}</p>
          <p className="text-xs text-slate-400 dark:text-slate-500">{u.email}</p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role Tier',
      render: (u) => {
        const variants: Record<string, any> = {
          Super_Admin: 'purple',
          Admin: 'info',
        };
        return <Badge variant={variants[u.role] ?? 'default'}>{u.role}</Badge>;
      },
    },
    {
      key: 'status',
      header: 'Account Status',
      render: (u) => (
        <Badge variant={u.accountStatus === 'ACTIVE' ? 'success' : 'danger'}>
          {u.accountStatus || 'ACTIVE'}
        </Badge>
      ),
    },
    {
      key: 'lastLoginAt',
      header: 'Last Seen',
      render: (u) => (
        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
          {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'Never'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (u) => (
        <div className="flex items-center gap-2">
          {u.accountStatus === 'LOCKED' && (
            <button
              onClick={() => setUnlockUserId(u.id)}
              className="px-2 py-1 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900/50 rounded text-xs font-medium flex items-center gap-1 transition-colors"
            >
              <Unlock className="w-3 h-3" /> Unlock
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-8">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white -tracking-[0.025em]">Platform Command Center</h1>
            <Badge variant="purple">Super_Admin</Badge>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Global system governance, tenant quotas, SEBI compliance & microservice infrastructure
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleRefreshHealth}
            disabled={isHealthRefreshing}
            className="apple-btn-secondary flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isHealthRefreshing ? 'animate-spin text-apple-blue' : ''}`} />
            Check Health
          </button>
          <button
            onClick={() => setIsInviteModalOpen(true)}
            className="apple-btn-primary flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add System User
          </button>
        </div>
      </div>

      {isError && (
        <RetryBanner
          message={
            dashboardData
              ? 'Could not refresh cluster metrics — showing cached data.'
              : 'Could not load cluster metrics — backend may be restarting.'
          }
          onRetry={() => void fetchDashboardData()}
          isRetrying={isFetching}
        />
      )}

      {/* Infrastructure Node Health Cards (Real Database Probes - Activity Monitor) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white/75 dark:bg-[#181A20]/75 backdrop-blur-2xl p-4 rounded-[20px] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.4)] flex items-center justify-between">
          <div>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">PostgreSQL Cluster</p>
            <div className="flex items-center gap-2 mt-1">
              <span className={`w-2 h-2 rounded-full ${healthStatus?.database?.status === 'ok' ? 'bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.7)]' : 'bg-rose-500'}`}></span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {healthStatus?.database?.status === 'ok' ? `ONLINE (${healthStatus.database.latency_ms ?? 1}ms)` : healthStatus ? 'OFFLINE' : 'CHECKING'}
              </span>
            </div>
          </div>
          <Database className="w-5 h-5 text-emerald-600 dark:text-emerald-400 opacity-80" />
        </div>

        <div className="bg-white/75 dark:bg-[#181A20]/75 backdrop-blur-2xl p-4 rounded-[20px] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.4)] flex items-center justify-between">
          <div>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Redis BullMQ Cache</p>
            <div className="flex items-center gap-2 mt-1">
              <span className={`w-2 h-2 rounded-full ${healthStatus?.redis?.status === 'ok' ? 'bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.7)]' : 'bg-rose-500'}`}></span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {healthStatus?.redis?.status === 'ok' ? 'ONLINE' : healthStatus ? 'OFFLINE' : 'CHECKING'}
              </span>
            </div>
          </div>
          <Activity className="w-5 h-5 text-emerald-600 dark:text-emerald-400 opacity-80" />
        </div>

        <div className="bg-white/75 dark:bg-[#181A20]/75 backdrop-blur-2xl p-4 rounded-[20px] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.4)] flex items-center justify-between">
          <div>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">n8n Automation Engine</p>
            <div className="flex items-center gap-2 mt-1">
              <span className={`w-2 h-2 rounded-full ${healthStatus?.n8nConfigured ? 'bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.7)]' : 'bg-amber-500'}`}></span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {healthStatus?.n8nConfigured ? 'CONFIGURED' : 'IN-PROCESS'}
              </span>
            </div>
          </div>
          <Sliders className="w-5 h-5 text-purple-600 dark:text-purple-400 opacity-80" />
        </div>

        <div className="bg-white/75 dark:bg-[#181A20]/75 backdrop-blur-2xl p-4 rounded-[20px] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.4)] flex items-center justify-between">
          <div>
            <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Meta Cloud WABA</p>
            <div className="flex items-center gap-2 mt-1">
              <span className={`w-2 h-2 rounded-full ${healthStatus?.status === 'healthy' ? 'bg-apple-blue animate-pulse shadow-[0_0_6px_rgba(0,113,227,0.7)]' : 'bg-amber-500'}`}></span>
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                {healthStatus?.dispatchMode ? `${String(healthStatus.dispatchMode).toUpperCase()} MODE` : 'CONNECTED'}
              </span>
            </div>
          </div>
          <ShieldCheck className="w-5 h-5 text-apple-blue dark:text-apple-blue-dark opacity-80" />
        </div>
      </div>

      {/* KPI Stats Grid (Real Data) */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatsCard
          title="Active System Users"
          value={users.length}
          subtitle="Seeded & managed accounts"
          icon={<Users className="w-5 h-5" />}
          color="purple"
        />
        <StatsCard
          title="Total Clients in Registry"
          value={clientStats.total}
          change={`${clientStats.optedIn} Opted-In`}
          changeType="positive"
          icon={<ShieldCheck className="w-5 h-5" />}
          color="emerald"
        />
        <StatsCard
          title="Opt-Out DPDP Ratio"
          value={clientStats.optedOut}
          subtitle="Strictly suppressed (P1)"
          changeType="neutral"
          icon={<Send className="w-5 h-5" />}
          color="blue"
        />
        <StatsCard
          title="Asset & Disk Storage"
          value={`${storageUsedGb} GB`}
          subtitle={`Limit: ${storageQuotaGb} GB (${storagePct}%)`}
          icon={<HardDrive className="w-5 h-5" />}
          color="amber"
        />
      </div>

      {/* Meta Cost Estimator with Configured GST - Apple Card Aesthetic */}
      <div className="bg-gradient-to-br from-slate-900/90 via-indigo-950/80 to-slate-900/90 backdrop-blur-2xl text-white rounded-[24px] p-6 shadow-md border border-white/10">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <span className="text-[10.5px] uppercase font-semibold text-indigo-400 tracking-wider">
              SEBI Statutory & Meta Pricing Engine
            </span>
            <h3 className="text-base font-bold mt-1 -tracking-[0.02em]">Conversation Rate Cards (With Mandatory {gstPct}% GST)</h3>
            <p className="text-xs text-slate-300 mt-1 max-w-xl">
              Per-message tariffs calibrated according to Meta Cloud API India rates with automatic GST calculations for financial compliance.
            </p>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <div className="bg-white/10 px-4 py-3 rounded-2xl border border-white/10 backdrop-blur-md">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-semibold">Marketing Rate</span>
              <span className="text-lg font-bold text-white">₹{mktRate.toFixed(4)}</span>
              <span className="text-[10.5px] text-emerald-400 block font-medium">+ ₹{(mktRate * (gstPct / 100)).toFixed(4)} GST ({gstPct}%)</span>
            </div>
            <div className="bg-white/10 px-4 py-3 rounded-2xl border border-white/10 backdrop-blur-md">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block font-semibold">Utility / OTP Rate</span>
              <span className="text-lg font-bold text-white">₹{utilRate.toFixed(4)}</span>
              <span className="text-[10.5px] text-emerald-400 block font-medium">+ ₹{(utilRate * (gstPct / 100)).toFixed(4)} GST ({gstPct}%)</span>
            </div>
          </div>
        </div>
      </div>

      {/* RBAC User Directory (Real Data Table) */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">User Access Control & Session Directory</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">Auto-lock after 5 invalid attempts • RS256 token rotation</span>
        </div>
        <DataTable
          columns={userColumns}
          data={users}
          loading={loadingUsers}
          total={users.length}
          limit={10}
          page={1}
        />
      </div>

      {/* Invite User Modal */}
      <Modal
        isOpen={isInviteModalOpen}
        onClose={() => setIsInviteModalOpen(false)}
        title="Provision Platform User"
        description="Create an authenticated role with granular system permissions in the PostgreSQL database."
      >
        <form onSubmit={handleCreateUser} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              Full Legal Name *
            </label>
            <input
              type="text"
              required
              value={newUser.fullName}
              onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="e.g. Ramesh Chandra"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              Corporate Email Address *
            </label>
            <input
              type="email"
              required
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="user@wealthtransformers.in"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              Role Authority Level *
            </label>
            <select
              value={newUser.role}
              onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="Admin">Admin (Campaign Approvals, Templates, Clients & Operations)</option>
              <option value="Super_Admin">Super Admin (Full Governance, Billing & Security)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              Temporary Password *
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newUser.password}
              onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="Minimum 8 characters"
            />
          </div>
          <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setIsInviteModalOpen(false)}
              className="apple-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="apple-btn-primary"
            >
              Issue Access Credentials
            </button>
          </div>
        </form>
      </Modal>

      {/* Unlock Dialog */}
      <ConfirmDialog
        isOpen={Boolean(unlockUserId)}
        onClose={() => setUnlockUserId(null)}
        onConfirm={handleUnlockConfirm}
        title="Unlock User Account"
        message="This will reset the Redis failed login attempt counter and restore account login privileges."
        confirmLabel="Unlock User"
        variant="warning"
      />
    </div>
  );
};
