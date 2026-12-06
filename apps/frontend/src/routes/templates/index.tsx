import React, { useState, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  FileText,
  Plus,
  RefreshCw,
  CheckCircle,
  Clock,
  XCircle,
  Eye,
  ShieldCheck,
  Sparkles,
  Image as ImageIcon,
  Check,
  Send,
  ExternalLink,
  UploadCloud,
  ChevronRight,
  Smile,
  X,
  Paperclip,
  ZoomIn,
  Trash2,
  Search,
} from 'lucide-react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorBoundary } from '../../components/ui/ErrorBoundary';
import { DataTable, Column } from '../../components/ui/DataTable';
import { Badge } from '../../components/ui/Badge';
import { Modal } from '../../components/ui/Modal';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { toast } from '../../components/ui/useToast';
import { apiClient } from '../../lib/api-client';
import { TEMPLATE_BANNER_PRESETS } from '../../assets/template-banners';

export interface TemplateRecord {
  id: string;
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  status: 'APPROVED' | 'PENDING_APPROVAL' | 'REJECTED' | 'DRAFT';
  qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  language: string;
  body: string;
  headline?: string | null;
  footer?: string | null;
  headerType?: 'NONE' | 'IMAGE' | 'TEXT';
  headerMediaUrl?: string | null;
  ctaText?: string | null;
  ctaUrl?: string | null;
  variablesCount: number;
  lastSyncedAt?: string;
  versions?: Array<{
    versionNumber: number;
    bodyText: string;
    headerText?: string | null;
    headerType?: string | null;
    footerText?: string | null;
    buttons?: any[];
  }>;
}

export type BusinessCategory = 'SPECIAL_OFFERS' | 'FESTIVAL_WISHES' | 'BIRTHDAY_WISHES' | 'BROADCAST';

const SEBI_FOOTER =
  'Wealth Transformers India Pvt Ltd | SEBI Reg: INZ000123456 | AMFI: ARN-98765';

const CATEGORY_PRESETS: Record<
  BusinessCategory,
  {
    namePrefix: string;
    label: string;
    headline: string;
    body: string;
    ctaText: string;
    ctaUrl: string;
    metaCategory: 'MARKETING' | 'UTILITY';
  }
> = {
  SPECIAL_OFFERS: {
    namePrefix: 'festive_wealth_offer',
    label: 'Special Offers (Promotions & Advisory Deals)',
    headline: 'Exclusive Festive Advisory Offer! 🚀',
    body: 'Dear {{1}}, on this auspicious festive season, Wealth Transformers brings you 0% brokerage on delivery trades and 50% discount on PMS wealth advisory! Reply START to activate your festive benefits.',
    ctaText: 'Claim Offer',
    ctaUrl: 'https://wealthtrade.in/offers',
    metaCategory: 'MARKETING',
  },
  FESTIVAL_WISHES: {
    namePrefix: 'diwali_muhurat_wishes',
    label: 'Festival Wishes (Holiday Greetings & Celebrations)',
    headline: 'Happy Diwali & Auspicious Muhurat! 🪔',
    body: 'Dear {{1}}, Wealth Transformers India wishes you and your family a joyful, prosperous, and wealth-compounding Diwali! May this Samvat bring consistent portfolio growth and financial freedom.',
    ctaText: 'View Festive Picks',
    ctaUrl: 'https://wealthtrade.in/festive-picks',
    metaCategory: 'MARKETING',
  },
  BIRTHDAY_WISHES: {
    namePrefix: 'client_birthday_vip',
    label: 'Birthday Wishes (VIP Birthday Greetings)',
    headline: 'Happy Birthday from Wealth Transformers! 🎂',
    body: 'Dear {{1}}, Wealth Transformers wishes you a very Happy Birthday! May this year bring you immense health, happiness, and compounding financial returns.',
    ctaText: 'Check Portfolio',
    ctaUrl: 'https://wealthtrade.in/portfolio',
    metaCategory: 'UTILITY',
  },
  BROADCAST: {
    namePrefix: 'market_momentum_brief',
    label: 'Broadcast (Market Alerts & Announcements)',
    headline: 'Market Alpha & Portfolio Alert 📈',
    body: 'Dear {{1}}, here is your market pulse update for {{2}}: Nifty has broken key resistance levels with institutional accumulation. Speak with your advisor for rebalancing.',
    ctaText: 'Read Brief',
    ctaUrl: 'https://wealthtrade.in/research',
    metaCategory: 'UTILITY',
  },
};

