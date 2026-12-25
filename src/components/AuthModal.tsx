import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Eye, EyeOff, MailCheck, X } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import {
  auth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
  isFirebaseConfigured,
} from '../lib/firebase.ts';
import { getPasswordStrengthChecks, validatePasswordStrength } from '../shared/password.ts';
import type { PublicUser } from '../shared/types.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';

type AuthView = 'login' | 'signup' | 'verify-email' | 'forgot';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'signup';
  onClose: () => void;
  onAuthenticated: (token: string, user: PublicUser) => void;
}

export function AuthModal({
  open,
  initialMode = 'login',
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [view, setView] = useState<AuthView>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setView(initialMode);
    setError(null);
    setInfo(null);
    setPassword('');
    setShowPassword(false);
    setCooldown(0);
  }, [initialMode, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const interval = window.setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [cooldown]);

  if (!open) return null;

  const strengthChecks = getPasswordStrengthChecks(password);

  const switchView = (next: AuthView) => {
    setView(next);
    setError(null);
    setInfo(null);
    setShowPassword(false);
  };

  const handleLoginSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);

    const trimmedEmail = email.trim().toLowerCase();
    const currentPassword = password;

    try {
      // 1. Try Firebase Authentication first
      let firebaseUserFound = false;
      try {
        const userCredential = await signInWithEmailAndPassword(auth, trimmedEmail, currentPassword);
        firebaseUserFound = true;

        if (!userCredential.user.emailVerified) {
          await signOut(auth);
          setError(
            'Your email address has not been verified yet. Please check your inbox for the verification link.',
          );
          setInfo(null);
          return;
        }

        // Email is verified! Exchange ID token for backend JWT
        const idToken = await userCredential.user.getIdToken(true);
        const session = await api.firebaseSession(idToken);
        setPassword('');
        onAuthenticated(session.token, session.user);
        onClose();
        return;
      } catch (fbErr: any) {
        if (firebaseUserFound) throw fbErr;
        const code = fbErr?.code;

        // If user not in Firebase or invalid credential, fall back to existing Neon accounts (e.g. admin@krikbuzz.test)
        if (
          code === 'auth/user-not-found' ||
          code === 'auth/invalid-credential' ||
          !isFirebaseConfigured()
        ) {
          try {
            const response = await api.login({ email: trimmedEmail, password: currentPassword });
            setPassword('');
            onAuthenticated(response.token, response.user);
            onClose();
            return;
          } catch (localErr) {
            if (
              localErr instanceof ApiError &&
              localErr.status === 403 &&
              localErr.data?.verificationRequired
            ) {
              setError('Please verify your email address before signing in.');
            } else {
              setError('Invalid email or password.');
            }
            return;
          }
        }

        if (code === 'auth/wrong-password') {
          setError('Invalid email or password.');
        } else if (code === 'auth/too-many-requests') {
          setError('Too many failed sign-in attempts. Please wait a moment or reset your password.');
        } else {
          setError(fbErr?.message || 'Unable to sign in.');
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignupSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setInfo(null);

    const check = validatePasswordStrength(password);
    if (!check.valid) {
      setError(check.error ?? 'Choose a stronger password.');
      return;
    }

    setSubmitting(true);
    const trimmedEmail = email.trim().toLowerCase();

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
      if (name.trim()) {
        try {
          await updateProfile(userCredential.user, { displayName: name.trim() });
        } catch {
          // ignore non-fatal profile update error
        }
      }

      // Send Firebase email verification directly (no Resend dependency)
      await sendEmailVerification(userCredential.user);
      await signOut(auth);

      setCooldown(60);
      setInfo(
        `A verification email has been sent to ${trimmedEmail}. Please click the link in the email to activate your account.`,
      );
      setView('verify-email');
    } catch (err: any) {
      console.error('[firebase] Signup failed:', err);
      const code = err?.code;
      if (code === 'auth/email-already-in-use') {
        setError('An account with this email address already exists. Please sign in or reset your password.');
      } else if (code === 'auth/invalid-email') {
        setError('Please enter a valid email address.');
      } else if (code === 'auth/weak-password') {
        setError('Password is too weak. Please choose a stronger password.');
      } else if (code === 'auth/too-many-requests') {
        setError('Too many requests. Please wait a moment before trying again.');
      } else {
        setError(err?.message || 'Failed to create account.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (cooldown > 0 || resending) return;
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setError('Please enter your email address on the Sign In tab.');
      return;
    }

    setError(null);
    setInfo(null);
    setResending(true);

    try {
      if (password) {
        const userCredential = await signInWithEmailAndPassword(auth, trimmedEmail, password);
        await sendEmailVerification(userCredential.user);
        await signOut(auth);
      } else {
        setError('Please enter your password on the Sign In tab to resend the verification link.');
        setResending(false);
        return;
      }
      setCooldown(60);
      setInfo(`A new verification link has been sent to ${trimmedEmail}.`);
    } catch (err: any) {
      console.error('[firebase] Resend verification failed:', err);
      const code = err?.code;
      if (code === 'auth/too-many-requests') {
        setError('Too many requests. Please wait a moment before trying again.');
        setCooldown(60);
      } else {
        setError(err?.message || 'Unable to resend verification email.');
      }
    } finally {
      setResending(false);
    }
  };

  const handleForgotSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setInfo(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }

    setSubmitting(true);
    try {
      // Firebase password reset directly (no Resend dependency)
      await sendPasswordResetEmail(auth, trimmedEmail);
      setCooldown(60);
      setInfo(
        `A password reset link has been sent to ${trimmedEmail}. Please check your email inbox to reset your password.`,
      );
    } catch (err: any) {
      console.error('[firebase] Password reset failed:', err);
      const code = err?.code;
      if (code === 'auth/user-not-found') {
        setCooldown(60);
        setInfo(`If an account exists for ${trimmedEmail}, a password reset link has been sent.`);
      } else if (code === 'auth/invalid-email') {
        setError('Please enter a valid email address.');
      } else if (code === 'auth/too-many-requests') {
        setError('Too many requests. Please wait a moment before trying again.');
        setCooldown(60);
      } else {
        setError(err?.message || 'Unable to send password reset email.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const titleByView: Record<AuthView, string> = {
    login: 'Sign in to Krikbuzz Live',
    signup: 'Create fan account',
    'verify-email': 'Verify your email',
    forgot: 'Reset your password',
  };

  const subtitleByView: Record<AuthView, string> = {
    login: 'Join predictions, climb the leaderboard, and post in fan chat.',
    signup: 'New accounts require email verification and start with the fan role.',
    'verify-email': `We sent a verification link to ${email || 'your email'}. Check your inbox to activate your account.`,
    forgot: 'Enter your email address and we will send a password reset link to your inbox.',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--kb-backdrop)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-dialog-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-6 text-[var(--kb-text-body)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="auth-dialog-title"
              className="text-xl font-bold tracking-tight text-[var(--kb-text)]"
            >
              {titleByView[view]}
            </h2>
            <p className="mt-1 text-sm text-[var(--kb-text-muted)]">{subtitleByView[view]}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)] transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {(view === 'login' || view === 'signup') && (
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-input-bg)] p-1">
            <button
              type="button"
              onClick={() => switchView('login')}
              className={`min-h-[40px] rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                view === 'login'
                  ? 'bg-[var(--kb-accent)] text-white'
                  : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => switchView('signup')}
              className={`min-h-[40px] rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                view === 'signup'
                  ? 'bg-[var(--kb-accent)] text-white'
                  : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
              }`}
            >
              Sign up
            </button>
          </div>
        )}

        {(view === 'login' || view === 'signup') && (
          <div className="mb-5 space-y-4">
            <GoogleSignInButton
              disabled={submitting}
              onAuthenticated={(token, nextUser) => {
                setError(null);
                setInfo(null);
                onAuthenticated(token, nextUser);
                onClose();
              }}
              onError={(msg) => {
                setInfo(null);
                setError(msg);
              }}
            />
            <div className="relative flex items-center gap-3">
              <div className="h-px flex-1 bg-[var(--kb-divider)]" />
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--kb-text-subtle)]">
                or continue with email
              </span>
              <div className="h-px flex-1 bg-[var(--kb-divider)]" />
            </div>
          </div>
        )}

        {(view === 'verify-email' || view === 'forgot') && (
          <button
            type="button"
            onClick={() => switchView('login')}
            className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--kb-text-muted)] hover:text-[var(--kb-text)] transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to sign in
          </button>
        )}

        {view === 'login' && (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="auth-email"
                className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
              >
                Email address
              </label>
              <input
                id="auth-email"
                key="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="fan@example.com"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-[var(--kb-text-body)]"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => switchView('forgot')}
                  className="text-xs font-medium text-[var(--kb-accent-text)] hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  key="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] pl-3.5 pr-11 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {info && (
              <div
                role="status"
                className="rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-success-text)]"
              >
                {info}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 transition-colors"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        )}

        {view === 'signup' && (
          <form onSubmit={handleSignupSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="auth-name"
                className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
              >
                Display name
              </label>
              <input
                id="auth-name"
                key="signup-name"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Rohan Kulkarni"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
            </div>

            <div>
              <label
                htmlFor="auth-signup-email"
                className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
              >
                Email address
              </label>
              <input
                id="auth-signup-email"
                key="signup-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="fan@example.com"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
            </div>

            <div>
              <label
                htmlFor="auth-signup-password"
                className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="auth-signup-password"
                  key="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Strong password (8+ chars)"
                  className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] pl-3.5 pr-11 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {password.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs" aria-label="Password strength requirements">
                  {strengthChecks.map((item) => (
                    <li
                      key={item.id}
                      className={`flex items-center gap-1.5 ${
                        item.met ? 'text-[var(--kb-turf-text)]' : 'text-[var(--kb-text-subtle)]'
                      }`}
                    >
                      <Check className={`h-3.5 w-3.5 ${item.met ? 'opacity-100' : 'opacity-30'}`} />
                      <span>{item.label}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 transition-colors"
            >
              {submitting ? 'Creating account...' : 'Create account & send verification link'}
            </button>
          </form>
        )}

        {view === 'verify-email' && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] p-4 text-xs leading-relaxed text-[var(--kb-success-text)]">
              <MailCheck className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-semibold text-sm">Check your inbox</p>
                <p className="mt-1">
                  We sent a verification link to <span className="font-semibold">{email}</span>. Please click the link to activate your account.
                </p>
              </div>
            </div>

            {info && (
              <div
                role="status"
                className="rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3.5 py-2.5 text-xs text-[var(--kb-success-text)]"
              >
                {info}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
              >
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={() => switchView('login')}
              className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] transition-colors"
            >
              I have verified my email, sign in
            </button>

            <div className="flex items-center justify-between text-xs text-[var(--kb-text-muted)]">
              <span>Didn&apos;t receive the email?</span>
              <button
                type="button"
                disabled={cooldown > 0 || resending}
                onClick={handleResendVerification}
                className="font-medium text-[var(--kb-accent-text)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--kb-text-subtle)] disabled:no-underline"
              >
                {resending
                  ? 'Sending...'
                  : cooldown > 0
                    ? `Resend in ${cooldown}s`
                    : 'Resend verification email'}
              </button>
            </div>
          </div>
        )}

        {view === 'forgot' && (
          <form onSubmit={handleForgotSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="auth-forgot-email"
                className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
              >
                Email address
              </label>
              <input
                id="auth-forgot-email"
                key="forgot-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="fan@example.com"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] px-3.5 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
            </div>

            {info && (
              <div
                role="status"
                className="rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3.5 py-2.5 text-xs text-[var(--kb-success-text)]"
              >
                {info}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || cooldown > 0}
              className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 transition-colors"
            >
              {submitting
                ? 'Sending reset link...'
                : cooldown > 0
                  ? `Wait ${cooldown}s to resend`
                  : 'Send password reset link'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
