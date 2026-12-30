import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { SeasonalEventEffect } from './components/SeasonalEventEffect.tsx';
import './index.css';

if (import.meta.env.PROD && typeof window !== 'undefined') {
  let isAutoReloading = false;
  const triggerAutoReload = () => {
    if (isAutoReloading) return;
    try {
      const key = 'rackstock_sw_auto_reload_at';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      const now = Date.now();
      if (last && now - last < 15000) {
        return;
      }
      window.sessionStorage.setItem(key, String(now));
    } catch {
      // Proceed even if sessionStorage is restricted
    }
    isAutoReloading = true;
    window.location.reload();
  };

  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) {
        triggerAutoReload();
      }
    });
  }

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void updateSW(true)
        .catch(() => {})
        .finally(() => {
          triggerAutoReload();
        });
    },
    onRegisteredSW(_swUrl, r) {
      if (!r) return;
      const checkForUpdate = () => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        void r.update().catch(() => {
          // Ignore transient offline/network check errors
        });
      };
      checkForUpdate();
      setInterval(checkForUpdate, 5 * 60 * 1000);
      window.addEventListener('focus', checkForUpdate);
      window.addEventListener('online', checkForUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
    },
  });
} else if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((registrations) => {
      for (const registration of registrations) {
        void registration.unregister();
      }
    })
    .catch(() => {
      // Ignore cleanup errors in restricted/sandboxed preview frames
    });
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const key = 'rackstock_chunk_reload_at';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      const now = Date.now();
      if (!last || now - last > 15000) {
        window.sessionStorage.setItem(key, String(now));
        window.location.reload();
      }
    } catch {
      // Avoid infinite reload loops when sessionStorage is blocked
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <MotionConfig reducedMotion="user">
      <App />
      <SeasonalEventEffect />
    </MotionConfig>
  </ErrorBoundary>
);
