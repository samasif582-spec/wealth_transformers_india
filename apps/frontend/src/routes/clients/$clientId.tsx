import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  User,
  ShieldCheck,
  ShieldAlert,
  Calendar,
  Gift,
  Mail,
  Phone,
  FileCheck,
  RefreshCw,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { toast } from '../../components/ui/useToast';
import { apiClient } from '../../lib/api-client';

export const ClientDetailPage: React.FC = () => {
  const { clientId } = useParams<{ clientId: string }>();
  const [client, setClient] = useState<any>(null);
  const [consentHistory, setConsentHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmOptOutOpen, setConfirmOptOutOpen] = useState(false);
  const [updatingConsent, setUpdatingConsent] = useState(false);

  const fetchClientProfile = async () => {
    if (!clientId) return;
    try {
      setLoading(true);
      const [clientRes, consentRes] = await Promise.allSettled([
        apiClient.get(`/clients/${clientId}`),
        apiClient.get(`/consent/${clientId}`),
      ]);

      if (clientRes.status === 'fulfilled') {
        setClient(clientRes.value.data);
      }
      if (consentRes.status === 'fulfilled') {
        setConsentHistory(Array.isArray(consentRes.value.data) ? consentRes.value.data : []);
      }
    } catch (err: any) {
      toast.error('Query Error', err.message || 'Client profile not found');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClientProfile();
  }, [clientId]);

  const isOptedIn = client?.communicationConsent === 'OPTED_IN';
  const isOptedOut = client?.communicationConsent === 'OPTED_OUT';
  const isErased = Boolean(client?.fullName?.startsWith('ERASED_'));

  const handleToggleConsent = async () => {
    if (!clientId || !client) return;
    try {
      setUpdatingConsent(true);
      if (isOptedIn) {
        await apiClient.post('/consent/opt-out', {
          clientId,
          reason: 'Manual opt-out from client profile',
          source: 'MANUAL_ENTRY',
        });
        toast.info('Consent Revoked', `${client.fullName} opted out of WhatsApp communications`);
      } else {
        await apiClient.post('/consent/opt-in', {
          clientId,
          reason: 'Explicit client consent recorded from profile',
          source: 'MANUAL_ENTRY',
        });
        toast.success('Consent Granted', `${client.fullName} opted in to WhatsApp communications`);
      }
      setConfirmOptOutOpen(false);
      await fetchClientProfile();
    } catch (err: any) {
      toast.error('Consent Update Error', err.response?.data?.message || err.message);
    } finally {
      setUpdatingConsent(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <Link
          to="/clients"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 mb-2 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Client Directory
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{client?.fullName || 'Client Profile'}</h1>
              <Badge variant={isOptedIn ? 'success' : isOptedOut ? 'danger' : 'warning'}>
                {client?.communicationConsent || 'PENDING'}
              </Badge>
              <Badge variant="purple">{client?.categoryTier || 'RETAIL'}</Badge>
            </div>
            <p className="text-xs text-slate-400 dark:text-slate-500 font-mono mt-1">ID: {clientId}</p>
          </div>
          <div className="flex items-center gap-2">
            {client && !isErased && (
              <button
                type="button"
                disabled={updatingConsent}
                onClick={() => {
                  if (isOptedIn) {
                    setConfirmOptOutOpen(true);
                  } else {
                    void handleToggleConsent();
                  }
                }}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer disabled:opacity-50 ${
                  isOptedIn
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 border border-rose-500/20'
                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/20'
                }`}
              >
                {isOptedIn ? 'Opt-Out Client' : 'Opt-In Client'}
              </button>
            )}
            <button
              onClick={fetchClientProfile}
              disabled={loading}
              className="p-2 text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title="Refresh Client"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Profile Details Card */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl">
            <span className="text-slate-400 dark:text-slate-400 block font-semibold uppercase flex items-center gap-1.5 mb-1">
              <Phone className="w-3.5 h-3.5" /> WhatsApp Number
            </span>
            <span className="font-bold text-slate-900 dark:text-white font-mono text-sm block">
              {client?.whatsappNumber}
            </span>
          </div>

          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl">
            <span className="text-slate-400 dark:text-slate-400 block font-semibold uppercase flex items-center gap-1.5 mb-1">
              <Mail className="w-3.5 h-3.5" /> Email Address
            </span>
            <span className="font-semibold text-slate-800 dark:text-slate-200 text-sm block truncate">
              {client?.email || 'N/A'}
            </span>
          </div>

          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl">
            <span className="text-slate-400 dark:text-slate-400 block font-semibold uppercase flex items-center gap-1.5 mb-1">
              <Gift className="w-3.5 h-3.5 text-pink-500" /> Date of Birth (Greetings)
            </span>
            <span className="font-bold text-slate-900 dark:text-white text-sm block">
              {client?.dateOfBirth ? new Date(client.dateOfBirth).toLocaleDateString('en-IN') : 'Not Recorded'}
            </span>
          </div>
        </div>

        {/* Consent Timeline */}
        <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 dark:text-white text-sm">DPDP Act 2023 Consent Audit Trail</h3>
            <span className="text-xs text-slate-400 dark:text-slate-500">Append-Only Immutable Records</span>
          </div>

          {consentHistory.length === 0 ? (
            <div className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl text-xs text-slate-500 dark:text-slate-400">
              No previous consent transitions recorded.
            </div>
          ) : (
            <div className="space-y-2">
              {consentHistory.map((rec: any) => (
                <div
                  key={rec.id}
                  className="p-3.5 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs"
                >
                  <div>
                    <span className="font-bold text-slate-800 dark:text-slate-200">{rec.consentStatus}</span>
                    <span className="text-slate-400 dark:text-slate-500 ml-2 font-mono">
                      Via {rec.consentSource} • {new Date(rec.recordedAt).toLocaleString('en-IN')}
                    </span>
                    {rec.reason && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{rec.reason}</p>}
                  </div>
                  <Badge
                    variant={
                      rec.consentStatus === 'OPTED_IN'
                        ? 'success'
                        : rec.consentStatus === 'OPTED_OUT'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    {rec.consentStatus}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmOptOutOpen}
        onClose={() => setConfirmOptOutOpen(false)}
        onConfirm={() => void handleToggleConsent()}
        title="Revoke WhatsApp Consent (Opt-Out)"
        message={`Are you sure you want to opt out ${client?.fullName}? They will be immediately blocked from all WhatsApp broadcasts, birthday wishes, and 1-on-1 messages until they re-opt-in.`}
        confirmLabel={updatingConsent ? 'Opting Out...' : 'Confirm Opt-Out'}
        variant="danger"
        isLoading={updatingConsent}
      />
    </div>
  );
};
