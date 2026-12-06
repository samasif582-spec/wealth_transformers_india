import React, { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuthStore } from '../stores/auth.store';
import { SideNav } from './SideNav';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { ShieldCheck, Wifi } from 'lucide-react';
import { apiClient } from '../lib/api-client';

export const PrivateLayout: React.FC = () => {
  const { isAuthenticated, isHydrating } = useAuthStore();
  const [healthLabel, setHealthLabel] = useState<'Checking...' | 'API Connected' | 'Degraded' | 'Offline'>('Checking...');

  useEffect(() => {
    let active = true;
    apiClient
      .get('/health')
      .then((res) => {
        if (!active) return;
        setHealthLabel(res.data?.status === 'healthy' ? 'API Connected' : 'Degraded');
      })
      .catch(() => {
        if (active) setHealthLabel('Offline');
      });
    return () => {
      active = false;
    };
  }, []);

  if (isHydrating) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F5F7] dark:bg-[#0D0E12]">
        <div className="w-7 h-7 border-2 border-[#0071E3] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="flex min-h-screen bg-[#F5F5F7] dark:bg-[#0D0E12] text-slate-900 dark:text-slate-100 transition-colors duration-200">
      <SideNav />
      <div className="flex-1 flex flex-col min-w-0">
        {/* macOS Unified Top Titlebar Header */}
        <header className="sticky top-0 z-30 px-8 py-3 bg-[#F5F5F7]/80 dark:bg-[#0D0E12]/80 backdrop-blur-2xl border-b border-black/[0.04] dark:border-white/[0.06] flex items-center justify-between transition-colors">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.7)]" />
              Meta Cloud API v22.0
            </span>
            <span className="hidden sm:inline-block text-[11px] text-slate-400 dark:text-slate-500 font-medium">
              SEBI Compliant Outbound Dispatch Active
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-1.5 font-medium text-[11px]">
              <ShieldCheck className="w-3.5 h-3.5 text-apple-blue dark:text-apple-blue-dark" />
              <span>DPDP Enforced</span>
            </div>
            <div className="flex items-center gap-1.5 font-medium text-[11px]">
              <Wifi className={`w-3.5 h-3.5 ${healthLabel === 'API Connected' ? 'text-emerald-500' : healthLabel === 'Degraded' ? 'text-amber-500' : 'text-rose-500'}`} />
              <span>{healthLabel}</span>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 p-8 overflow-y-auto">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
};
