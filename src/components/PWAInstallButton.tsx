import { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label="Install Krikbuzz Live app"
        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5 text-[var(--kb-turf-text)]" aria-hidden="true" />
        <span className="hidden sm:inline">Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Install on iOS"
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5 text-[var(--kb-turf-text)]" aria-hidden="true" />
          <span className="hidden sm:inline">Install App</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 shadow-xl">
              <h3 id="ios-install-title" className="text-base font-semibold text-[var(--kb-text)]">
                Install Krikbuzz Live on iOS
              </h3>
              <p className="mt-2 text-sm text-[var(--kb-text-body)]">
                1. Tap the <strong>Share</strong> icon in Safari.<br />
                2. Scroll down and select <strong>Add to Home Screen</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 min-h-[40px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] transition-colors"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
