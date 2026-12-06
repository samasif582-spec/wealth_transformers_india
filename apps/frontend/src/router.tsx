import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { PrivateLayout } from './components/PrivateLayout';
import { useAuthStore } from './stores/auth.store';

const LoginPage = lazy(() => import('./routes/auth/login').then((m) => ({ default: m.LoginPage })));
const DashboardPage = lazy(() => import('./routes/dashboard').then((m) => ({ default: m.DashboardPage })));
const ClientsPage = lazy(() => import('./routes/clients').then((m) => ({ default: m.ClientsPage })));
const ClientImportPage = lazy(() => import('./routes/clients/import').then((m) => ({ default: m.ClientImportPage })));
const ClientDetailPage = lazy(() => import('./routes/clients/$clientId').then((m) => ({ default: m.ClientDetailPage })));
const TemplatesPage = lazy(() => import('./routes/templates').then((m) => ({ default: m.TemplatesPage })));
const TemplateDetailPage = lazy(() => import('./routes/templates/$templateId').then((m) => ({ default: m.TemplateDetailPage })));
const CampaignsPage = lazy(() => import('./routes/campaigns').then((m) => ({ default: m.CampaignsPage })));
const CampaignCreatePage = lazy(() => import('./routes/campaigns/new').then((m) => ({ default: m.CampaignCreatePage })));
const CampaignDetailPage = lazy(() => import('./routes/campaigns/$campaignId').then((m) => ({ default: m.CampaignDetailPage })));
const BillingPage = lazy(() => import('./routes/billing').then((m) => ({ default: m.BillingPage })));
const AnalyticsPage = lazy(() => import('./routes/analytics').then((m) => ({ default: m.AnalyticsPage })));
const CustomMessagesPage = lazy(() => import('./routes/messages').then((m) => ({ default: m.CustomMessagesPage })));
const BirthdayWishesPage = lazy(() => import('./routes/birthdays').then((m) => ({ default: m.BirthdayWishesPage })));
const AutoRepliesPage = lazy(() => import('./routes/auto-replies').then((m) => ({ default: m.AutoRepliesPage })));
const SettingsPage = lazy(() => import('./routes/settings').then((m) => ({ default: m.SettingsPage })));
const AuditPage = lazy(() => import('./routes/audit').then((m) => ({ default: m.AuditPage })));

/**
 * Route guard enforcing Super_Admin role strictly.
 * Redirects unauthorized users (such as Admin, Operators, Viewers) back to the Dashboard.
 */
const SuperAdminGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuthStore();
  if (user && user.role !== 'Super_Admin') {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
};

export const AppRoutes: React.FC = () => {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#F5F5F7] dark:bg-[#0B0D12]">
          <div className="w-7 h-7 border-2 border-[#0071E3] border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <Routes>
      {/* Public route */}
      <Route path="/login" element={<LoginPage />} />

      {/* Protected routes */}
      <Route element={<PrivateLayout />}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />

        {/* Core Admin & Operational Views */}
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/clients" element={<ClientsPage />} />
        <Route path="/clients/import" element={<ClientImportPage />} />
        <Route path="/clients/:clientId" element={<ClientDetailPage />} />
        <Route path="/templates" element={<TemplatesPage />} />
        <Route path="/templates/:templateId" element={<TemplateDetailPage />} />
        <Route path="/campaigns" element={<CampaignsPage />} />
        <Route path="/campaigns/new" element={<CampaignCreatePage />} />
        <Route path="/campaigns/:campaignId" element={<CampaignDetailPage />} />
        <Route path="/billing" element={<BillingPage />} />
        <Route path="/messages" element={<CustomMessagesPage />} />
        <Route path="/birthdays" element={<BirthdayWishesPage />} />
        <Route path="/auto-replies" element={<AutoRepliesPage />} />
        <Route
          path="/settings"
          element={
            <SuperAdminGuard>
              <SettingsPage />
            </SuperAdminGuard>
          }
        />

        {/* Super Admin Exclusive Views */}
        <Route
          path="/analytics"
          element={
            <SuperAdminGuard>
              <AnalyticsPage />
            </SuperAdminGuard>
          }
        />
        <Route
          path="/audit"
          element={
            <SuperAdminGuard>
              <AuditPage />
            </SuperAdminGuard>
          }
        />
      </Route>

      {/* Fallback */}
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </Suspense>
  );
};
