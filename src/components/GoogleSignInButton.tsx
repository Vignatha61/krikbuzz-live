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
  const originRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const callbacks = useRef({ onAuthenticated, onError });
  callbacks.current = { onAuthenticated, onError };

  const finish = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    popupRef.current = null;
    originRef.current = null;
    setConnecting(false);
  };

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!popupRef.current || event.source !== popupRef.current ||
          event.origin !== originRef.current) return;
      const data = event.data as { type?: string; handoff?: string; error?: string } | null;
      if (data?.type === 'OAUTH_AUTH_ERROR') {
        finish();
        callbacks.current.onError(data.error || 'Google sign-in failed.');
      } else if (data?.type === 'OAUTH_AUTH_SUCCESS' && typeof data.handoff === 'string') {
        const proof = data.handoff;
        finish();
        void api.claimGoogleSession(proof).then(
          session => callbacks.current.onAuthenticated(session.token, session.user),
          err => callbacks.current.onError(err instanceof ApiError ? err.message : 'Unable to complete Google sign-in.'),
        );
      }
    };
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      popupRef.current?.close();
    };
  }, []);

  const handleClick = async () => {
    const popup = window.open('about:blank', 'krikbuzz_google_oauth',
      'width=520,height=660,resizable=yes,scrollbars=yes');
    if (!popup) { onError('Please allow popups for this site to continue with Google.'); return; }
    popupRef.current = popup;
    setConnecting(true);
    try {
      const { redirectUri, configured } = await api.googleStatus();
      if (!configured) throw new Error('Google sign-in is not configured.');
      const callbackOrigin = new URL(redirectUri).origin;
      originRef.current = callbackOrigin;
      popup.location.href = callbackOrigin + '/api/auth/google/start';
      const deadline = Date.now() + 10 * 60 * 1000;
      timerRef.current = window.setInterval(() => {
        // A cross-origin isolation policy can make a live popup appear closed.
        if (Date.now() > deadline) {
          finish();
          onError('Google sign-in timed out. Please try again.');
        }
      }, 1000);
    } catch (err) {
      popup.close();
      finish();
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
