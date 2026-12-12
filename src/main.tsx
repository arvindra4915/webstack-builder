import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (import.meta.env.PROD) {
  const hadController =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
    let reloadingForSwUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloadingForSwUpdate) return;
      reloadingForSwUpdate = true;
      try {
        const key = 'rackstock_sw_reload_at';
        const last = Number(window.sessionStorage.getItem(key) || '0');
        const now = Date.now();
        if (!last || now - last > 15000) {
          window.sessionStorage.setItem(key, String(now));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    });
  }

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      window.dispatchEvent(
        new CustomEvent('rackstock:pwa-update-available', {
          detail: { updateSW },
        })
      );
    },
    onRegisteredSW(_swUrl, r) {
      if (!r) return;
      const checkForUpdate = () => {
        void r.update().catch(() => {
          // Ignore transient offline/network check errors
        });
      };
      checkForUpdate();
      setInterval(checkForUpdate, 5 * 60 * 1000);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkForUpdate();
          }
        });
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('online', checkForUpdate);
      }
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
    </MotionConfig>
  </ErrorBoundary>
);
