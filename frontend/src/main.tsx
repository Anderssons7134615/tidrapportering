import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { RefreshCw, X } from 'lucide-react';
import { MotionConfig } from 'framer-motion';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import App from './App';
import { useAuthStore } from './stores/authStore';
import AppErrorBoundary from './components/AppErrorBoundary';
import { appRoutes } from './appRoutes';
import './index.css';
import './workspaceMotion.css';

const APP_UPDATE_EVENT = 'tidapp:update-ready';
let updateAvailable = false;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    updateAvailable = true;
    window.dispatchEvent(new Event(APP_UPDATE_EVENT));
  });

  window.addEventListener('load', () => {
    const checkForUpdate = () => {
      navigator.serviceWorker.getRegistration().then((registration) => {
        registration?.update().catch(() => {});
      });
    };

    checkForUpdate();
    setInterval(checkForUpdate, 5 * 60 * 1000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
  });
}

function AppUpdateNotice() {
  const [visible, setVisible] = useState(updateAvailable);

  useEffect(() => {
    const showNotice = () => setVisible(true);
    if (updateAvailable) showNotice();
    window.addEventListener(APP_UPDATE_EVENT, showNotice);
    return () => window.removeEventListener(APP_UPDATE_EVENT, showNotice);
  }, []);

  if (!visible) return null;

  return (
    <div className="app-update-notice" role="status" aria-live="polite">
      <button type="button" onClick={() => setVisible(false)} className="app-update-dismiss" aria-label="Stäng uppdateringsmeddelande" title="Stäng">
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
      <div>
        <p className="font-semibold">En ny version är klar</p>
        <p className="mt-1 text-sm text-white/75">Ladda om när du har sparat det du arbetar med.</p>
      </div>
      <button type="button" onClick={() => window.location.reload()} className="app-update-action">
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        Ladda om
      </button>
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 1,
    },
  },
});

const authScope = (state: ReturnType<typeof useAuthStore.getState>) => `${state.user?.companyId}:${state.user?.id}:${state.user?.role}`;
useAuthStore.subscribe((state, previous) => {
  if (authScope(state) !== authScope(previous) || (!state.token && previous.token)) {
    queryClient.clear();
  }
});

// Keep the existing route tree; the data router supplies reliable navigation
// blocking for unsaved invoice forms, including the browser's Back button.
const router = createBrowserRouter(appRoutes(<App />));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <AppErrorBoundary>
          <RouterProvider router={router} />
        </AppErrorBoundary>
      </MotionConfig>
      <AppUpdateNotice />
      <Toaster
        position="top-center"
        toastOptions={{
          duration: 3000,
          style: {
            background: '#ffffff',
            color: '#26303e',
            border: '1px solid #dfe4eb',
            fontSize: '13px',
            borderRadius: '10px',
            boxShadow: '0 4px 20px #20293812',
          },
        }}
      />
    </QueryClientProvider>
  </React.StrictMode>
);
