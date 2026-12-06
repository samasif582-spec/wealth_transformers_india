import React, { useEffect, useState } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from './router';
import { ToastContainer } from './components/ui/Toast';
import { BrandSplashScreen } from './components/brand/BrandSplashScreen';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { useAuthStore } from './stores/auth.store';

export default function App(): React.ReactElement {
  useEffect(() => {
    void useAuthStore.getState().hydrateSession();
  }, []);
  const [showSplash, setShowSplash] = useState<boolean>(() => {
    if (useAuthStore.getState().isAuthenticated) return false;
    try {
      return window.sessionStorage.getItem('wt_splash_shown') !== '1';
    } catch {
      return false;
    }
  });

  const handleSplashComplete = () => {
    try {
      window.sessionStorage.setItem('wt_splash_shown', '1');
    } catch {
      // ignore
    }
    setShowSplash(false);
  };

  return (
    <BrowserRouter>
      <ErrorBoundary>
        {showSplash && <BrandSplashScreen onComplete={handleSplashComplete} />}
        <AppRoutes />
        <ToastContainer />
      </ErrorBoundary>
    </BrowserRouter>
  );
}
