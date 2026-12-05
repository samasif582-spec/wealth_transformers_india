import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface RetryBannerProps {
  message?: string;
  onRetry: () => void;
  isRetrying?: boolean;
}

export const RetryBanner: React.FC<RetryBannerProps> = ({
  message = 'Unable to reach server — showing cached data. Server may be waking up.',
  onRetry,
  isRetrying = false,
}) => (
  <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs font-medium">
    <div className="flex items-center gap-2 min-w-0">
      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
      <span className="truncate">{message}</span>
    </div>
    <button
      type="button"
      onClick={onRetry}
      disabled={isRetrying}
      className="px-3 py-1 rounded-full bg-amber-500/20 hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 font-semibold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:opacity-50"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
      {isRetrying ? 'Retrying...' : 'Retry'}
    </button>
  </div>
);
