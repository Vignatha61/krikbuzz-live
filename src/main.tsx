import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __krikbuzzUpdateSW?: (reloadPage?: boolean) => Promise<void>;
  }
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      window.dispatchEvent(new CustomEvent('krikbuzz:sw-need-refresh'));
    },
    onOfflineReady() {
      window.dispatchEvent(new CustomEvent('krikbuzz:sw-offline-ready'));
    },
  });
  window.__krikbuzzUpdateSW = updateSW;
}

createRoot(document.getElementById('root')!).render(<App />);
