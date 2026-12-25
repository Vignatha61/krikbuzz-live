import { useEffect, useRef, useState } from 'react';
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
  const activeRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const callbacks = useRef({ onAuthenticated, onError });
  callbacks.current = { onAuthenticated, onError };

  useEffect(() => () => {
    activeRef.current = false;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    popupRef.current?.close();
  }, []);

  const handleClick = async () => {
    if (activeRef.current) return;
    // Open synchronously during the click to avoid popup blockers.
    const popup = window.open('about:blank', 'krikbuzz_google_oauth',
      'width=520,height=660,resizable=yes,scrollbars=yes');
    if (!popup) {
      onError('Please allow popups for this site to continue with Google.');
      return;
    }
    popupRef.current = popup;
    activeRef.current = true;
    setConnecting(true);
    const finish = () => {
      activeRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      popupRef.current = null;
      setConnecting(false);
    };
    try {
      const { url, clientProof } = await api.googleAuthUrl();
      if (!activeRef.current) { popup.close(); return; }
      if (!clientProof) throw new Error('Missing sign-in proof.');
      popup.location.href = url;
      // The proof stays in this tab; no third-party cookie or opener is required.
      const deadline = Date.now() + 100_000;
      const poll = async () => {
        if (!activeRef.current) return;
        try {
          const session = await api.claimGoogleSession(clientProof);
          if (!activeRef.current) return;
          finish();
          popup.close();
          callbacks.current.onAuthenticated(session.token, session.user);
        } catch (err) {
          if (!activeRef.current) return;
          if (err instanceof ApiError && err.status === 401 && Date.now() < deadline && !popup.closed) {
            timerRef.current = window.setTimeout(() => void poll(), 6000);
            return;
          }
          finish();
          popup.close();
          callbacks.current.onError(err instanceof ApiError && err.status !== 401
            ? err.message : 'Google sign-in did not complete or expired. Please try again.');
        }
      };
      timerRef.current = window.setTimeout(() => void poll(), 2000);
    } catch (err) {
      if (!activeRef.current) return;
      finish();
      popup.close();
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
