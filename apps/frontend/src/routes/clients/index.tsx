import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import {
  Upload,
  Plus,
  Search,
  ShieldCheck,
  ShieldAlert,
  Trash2,
  Edit,
  Eye,
  Filter,
  RefreshCw,
  Gift,
} from 'lucide-react';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { RetryBanner } from '../../components/ui/RetryBanner';
import { toast } from '../../components/ui/useToast';
import { useAuthStore } from '../../stores/auth.store';
import { apiClient } from '../../lib/api-client';
import { getCachedValueSync, setCachedValue } from '../messages/chat-cache';

export interface ClientRecord {
  id: string;
  fullName: string;
  whatsappNumber: string;
  email?: string | null;
  categoryTier: 'RETAIL' | 'HNI' | 'CORPORATE' | 'PROSPECT';
  communicationConsent: 'OPTED_IN' | 'OPTED_OUT' | 'PENDING';
  preferredLanguage: string;
  dateOfBirth?: string | null;
  createdAt: string;
}

export const ClientsPage: React.FC = () => {
  const { user } = useAuthStore();
  const [page, setPage] = useState<number>(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [consentFilter, setConsentFilter] = useState<string>('ALL');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [eraseTarget, setEraseTarget] = useState<ClientRecord | null>(null);
  const [optOutTarget, setOptOutTarget] = useState<ClientRecord | null>(null);
  const [isUpdatingConsent, setIsUpdatingConsent] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    try {
      setIsBulkDeleting(true);
      const res = await apiClient.post<{ deleted: number }>('/clients/bulk-delete', {
        ids: selectedIds,
      });
      toast.success('Clients Deleted', `${res.data?.deleted ?? selectedIds.length} clients removed.`);
      setSelectedIds([]);
      setIsBulkDeleteOpen(false);
      fetchClients();
    } catch (err: any) {
      toast.error('Bulk Delete Failed', err.response?.data?.message || err.message);
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const [newClient, setNewClient] = useState({
    fullName: '',
    phone: '+91',
    email: '',
    categoryTier: 'RETAIL' as const,
    preferredLanguage: 'hi',
    dateOfBirth: '',
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setSelectedIds([]);
  }, [debouncedSearch, categoryFilter, consentFilter]);

  const isDefaultView = page === 1 && !debouncedSearch && categoryFilter === 'ALL' && consentFilter === 'ALL';

  const {
    data: clientsPayload,
    isLoading: loading,
    isFetching,
    isError,
    refetch: fetchClients,
  } = useQuery<{ data: ClientRecord[]; total: number }>({
    queryKey: ['clients', { page, search: debouncedSearch, categoryFilter, consentFilter }],
    staleTime: 60_000,
    gcTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    initialData: () =>
      isDefaultView
        ? getCachedValueSync<{ data: ClientRecord[]; total: number }>('wt:clients:p1')
        : undefined,
    queryFn: async () => {
      const params: any = { page, limit: 25 };
      if (debouncedSearch) params.q = debouncedSearch;
      if (categoryFilter !== 'ALL') params.categoryTier = categoryFilter;
      if (consentFilter !== 'ALL') params.communicationConsent = consentFilter;

      const res = await apiClient.get('/clients', { params });
      const cData = res.data;
      const list: ClientRecord[] = Array.isArray(cData) ? cData : cData.data || [];
      const payload = { data: list, total: cData.total ?? list.length };
      if (isDefaultView) {
        void setCachedValue('wt:clients:p1', payload);
      }
      return payload;
    },
  });

  const clients = clientsPayload?.data ?? [];
  const totalCount = clientsPayload?.total ?? clients.length;
  const allSelected = clients.length > 0 && clients.every((c) => selectedIds.includes(c.id));
  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(clients.map((c) => c.id));
    }
  };

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClient.fullName || !newClient.phone) return;

    // Validate E.164 phone
    const cleanPhone = newClient.phone.replace(/\s+/g, '');
    if (!/^\+[1-9]\d{9,14}$/.test(cleanPhone)) {
      toast.error('Invalid Phone', 'Phone number must follow international E.164 format (+91XXXXXXXXXX)');
      return;
    }

    try {
      setIsSubmitting(true);
      await apiClient.post('/clients', {
        fullName: newClient.fullName,
        whatsappNumber: cleanPhone,
        email: newClient.email || undefined,
        categoryTier: newClient.categoryTier,
        preferredLanguage: newClient.preferredLanguage,
        communicationConsent: 'OPTED_IN',
        dateOfBirth: newClient.dateOfBirth ? new Date(newClient.dateOfBirth).toISOString() : undefined,
      });

      toast.success('Client Registered', `${newClient.fullName} registered with verified OPTED_IN consent`);
      setIsAddModalOpen(false);
      setNewClient({
        fullName: '',
        phone: '+91',
        email: '',
        categoryTier: 'RETAIL',
        preferredLanguage: 'hi',
        dateOfBirth: '',
      });
      fetchClients();
    } catch (err: any) {
      toast.error('Enrollment Failed', err.response?.data?.message || err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const executeToggleConsent = async (client: ClientRecord) => {
    try {
      setIsUpdatingConsent(true);
      if (client.communicationConsent === 'OPTED_IN') {
        await apiClient.post('/consent/opt-out', {
          clientId: client.id,
          reason: 'Manual opt-out by operator',
          source: 'MANUAL_ENTRY',
        });
        toast.info('Consent Revoked', `${client.fullName} opted out (excluded from future broadcasts)`);
      } else {
        await apiClient.post('/consent/opt-in', {
          clientId: client.id,
          reason: 'Explicit client consent recorded',
          source: 'MANUAL_ENTRY',
        });
        toast.success('Consent Granted', `${client.fullName} opted in to WhatsApp communications`);
      }
      setOptOutTarget(null);
      fetchClients();
    } catch (err: any) {
      toast.error('Consent Update Error', err.response?.data?.message || err.message);
    } finally {
      setIsUpdatingConsent(false);
    }
  };

  const handleToggleConsent = (client: ClientRecord) => {
    if (client.communicationConsent === 'OPTED_IN') {
      setOptOutTarget(client);
      return;
    }
    void executeToggleConsent(client);
  };

  const handleEraseClient = async () => {
    if (!eraseTarget) return;
    try {
      await apiClient.post(`/clients/${eraseTarget.id}/erasure`, {
        confirmed: true,
        reason: 'DPDP Act 2023 Right-to-Erasure requested by customer',
      });
      toast.success('DPDP Erasure Completed', `Client ${eraseTarget.fullName} irreversibly pseudonymized and logs redacted`);
      setEraseTarget(null);
      fetchClients();
    } catch (err: any) {
      toast.error('Erasure Failed', err.response?.data?.message || err.message);
    }
  };

  const columns: Column<ClientRecord>[] = [
    {
      key: 'select',
      header: '',
      className: 'w-10',
      render: (c) => (
        <input
          type="checkbox"
          checked={selectedIds.includes(c.id)}
          onChange={() => toggleSelectOne(c.id)}
          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 cursor-pointer"
          aria-label={`Select ${c.fullName}`}
        />
      ),
    },
    {
      key: 'fullName',
      header: 'Client Identity',
      render: (c) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-white">{c.fullName}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">{c.whatsappNumber}</p>
          {c.email && <p className="text-[11px] text-slate-400 dark:text-slate-500">{c.email}</p>}
        </div>
      ),
    },
    {
      key: 'categoryTier',
      header: 'Category Tier',
      render: (c) => {
        const variants: Record<string, any> = {
          HNI: 'purple',
          CORPORATE: 'info',
          RETAIL: 'success',
          PROSPECT: 'default',
        };
        return <Badge variant={variants[c.categoryTier] ?? 'default'}>{c.categoryTier}</Badge>;
      },
    },
    {
      key: 'communicationConsent',
      header: 'Consent (DPDP P1)',
      render: (c) => {
        const isOptedIn = c.communicationConsent === 'OPTED_IN';
        const isOptedOut = c.communicationConsent === 'OPTED_OUT';
        return (
          <Badge variant={isOptedIn ? 'success' : isOptedOut ? 'danger' : 'warning'}>
            {c.communicationConsent}
          </Badge>
        );
      },
    },
    {
      key: 'preferredLanguage',
      header: 'Locale / DOB',
      render: (c) => {
        const dobFormatted = c.dateOfBirth
          ? new Date(c.dateOfBirth).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: 'numeric' })
          : null;
        return (
          <div>
            <span className="text-xs uppercase font-bold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
              {c.preferredLanguage}
            </span>
            {dobFormatted && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1">
                <Gift className="w-3 h-3 text-pink-500" /> {dobFormatted}
              </p>
            )}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      className: 'text-right',
      render: (c) => {
        const isErased = c.fullName.startsWith('ERASED_');
        return (
          <div className="flex items-center justify-end gap-2">
            {!isErased && (
              <>
                <button
                  onClick={() => handleToggleConsent(c)}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all active:scale-[0.98] cursor-pointer ${c.communicationConsent === 'OPTED_IN'
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 border border-rose-500/20'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/20'
                    }`}
                >
                  {c.communicationConsent === 'OPTED_IN' ? 'Opt-Out' : 'Opt-In'}
                </button>
                {(user?.role === 'Super_Admin' || user?.role === 'Admin') && (
                  <button
                    onClick={() => setEraseTarget(c)}
                    className="p-1.5 text-slate-400 hover:text-rose-500 rounded-full hover:bg-rose-500/10 transition-colors cursor-pointer"
                    title="DPDP Right-to-Erasure (Anonymize PII)"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white -tracking-[0.025em]">Client Directory & DPDP Consent</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Maintain verified customer registry, communication consent history and automated greeting metadata
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => void fetchClients()}
            disabled={isFetching}
            className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-full hover:bg-black/[0.04] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            title="Refresh Directory"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={toggleSelectAll}
            className="apple-btn-secondary"
            title="Select or deselect all clients on this page"
          >
            {allSelected ? 'Deselect All' : 'Select All'}
          </button>
          {selectedIds.length > 0 && (
            <button
              onClick={() => setIsBulkDeleteOpen(true)}
              className="px-3.5 py-2 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Selected ({selectedIds.length})
            </button>
          )}
          <Link
            to="/clients/import"
            className="apple-btn-secondary flex items-center gap-2"
          >
            <Upload className="w-3.5 h-3.5" /> Import CSV
          </Link>
          <button
            onClick={() => setIsAddModalOpen(true)}
            className="apple-btn-primary flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Add Client
          </button>
        </div>
      </div>

      {/* Filter / Search Bar - Apple Glass Bar */}
      <div className="bg-white/75 dark:bg-[#181A20]/75 backdrop-blur-2xl p-3.5 rounded-[22px] border border-black/[0.06] dark:border-white/[0.08] shadow-[0_4px_24px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.4)] flex flex-col lg:flex-row gap-3 items-center justify-between">
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by client name, mobile (+91...) or email..."
            className="w-full pl-10 pr-4 py-2 text-xs border border-black/[0.08] dark:border-white/[0.1] rounded-xl focus:outline-none focus:ring-4 focus:ring-apple-blue/20 bg-black/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 transition-all"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <SegmentedControl
            id="client-category-filter"
            size="sm"
            value={categoryFilter}
            onChange={(val) => setCategoryFilter(val)}
            options={[
              { value: 'ALL', label: 'All' },
              { value: 'HNI', label: 'HNI' },
              { value: 'RETAIL', label: 'Retail' },
              { value: 'CORPORATE', label: 'Corporate' },
              { value: 'PROSPECT', label: 'Prospect' },
            ]}
          />
          <SegmentedControl
            id="client-consent-filter"
            size="sm"
            value={consentFilter}
            onChange={(val) => setConsentFilter(val)}
            options={[
              { value: 'ALL', label: 'All Consents' },
              { value: 'OPTED_IN', label: 'Opted-In' },
              { value: 'OPTED_OUT', label: 'Opted-Out' },
              { value: 'PENDING', label: 'Pending' },
            ]}
          />
        </div>
      </div>

      {isError && (
        <RetryBanner
          message={
            clients.length > 0
              ? 'Could not refresh clients — showing cached list.'
              : 'Could not load clients — backend may be restarting.'
          }
          onRetry={() => void fetchClients()}
          isRetrying={isFetching}
        />
      )}

      {/* Directory Table */}
      <DataTable
        columns={columns}
        data={clients}
        loading={loading && clients.length === 0}
        total={totalCount}
        page={page}
        limit={25}
        onPageChange={setPage}
        emptyTitle="No clients match your filter criteria"
        emptySubtitle="Try adjusting search terms or add a new client to the registry."
      />

      {/* Add Client Modal */}
      <Modal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        title="Add New Client Record"
        description="Ensure mobile numbers conform to international E.164 standards for WhatsApp delivery."
      >
        <form onSubmit={handleAddClient} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              Full Legal Name *
            </label>
            <input
              type="text"
              required
              value={newClient.fullName}
              onChange={(e) => setNewClient({ ...newClient, fullName: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="e.g. Anand Mahindra"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
              WhatsApp Mobile (E.164 Standard) *
            </label>
            <input
              type="text"
              required
              value={newClient.phone}
              onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm font-mono focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="+9198XXXXXXXX"
            />
            <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">Must start with country code e.g. +91 for India</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                Category Tier
              </label>
              <select
                value={newClient.categoryTier}
                onChange={(e) => setNewClient({ ...newClient, categoryTier: e.target.value as any })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm outline-none"
              >
                <option value="RETAIL">Retail Investor</option>
                <option value="HNI">HNI Client</option>
                <option value="CORPORATE">Corporate</option>
                <option value="PROSPECT">Prospect</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                Language Preference
              </label>
              <select
                value={newClient.preferredLanguage}
                onChange={(e) => setNewClient({ ...newClient, preferredLanguage: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm outline-none"
              >
                <option value="hi">Hindi (hi)</option>
                <option value="en">English (en)</option>
                <option value="gu">Gujarati (gu)</option>
                <option value="mr">Marathi (mr)</option>
                <option value="ta">Tamil (ta)</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                Date of Birth (For Greetings)
              </label>
              <input
                type="date"
                value={newClient.dateOfBirth}
                onChange={(e) => setNewClient({ ...newClient, dateOfBirth: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                Corporate Email
              </label>
              <input
                type="email"
                value={newClient.email}
                onChange={(e) => setNewClient({ ...newClient, email: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-lg text-sm outline-none"
                placeholder="client@domain.com"
              />
            </div>
          </div>
          <div className="pt-4 border-t border-black/5 dark:border-white/5 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setIsAddModalOpen(false)}
              className="apple-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="apple-btn-primary"
            >
              {isSubmitting ? 'Enrolling...' : 'Enroll Client'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={Boolean(optOutTarget)}
        onClose={() => setOptOutTarget(null)}
        onConfirm={() => {
          if (optOutTarget) void executeToggleConsent(optOutTarget);
        }}
        title="Revoke WhatsApp Consent (Opt-Out)"
        message={`Are you sure you want to opt out ${optOutTarget?.fullName}? They will be immediately blocked from all WhatsApp broadcasts, birthday wishes, and 1-on-1 messages until they re-opt-in.`}
        confirmLabel={isUpdatingConsent ? 'Opting Out...' : 'Confirm Opt-Out'}
        variant="danger"
        isLoading={isUpdatingConsent}
      />

      {/* DPDP Erasure Dialog */}
      <ConfirmDialog
        isOpen={Boolean(eraseTarget)}
        onClose={() => setEraseTarget(null)}
        onConfirm={handleEraseClient}
        title="Execute DPDP Right to Erasure"
        message={`Are you sure you want to permanently erase personal data for ${eraseTarget?.fullName}? Under DPDP Act 2023, this will irreversibly pseudonymize the client identity as 'ERASED_${eraseTarget?.id}' and redact all personal message logs.`}
        confirmLabel="Irreversibly Erase Data"
        variant="danger"
      />

      <ConfirmDialog
        isOpen={isBulkDeleteOpen}
        onClose={() => setIsBulkDeleteOpen(false)}
        onConfirm={handleBulkDelete}
        title="Bulk Delete Selected Clients"
        message={`Are you sure you want to delete ${selectedIds.length} selected client(s) from the directory?`}
        confirmLabel={isBulkDeleting ? 'Deleting...' : `Delete ${selectedIds.length} Clients`}
        variant="danger"
        isLoading={isBulkDeleting}
      />
    </div>
  );
};
