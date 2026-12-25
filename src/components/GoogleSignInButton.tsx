import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import type { PublicUser } from '../shared/types.ts';

interface GoogleSignInButtonProps {
  onAuthenticated: (token: string, user: PublicUser) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}

function GoogleLogo() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export function GoogleSignInButton({
  onAuthenticated,
  onError,
  disabled = false,
}: GoogleSignInButtonProps) {
  const [connecting, setConnecting] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const claimSession = useCallback(async (silentIfMissing: boolean) => {
    try {
      const session = await api.claimGoogleSession();
      onAuthenticated(session.token, session.user);
    } catch (err) {
      if (silentIfMissing && err instanceof ApiError && err.status === 401) {
        return;
      }
      onError(err instanceof ApiError ? err.message : 'Unable to complete Google sign-in.');
    }
  }, [onAuthenticated, onError]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Strictly accept same-origin messages only from the opened OAuth popup
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      const data = event.data as { type?: string; error?: string } | null;
      if (data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        void claimSession(false);
      } else if (data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        onError(data.error || 'Google sign-in failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [claimSession, onError, stopPolling]);

  const handleClick = async () => {
    setConnecting(true);
    try {
      const { url } = await api.googleAuthUrl();
      const width = 520;
      const height = 660;
      const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
      const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
      const popup = window.open(
        url,
        'krikbuzz_google_oauth',
        `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`,
      );

      if (!popup) {
        setConnecting(false);
        onError('Please allow popups for this site to continue with Google.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        // Handle COOP severing window.opener or user cancelling manually
        void claimSession(true);
      }, 500);
    } catch (err) {
      setConnecting(false);
      onError(err instanceof ApiError ? err.message : 'Unable to start Google sign-in.');
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={disabled || connecting}
      className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-4 py-2.5 text-sm font-semibold text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] disabled:opacity-60 transition-colors"
    >
      <GoogleLogo />
      <span>{connecting ? 'Connecting to Google...' : 'Continue with Google'}</span>
    </button>
  );
}