export const TemplatesPage: React.FC = () => {
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState<TemplateRecord | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [broadcastTemplate, setBroadcastTemplate] = useState<TemplateRecord | null>(null);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [broadcastProgress, setBroadcastProgress] = useState<{
    campaignId: string;
    total: number;
    sent: number;
    delivered: number;
    failed: number;
    status: string;
  } | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TemplateRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();

  // New Template form state
  const [newTemplate, setNewTemplate] = useState({
    name: 'festive_wealth_offer_v1',
    category: 'SPECIAL_OFFERS' as BusinessCategory,
    language: 'en',
    headerType: 'IMAGE' as 'IMAGE' | 'NONE',
    headline: CATEGORY_PRESETS.SPECIAL_OFFERS.headline,
    body: CATEGORY_PRESETS.SPECIAL_OFFERS.body,
    ctaText: CATEGORY_PRESETS.SPECIAL_OFFERS.ctaText,
    ctaUrl: CATEGORY_PRESETS.SPECIAL_OFFERS.ctaUrl,
    bannerDataUrl: TEMPLATE_BANNER_PRESETS.SPECIAL_OFFERS.dataUrl,
    uploadedFilename: null as string | null,
  });

  const handleCategoryChange = (cat: BusinessCategory) => {
    const preset = CATEGORY_PRESETS[cat];
    const banner = TEMPLATE_BANNER_PRESETS[cat];
    setNewTemplate((prev) => ({
      ...prev,
      category: cat,
      name: `${preset.namePrefix}_${Date.now().toString().slice(-4)}`,
      headline: preset.headline,
      body: preset.body,
      ctaText: preset.ctaText,
      ctaUrl: preset.ctaUrl,
      bannerDataUrl: banner.dataUrl,
      uploadedFilename: null,
    }));
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 15 * 1024 * 1024) {
        toast.error('File Exceeds Limit', 'Banner image must be under 15MB');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setNewTemplate((prev) => ({
            ...prev,
            bannerDataUrl: reader.result as string,
            uploadedFilename: file.name,
          }));
          toast.success('Custom Banner Loaded', file.name);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const fetchTemplates = async () => {
    try {
      setLoading(true);
      const params: Record<string, any> = { page, limit: 25 };
      if (debouncedSearch) params.search = debouncedSearch;
      if (categoryFilter !== 'ALL') params.category = categoryFilter;
      if (statusFilter !== 'ALL') params.status = statusFilter;
      const res = await apiClient.get('/templates', { params });
      const tData = res.data;
      const rawList = Array.isArray(tData) ? tData : tData.data || [];

      const list: TemplateRecord[] = rawList.map((t: any) => {
        const latestVersion = t.versions?.[0];
        const bodyText = (latestVersion?.bodyText || t.body || '') as string;
        const footerText = latestVersion?.footerText || t.footer || null;
        const headlineText = latestVersion?.headerText || t.headerText || null;
        const buttons = latestVersion?.buttons || t.buttons || [];
        const firstBtn = buttons[0];

        const varMatches =
          typeof bodyText === 'string' && bodyText
            ? [...bodyText.matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1])
            : [];

        // Match header type and banner URL
        const resolvedHeaderType: 'IMAGE' | 'NONE' =
          latestVersion?.headerType === 'TEXT' ||
          latestVersion?.headerType === 'NONE' ||
          (!t.headerMediaUrl && !latestVersion?.headerMediaUrl && !(latestVersion?.variableSchema as any)?.headerMediaUrl)
            ? 'NONE'
            : 'IMAGE';

        let bannerUrl = t.headerMediaUrl || latestVersion?.headerMediaUrl || (latestVersion?.variableSchema as any)?.headerMediaUrl;
        if (resolvedHeaderType === 'NONE') {
          bannerUrl = null;
        } else if (!bannerUrl) {
          const lowerName = (t.name || '').toLowerCase();
          if (lowerName.includes('birthday')) bannerUrl = TEMPLATE_BANNER_PRESETS.BIRTHDAY_WISHES.dataUrl;
          else if (lowerName.includes('festival') || lowerName.includes('diwali')) bannerUrl = TEMPLATE_BANNER_PRESETS.FESTIVAL_WISHES.dataUrl;
          else if (lowerName.includes('offer') || lowerName.includes('promo')) bannerUrl = TEMPLATE_BANNER_PRESETS.SPECIAL_OFFERS.dataUrl;
          else bannerUrl = TEMPLATE_BANNER_PRESETS.BROADCAST.dataUrl;
        }

        return {
          id: t.id,
          name: t.name,
          category: t.category,
          status: t.status || 'APPROVED',
          qualityRating: t.qualityRating || 'GREEN',
          language: t.language || 'en',
          body: bodyText,
          headline: headlineText,
          footer: footerText,
          headerType: resolvedHeaderType,
          headerMediaUrl: bannerUrl,
          ctaText: firstBtn?.text || undefined,
          ctaUrl: firstBtn?.url || undefined,
          variablesCount: new Set(varMatches).size,
          lastSyncedAt: t.updatedAt,
          versions: t.versions || [],
        };
      });

      setTemplates(list);
      setTotalCount(tData.total ?? list.length);
    } catch (err: any) {
      toast.error('Query Failed', err.message || 'Could not fetch templates');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, categoryFilter, statusFilter]);

  useEffect(() => {
    void fetchTemplates();
  }, [debouncedSearch, categoryFilter, statusFilter, page]);

  // Extract variables with regex: /\{\{(\d+)\}\}/g
  const extractedVars = Array.from(
    new Set(Array.from((newTemplate.body || '').matchAll(/\{\{(\d+)\}\}/g), (m) => m[1])),
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTemplate.name || !newTemplate.body) return;

    // Normalize name: lowercase and underscores only
    const normalizedName = newTemplate.name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const metaCat = CATEGORY_PRESETS[newTemplate.category].metaCategory;

    // Build variable samples for Property P6 requirement
    const variableSamples: Record<string, string> = {};
    for (const v of extractedVars) {
      variableSamples[v] = v === '1' ? 'Vikramaditya Singhania' : `Detail ${v}`;
    }

    try {
      setIsSubmitting(true);
      const isImage = newTemplate.headerType === 'IMAGE';
      const createRes = await apiClient.post('/templates', {
        name: normalizedName,
        category: metaCat,
        language: newTemplate.language,
        header_type: isImage ? 'IMAGE' : (newTemplate.headline ? 'TEXT' : undefined),
        header_text: newTemplate.headline || undefined,
        header_media_url: isImage ? newTemplate.bannerDataUrl : undefined,
        body_text: newTemplate.body,
        footer_text: SEBI_FOOTER,
        variable_samples: extractedVars.length > 0 ? variableSamples : undefined,
        buttons: newTemplate.ctaText
          ? [
              {
                type: 'URL',
                text: newTemplate.ctaText,
                url: newTemplate.ctaUrl || 'https://wealthtrade.in',
              },
            ]
          : undefined,
      });

      const createdTemplate = createRes.data;
      if (createdTemplate?.id) {
        await apiClient.post(`/templates/${createdTemplate.id}/submit`);
      }

      void queryClient.invalidateQueries({ queryKey: ['dashboard', 'admin'] });

      toast.success(
        'Template Submitted for Approval',
        `${normalizedName} is now pending Meta & supervisory approval on the Dashboard before broadcasting.`,
      );
      setIsCreateModalOpen(false);
      fetchTemplates();
    } catch (err: any) {
      toast.error('Template Creation Error', err.response?.data?.message || err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncQuality = async () => {
    setIsSyncing(true);
    try {
      const targets = templates.filter((t) => t.status === 'APPROVED' || t.status === 'PENDING_APPROVAL');
      if (targets.length === 0) {
        toast.info('No Templates to Sync', 'No submitted or approved templates found.');
        return;
      }
      await Promise.all(
        targets.map((t) => apiClient.post(`/templates/${t.id}/sync-quality`)),
      );
      toast.success('Meta Sync Complete', `Synced quality ratings for ${targets.length} template(s).`);
      fetchTemplates();
    } catch (err: any) {
      toast.error('Meta Sync Failed', err?.response?.data?.message || err?.message || 'Could not sync template quality');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleInstantBroadcast = async () => {
    if (!broadcastTemplate) return;
    try {
      setIsBroadcasting(true);
      const campaignName = `Broadcast: ${broadcastTemplate.name} (${new Date().toLocaleDateString('en-IN')})_${Date.now().toString().slice(-4)}`;
      
      let campaignType: 'PROMOTIONAL' | 'FESTIVAL' | 'BIRTHDAY' | 'ANNOUNCEMENT' = 'PROMOTIONAL';
      const lowerName = broadcastTemplate.name.toLowerCase();
      if (lowerName.includes('birthday')) campaignType = 'BIRTHDAY';
      else if (lowerName.includes('festival') || lowerName.includes('diwali')) campaignType = 'FESTIVAL';
      else if (broadcastTemplate.category === 'UTILITY' || lowerName.includes('broadcast') || lowerName.includes('alert')) campaignType = 'ANNOUNCEMENT';

      const createRes = await apiClient.post('/campaigns', {
        name: campaignName,
        type: campaignType,
        template_id: broadcastTemplate.id,
      });
      const createdCampaign = createRes.data?.data || createRes.data;
      const campaignId = createdCampaign?.id;
      const campaignStatus = createdCampaign?.status;

      if (campaignStatus === 'PENDING_APPROVAL') {
        toast.info(
          'Submitted for Executive Approval',
          `Campaign "${campaignName}" is queued on the Dashboard for Admin approval before sending.`,
        );
        setBroadcastTemplate(null);
        return;
      }

      if (campaignId) {
        await apiClient.post(`/campaigns/${campaignId}/dispatch`);
        setBroadcastProgress({
          campaignId,
          total: 0,
          sent: 0,
          delivered: 0,
          failed: 0,
          status: 'EXECUTING',
        });

        let attempts = 0;
        while (attempts < 120) {
          attempts++;
          await new Promise((r) => setTimeout(r, 1200));
          try {
            const statRes = await apiClient.get(`/campaigns/${campaignId}`);
            const c = statRes.data?.data || statRes.data;
            const total = c?.resolvedRecipientCount || c?._count?.recipients || 0;
            const logs = Array.isArray(c?.messageLogs) ? c.messageLogs : [];
            const sent = logs.filter((l: any) => ['SENT', 'DELIVERED', 'READ'].includes(l.deliveryStatus)).length || (c?.status === 'COMPLETED' ? total : 0);
            const delivered = logs.filter((l: any) => ['DELIVERED', 'READ'].includes(l.deliveryStatus)).length;
            const failed = logs.filter((l: any) => ['FAILED', 'UNDELIVERABLE'].includes(l.deliveryStatus)).length;
            const status = c?.status || 'EXECUTING';

            setBroadcastProgress({ campaignId, total, sent, delivered, failed, status });
            if (status === 'COMPLETED' || (total > 0 && sent + failed >= total)) {
              break;
            }
          } catch {
            break;
          }
        }
      }
      toast.success(
        'Broadcast Dispatched!',
        `Template "${broadcastTemplate.name}" dispatched to all active opted-in clients on WhatsApp.`,
      );
    } catch (err: any) {
      toast.error('Broadcast Error', err.response?.data?.message || err.message);
    } finally {
      setIsBroadcasting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await apiClient.delete(`/templates/${deleteTarget.id}`);
      toast.success('Template Deleted', `"${deleteTarget.name}" has been permanently removed.`);
      setDeleteTarget(null);
      fetchTemplates();
    } catch (err: any) {
      toast.error('Delete Failed', err.response?.data?.message || err.message);
    } finally {
      setIsDeleting(false);
    }
  };

  const columns: Column<TemplateRecord>[] = [
    {
      key: 'name',
      header: 'Template Name',
      className: 'w-2/3',
      render: (t) => {
        const isTextOnly = t.headerType === 'NONE' || t.headerType === 'TEXT' || !t.headerMediaUrl;
        return (
          <div className="py-1">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                {t.name}
              </span>
              {isTextOnly ? (
                <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 flex items-center gap-1 border border-blue-200 dark:border-blue-800/50">
                  <FileText className="w-3 h-3" /> Text Only
                </span>
              ) : (
                <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 flex items-center gap-1 border border-purple-200 dark:border-purple-800/50">
                  <Paperclip className="w-3 h-3" /> Image Attachment
                </span>
              )}
              {t.status === 'APPROVED' && (
                <Badge variant="success">Approved</Badge>
              )}
              {t.status === 'PENDING_APPROVAL' && (
                <Badge variant="warning">Pending Approval</Badge>
              )}
              {t.status === 'REJECTED' && (
                <Badge variant="danger">Rejected</Badge>
              )}
              {t.status === 'DRAFT' && (
                <Badge variant="default">Draft</Badge>
              )}
            </div>
            <div className="flex items-center gap-2.5 text-xs text-slate-400 font-sans mt-0.5">
              <span>Lang: <strong className="text-slate-600 dark:text-slate-300 font-medium">{t.language}</strong></span>
              {t.headline && (
                <>
                  <span>•</span>
                  <span className="truncate max-w-lg text-slate-600 dark:text-slate-300 font-medium">{t.headline}</span>
                </>
              )}
            </div>
          </div>
        );
      },
    },
    {
      key: 'id',
      header: 'Actions',
      className: 'w-1/3 text-right',
      render: (t) => (
        <div className="flex items-center justify-end gap-2.5 py-1">
          <button
            onClick={() => setPreviewTemplate(t)}
            className="apple-btn-secondary"
          >
            <Eye className="w-3.5 h-3.5" />
            Preview Card
          </button>
          <button
            onClick={() => setBroadcastTemplate(t)}
            disabled={t.status !== 'APPROVED'}
            className={
              t.status === 'APPROVED'
                ? 'apple-btn-primary'
                : 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700 cursor-not-allowed'
            }
            title={
              t.status === 'APPROVED'
                ? 'Broadcast to all opted-in clients'
                : 'Template must be approved on the Dashboard before broadcasting'
            }
          >
            <Send className="w-3.5 h-3.5" />
            {t.status === 'APPROVED' ? 'Send to All Clients' : 'Awaiting Approval'}
          </button>
          <button
            onClick={() => setDeleteTarget(t)}
            className="p-2 rounded-xl border border-rose-200 dark:border-rose-800/50 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
            title="Delete template"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <ErrorBoundary>
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            WhatsApp Interactive Templates
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            SEBI-regulated WhatsApp message cards with high-impact visual banners and dynamic client name personalization.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleSyncQuality}
            disabled={isSyncing}
            className="apple-btn-secondary"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
            Sync Meta Quality
          </button>
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="apple-btn-primary"
          >
            <Plus className="w-4 h-4" />
            Create Template
          </button>
        </div>
      </div>

      {/* Compliance Notice */}
      <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
        <div className="text-xs text-emerald-800 dark:text-emerald-300">
          <span className="font-bold">SEBI Regulatory Notice:</span> Special Offers and Festival Wishes
          templates automatically append Wealth Transformers mandatory SEBI registration &amp; AMFI risk disclaimer before outbound delivery.
        </div>
      </div>

      {/* Search & Filter Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search template name..."
            className="w-full pl-9 pr-4 py-2 rounded-full text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0071E3]/30"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            id="template-category-filter"
            size="sm"
            value={categoryFilter}
            onChange={(v) => setCategoryFilter(v)}
            options={[
              { value: 'ALL', label: 'All Types' },
              { value: 'MARKETING', label: 'Marketing' },
              { value: 'UTILITY', label: 'Utility' },
            ]}
          />
          <SegmentedControl
            id="template-status-filter"
            size="sm"
            value={statusFilter}
            onChange={(v) => setStatusFilter(v)}
            options={[
              { value: 'ALL', label: 'All Status' },
              { value: 'APPROVED', label: 'Approved' },
              { value: 'PENDING', label: 'Pending' },
              { value: 'REJECTED', label: 'Rejected' },
            ]}
          />
        </div>
      </div>

      {/* Templates Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        <DataTable
          columns={columns}
          data={templates}
          loading={loading}
          total={totalCount}
          page={page}
          limit={25}
          onPageChange={setPage}
        />
      </div>

      {/* Hidden File Input for Direct Banner Upload */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept="image/*"
        className="hidden"
      />

      {/* Create Template Modal with Side-by-Side Live Card Preview */}
      <Modal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        title="Draft WhatsApp Interactive Template"
        description="Create brand-compliant WhatsApp card messages with image banners, bold headlines, and dynamic variables."
        size="2xl"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Form Column (Left) */}
          <form onSubmit={handleCreate} className="lg:col-span-7 space-y-4">
            {/* Category Selection */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1">
                Template Category *
              </label>
              <select
                value={newTemplate.category}
                onChange={(e) => handleCategoryChange(e.target.value as BusinessCategory)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
              >
                <option value="SPECIAL_OFFERS">Special Offers (Promotions &amp; Advisory Deals)</option>
                <option value="FESTIVAL_WISHES">Festival Wishes (Holiday Greetings &amp; Celebrations)</option>
                <option value="BIRTHDAY_WISHES">Birthday Wishes (VIP Birthday Greetings)</option>
                <option value="BROADCAST">Broadcast (Market Alerts &amp; Announcements)</option>
              </select>
            </div>

            {/* Template Technical Name & Language */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                  Technical Name *
                </label>
                <input
                  type="text"
                  required
                  value={newTemplate.name}
                  onChange={(e) => setNewTemplate({ ...newTemplate, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-mono focus:ring-2 focus:ring-emerald-500 outline-none"
                  placeholder="e.g. diwali_festive_offer_v1"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                  Language *
                </label>
                <select
                  value={newTemplate.language}
                  onChange={(e) => setNewTemplate({ ...newTemplate, language: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                >
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="gu">Gujarati (gu)</option>
                  <option value="mr">Marathi (mr)</option>
                </select>
              </div>
            </div>

            {/* Template Message Attachment: Image Attachment vs Text Only */}
            <div className="pt-2 border-t border-black/5 dark:border-white/5 space-y-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Template Message Attachment *
              </label>
              <SegmentedControl
                value={newTemplate.headerType}
                onChange={(val) => setNewTemplate((prev) => ({ ...prev, headerType: val as 'IMAGE' | 'NONE' }))}
                options={[
                  { value: 'IMAGE', label: '📎 Attach Image' },
                  { value: 'NONE', label: '📝 Text Only' },
                ]}
              />
            </div>

            {/* Attached Image File (Only when Image Attachment is selected) */}
            {newTemplate.headerType === 'IMAGE' && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      Attached Image File *
                    </label>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">
                      Recipients can tap the attached image on WhatsApp to open and view in full size.
                    </p>
                  </div>
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    {newTemplate.uploadedFilename ? newTemplate.uploadedFilename : 'Image Attached'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 py-2 px-3 border border-slate-300 dark:border-slate-700 hover:border-emerald-500 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5 text-blue-500" />
                    Upload & Attach Image
                  </button>
                  {newTemplate.uploadedFilename && (
                    <button
                      type="button"
                      onClick={() =>
                        setNewTemplate((prev) => ({
                          ...prev,
                          uploadedFilename: null,
                          bannerDataUrl: TEMPLATE_BANNER_PRESETS[prev.category].dataUrl,
                        }))
                      }
                      className="p-2 border border-slate-300 dark:border-slate-700 text-slate-400 hover:text-slate-600 rounded-xl cursor-pointer"
                      title="Reset to category preset"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Bold Headline Text */}
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                Bold Headline Title *
              </label>
              <input
                type="text"
                required
                value={newTemplate.headline}
                onChange={(e) => setNewTemplate({ ...newTemplate, headline: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500 outline-none"
                placeholder="e.g. Exclusive Festive Wealth Advisory Offer! 🚀"
              />
            </div>

            {/* Body Text with Dynamic Placeholders */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400">
                  Body Text *
                </label>
                {extractedVars.length > 0 && (
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    Dynamic vars: {extractedVars.map((v) => `{{${v}}}`).join(', ')}
                  </span>
                )}
              </div>
              <textarea
                required
                rows={3}
                value={newTemplate.body}
                onChange={(e) => setNewTemplate({ ...newTemplate, body: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs focus:ring-2 focus:ring-emerald-500 outline-none leading-relaxed"
                placeholder="Dear {{1}}, on this auspicious festive season..."
              />
              <p className="text-[10.5px] text-slate-400 dark:text-slate-500 mt-1">
                <strong className="text-emerald-600 dark:text-emerald-400 font-medium">{`{{1}}`}</strong> will automatically be replaced with the recipient client&apos;s real name on dispatch.
              </p>
            </div>

            {/* CTA Button Text & Link */}
            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                  CTA Action Button
                </label>
                <input
                  type="text"
                  value={newTemplate.ctaText}
                  onChange={(e) => setNewTemplate({ ...newTemplate, ctaText: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-medium"
                  placeholder="e.g. Claim Offer"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-600 dark:text-slate-400 mb-1">
                  CTA Action Link
                </label>
                <input
                  type="text"
                  value={newTemplate.ctaUrl}
                  onChange={(e) => setNewTemplate({ ...newTemplate, ctaUrl: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-medium"
                  placeholder="https://wealthtrade.in/offers"
                />
              </div>
            </div>

            {/* Actions */}
            <div className="pt-3 flex justify-end gap-3 border-t border-black/5 dark:border-white/5">
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="apple-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="apple-btn-primary"
              >
                {isSubmitting ? 'Registering...' : 'Submit to Meta for Approval'}
              </button>
            </div>
          </form>

          {/* Right Column: Live WhatsApp Interactive Card Preview */}
          <div className="lg:col-span-5 flex flex-col items-center">
            <div className="w-full bg-[#111B21] p-4 rounded-2xl border border-slate-800 shadow-2xl flex flex-col items-center">
              <div className="w-full flex items-center justify-between text-[11px] font-bold text-slate-400 mb-2 uppercase tracking-wider">
                <span>Live Interactive Card Preview</span>
                <span className="text-emerald-400 font-mono">WhatsApp HSM</span>
              </div>

              {/* Exact WhatsApp Message Card matching reference */}
              <div className="w-full max-w-[420px] bg-[#1F2C34] text-white rounded-2xl overflow-hidden shadow-xl border border-slate-700/60 flex flex-col">
                {/* 1. Top Attached Image (Only when Image Attachment is selected) */}
                {newTemplate.headerType === 'IMAGE' && newTemplate.bannerDataUrl && (
                  <button
                    type="button"
                    onClick={() => setLightboxUrl(newTemplate.bannerDataUrl)}
                    aria-label="Click to view full size attached image"
                    className="group relative w-full bg-slate-950 overflow-hidden flex items-center justify-center border-b border-slate-700/50 cursor-pointer text-left focus:outline-none"
                  >
                    <img
                      src={newTemplate.bannerDataUrl}
                      alt="Attached Template Media"
                      className="w-full max-h-[500px] object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                    />
                    <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-xs text-[10px] font-semibold text-emerald-400 flex items-center gap-1 border border-emerald-500/30">
                      <Paperclip className="w-3 h-3" /> Attached Image
                    </div>
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                      <span className="px-2.5 py-1 rounded-full bg-black/80 text-white text-[11px] font-medium backdrop-blur-xs flex items-center gap-1.5 border border-white/10 shadow-lg">
                        <ZoomIn className="w-3.5 h-3.5 text-white" /> Click to view full image
                      </span>
                    </div>
                  </button>
                )}

                {/* 2. Message Body Container */}
                <div className="p-3.5 space-y-2">
                  {/* Headline */}
                  {newTemplate.headline && (
                    <h4 className="text-[14px] font-bold text-white leading-snug">
                      {newTemplate.headline}
                    </h4>
                  )}

                  {/* Body Text with Dynamic Client Name Substituted */}
                  <p className="text-[13px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                    {newTemplate.body
                      .replace(/\{\{1\}\}/g, 'Vikramaditya Singhania')
                      .replace(/\{\{2\}\}/g, 'Today')}
                  </p>

                  {/* SEBI Compliance Footer */}
                  <div className="text-[10px] text-slate-400 border-t border-slate-700/60 pt-1.5 leading-snug">
                    {SEBI_FOOTER}
                    <div className="text-[9.5px] text-slate-500 mt-0.5">
                      Reply STOP to unsubscribe
                    </div>
                  </div>

                  {/* Timestamp & Delivery Ticks */}
                  <div className="flex items-center justify-end gap-1 text-[10px] text-slate-400 pt-0.5">
                    <span>
                      {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span className="text-[#53bdeb] font-bold">✓✓</span>
                  </div>
                </div>

                {/* 3. Interactive CTA Button */}
                {newTemplate.ctaText && (
                  <div className="border-t border-slate-700/70 p-2.5 flex items-center justify-center gap-2 text-[#00a884] dark:text-[#25d366] font-bold text-[13px] bg-white/[0.03] hover:bg-white/[0.08] transition-colors cursor-pointer">
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{newTemplate.ctaText}</span>
                  </div>
                )}
              </div>

              <p className="text-[10px] text-slate-500 mt-3 text-center">
                Visual card rendered identically in the WA-Sim client emulator.
              </p>
            </div>
          </div>
        </div>
      </Modal>

      {/* Row Card Preview Modal */}
      {previewTemplate && (
        <Modal
          isOpen={true}
          onClose={() => setPreviewTemplate(null)}
          title={`Template Card: ${previewTemplate.name}`}
          description={`Language: ${previewTemplate.language} · Category: ${previewTemplate.category}`}
          size="lg"
        >
          <div className="flex flex-col items-center p-2">
            <div className="w-full max-w-[420px] bg-[#1F2C34] text-white rounded-2xl overflow-hidden shadow-2xl border border-slate-700/60 flex flex-col">
              {/* Attached Image */}
              {previewTemplate.headerType !== 'NONE' &&
                previewTemplate.headerType !== 'TEXT' &&
                Boolean(previewTemplate.headerMediaUrl) && (
                  <button
                    type="button"
                    onClick={() => setLightboxUrl(previewTemplate.headerMediaUrl!)}
                    aria-label="Click to view full size attached image"
                    className="group relative w-full bg-slate-950 overflow-hidden flex items-center justify-center border-b border-slate-700/50 cursor-pointer text-left focus:outline-none"
                  >
                    <img
                      src={previewTemplate.headerMediaUrl!}
                      alt="Attached Template Media"
                      className="w-full max-h-[500px] object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                    />
                    <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-xs text-[10px] font-semibold text-emerald-400 flex items-center gap-1 border border-emerald-500/30">
                      <Paperclip className="w-3 h-3" /> Attached Image
                    </div>
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                      <span className="px-2.5 py-1 rounded-full bg-black/80 text-white text-[11px] font-medium backdrop-blur-xs flex items-center gap-1.5 border border-white/10 shadow-lg">
                        <ZoomIn className="w-3.5 h-3.5 text-white" /> Click to view full image
                      </span>
                    </div>
                  </button>
                )}

              {/* Message Body */}
              <div className="p-3.5 space-y-2">
                {previewTemplate.headline && (
                  <h4 className="text-[14px] font-bold text-white leading-snug">
                    {previewTemplate.headline}
                  </h4>
                )}

                <p className="text-[13px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                  {previewTemplate.body
                    .replace(/\{\{1\}\}/g, 'Vikramaditya Singhania')
                    .replace(/\{\{2\}\}/g, 'Today')}
                </p>

                <div className="text-[10px] text-slate-400 border-t border-slate-700/60 pt-1.5 leading-snug">
                  {previewTemplate.footer || SEBI_FOOTER}
                  <div className="text-[9.5px] text-slate-500 mt-0.5">
                    Reply STOP to unsubscribe
                  </div>
                </div>

                <div className="flex items-center justify-end gap-1 text-[10px] text-slate-400 pt-0.5">
                  <span>11:42 AM</span>
                  <span className="text-[#53bdeb] font-bold">✓✓</span>
                </div>
              </div>

              {/* CTA Button */}
              {previewTemplate.ctaText && (
                <div className="border-t border-slate-700/70 p-2.5 flex items-center justify-center gap-2 text-[#00a884] dark:text-[#25d366] font-bold text-[13px] bg-white/[0.03]">
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{previewTemplate.ctaText}</span>
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Instant 1-Click Broadcast Confirmation Modal */}
      {broadcastTemplate && (
        <Modal
          isOpen={true}
          onClose={() => setBroadcastTemplate(null)}
          title="Dispatch 1-Click WhatsApp Broadcast"
          description="Immediately dispatch this approved template card to all active opted-in clients on WhatsApp."
          size="lg"
        >
          <div className="space-y-4">
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
                  Target Audience
                </span>
                <p className="text-xs font-bold text-slate-900 dark:text-white mt-0.5">
                  All Active Opted-In Clients
                </p>
              </div>
              <Badge variant="success">Auto-Personalized</Badge>
            </div>

            {/* Compact Preview Card - Full View */}
            <div className="p-3 bg-[#111B21] rounded-xl border border-slate-800 flex justify-center">
              <div className="w-full max-w-[420px] bg-[#1F2C34] rounded-2xl overflow-hidden text-xs text-white shadow-xl border border-slate-700/60">
                {broadcastTemplate.headerType !== 'NONE' &&
                  broadcastTemplate.headerType !== 'TEXT' &&
                  Boolean(broadcastTemplate.headerMediaUrl) && (
                    <button
                      type="button"
                      onClick={() => setLightboxUrl(broadcastTemplate.headerMediaUrl!)}
                      aria-label="Click to view full size attached image"
                      className="group relative w-full bg-slate-950 overflow-hidden flex items-center justify-center border-b border-slate-700/50 cursor-pointer text-left focus:outline-none"
                    >
                      <img
                        src={broadcastTemplate.headerMediaUrl!}
                        alt="Attached Template Media"
                        className="w-full max-h-[480px] object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                      />
                      <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 backdrop-blur-xs text-[10px] font-semibold text-emerald-400 flex items-center gap-1 border border-emerald-500/30">
                        <Paperclip className="w-3 h-3" /> Attached Image
                      </div>
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                        <span className="px-2.5 py-1 rounded-full bg-black/80 text-white text-[11px] font-medium backdrop-blur-xs flex items-center gap-1.5 border border-white/10 shadow-lg">
                          <ZoomIn className="w-3.5 h-3.5 text-white" /> Click to view full image
                        </span>
                      </div>
                    </button>
                  )}
                <div className="p-3.5 space-y-2">
                  {broadcastTemplate.headline && (
                    <h4 className="font-bold text-sm text-white leading-snug">
                      {broadcastTemplate.headline}
                    </h4>
                  )}
                  <p className="text-slate-200 leading-relaxed whitespace-pre-wrap text-[13px]">
                    {broadcastTemplate.body
                      .replace(/\{\{1\}\}/g, 'Vikramaditya Singhania')
                      .replace(/\{\{2\}\}/g, 'Today')}
                  </p>
                  <div className="text-[10px] text-slate-400 border-t border-slate-700/60 pt-1.5 leading-snug">
                    {SEBI_FOOTER}
                  </div>
                </div>
              </div>
            </div>

            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/50 rounded-xl text-xs text-emerald-800 dark:text-emerald-300 flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                Personalization Active: Placeholder <code>{'{{1}}'}</code> will automatically resolve to each client&apos;s registered full name during outbound delivery.
              </span>
            </div>

            {broadcastProgress && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-slate-700 dark:text-slate-200">
                    {broadcastProgress.status === 'COMPLETED'
                      ? 'Broadcast Complete'
                      : 'Sending Templates in Queue...'}
                  </span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {broadcastProgress.total > 0
                      ? `${Math.min(100, Math.round(((broadcastProgress.sent + broadcastProgress.failed) / broadcastProgress.total) * 100))}%`
                      : 'Dispatching...'}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300"
                    style={{
                      width: `${
                        broadcastProgress.total > 0
                          ? Math.min(100, Math.round(((broadcastProgress.sent + broadcastProgress.failed) / broadcastProgress.total) * 100))
                          : 20
                      }%`,
                    }}
                  />
                </div>
                <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div className="p-1.5 rounded-lg bg-white dark:bg-slate-900">
                    <div className="font-bold text-slate-900 dark:text-white">{broadcastProgress.total}</div>
                    <div className="text-slate-400">Total</div>
                  </div>
                  <div className="p-1.5 rounded-lg bg-white dark:bg-slate-900">
                    <div className="font-bold text-emerald-600">{broadcastProgress.sent}</div>
                    <div className="text-slate-400">Sent</div>
                  </div>
                  <div className="p-1.5 rounded-lg bg-white dark:bg-slate-900">
                    <div className="font-bold text-sky-500">{broadcastProgress.delivered}</div>
                    <div className="text-slate-400">Delivered</div>
                  </div>
                  <div className="p-1.5 rounded-lg bg-white dark:bg-slate-900">
                    <div className="font-bold text-rose-500">{broadcastProgress.failed}</div>
                    <div className="text-slate-400">Unsent</div>
                  </div>
                </div>
              </div>
            )}

            <div className="pt-2 flex justify-end gap-3 border-t border-black/5 dark:border-white/5">
              <button
                type="button"
                disabled={isBroadcasting}
                onClick={() => {
                  setBroadcastTemplate(null);
                  setBroadcastProgress(null);
                }}
                className="apple-btn-secondary"
              >
                {broadcastProgress?.status === 'COMPLETED' ? 'Close' : 'Cancel'}
              </button>
              {!broadcastProgress && (
                <button
                  type="button"
                  disabled={isBroadcasting}
                  onClick={handleInstantBroadcast}
                  className="apple-btn-primary"
                >
                  <Send className="w-3.5 h-3.5" />
                  {isBroadcasting ? 'Broadcasting...' : 'Confirm & Send to All Clients'}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* Full-Screen High-Resolution Image Lightbox Modal */}
      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Full size attached image viewer"
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-[9999] bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4 sm:p-8 animate-in fade-in duration-150"
        >
          <div className="relative max-w-full max-h-full flex flex-col items-center">
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              aria-label="Close image preview"
              className="absolute -top-12 right-0 p-2 text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors cursor-pointer"
            >
              <X className="w-6 h-6" />
            </button>
            <img
              src={lightboxUrl}
              alt="Full size attachment preview"
              onClick={(e) => e.stopPropagation()}
              className="max-w-[95vw] max-h-[88vh] rounded-lg object-contain shadow-2xl border border-white/10"
            />
          </div>
        </div>
      )}

      {/* Delete Template Confirmation Dialog */}
      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete Template"
        message={`Are you sure you want to permanently delete the template "${deleteTarget?.name}"? This action cannot be undone and will remove it from all future campaigns.`}
        confirmLabel={isDeleting ? 'Deleting...' : 'Delete Template'}
        variant="danger"
        isLoading={isDeleting}
      />
    </div>
    </ErrorBoundary>
  );
};
