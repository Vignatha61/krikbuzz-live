import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Eye, EyeOff, KeyRound, ShieldCheck, X } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { getPasswordStrengthChecks, validatePasswordStrength } from '../shared/password.ts';
import type { PublicUser } from '../shared/types.ts';

interface AccountSettingsModalProps {
  open: boolean;
  user: PublicUser | null;
  onClose: () => void;
  onPasswordChanged: (token: string, user: PublicUser) => void;
}

export function AccountSettingsModal({
  open,
  user,
  onClose,
  onPasswordChanged,
}: AccountSettingsModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const prevOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Only reset form state when the modal transitions from closed to open
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
      setError(null);
      setSuccess(null);
    }
    prevOpenRef.current = open;
  }, [open]);

  // Escape key handler: uses onCloseRef to prevent re-attaching or re-rendering on prop identity changes
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!open || !user) return null;

  const strengthChecks = getPasswordStrengthChecks(newPassword);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      setError(strength.error ?? 'Choose a stronger password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from your current password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.changePassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess(res.message);
      onPasswordChanged(res.token, res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--kb-backdrop)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-settings-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-6 text-[var(--kb-text-body)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2
              id="account-settings-title"
              className="text-xl font-bold tracking-tight text-[var(--kb-text)]"
            >
              Account settings
            </h2>
            <p className="mt-1 text-sm text-[var(--kb-text-muted)]">
              Manage your security and password.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account settings"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)] transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-5 rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[var(--kb-text)]">{user.name}</p>
              <p className="truncate text-xs text-[var(--kb-text-muted)]">{user.email}</p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="rounded-md border border-[var(--kb-border)] bg-[var(--kb-surface)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--kb-text-body)]">
                {user.role}
              </span>
              {(user.authProvider === 'google' || user.authProvider === 'both') && (
                <span className="rounded-md border border-[var(--kb-border)] bg-[var(--kb-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--kb-text-body)]">
                  Google
                </span>
              )}
              {user.emailVerified !== false && (
                <span
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--kb-turf-border)] bg-[var(--kb-turf-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--kb-turf-text)]"
                  title="Email verified"
                >
                  <ShieldCheck className="h-3 w-3" />
                  Verified
                </span>
              )}
            </div>
          </div>
          {user.authProvider === 'google' && (
            <p className="mt-2.5 text-[11px] leading-relaxed text-[var(--kb-text-muted)]">
              This account signs in with Google. To add a password for email sign-in, use{' '}
              <span className="font-medium text-[var(--kb-text-body)]">Forgot password</span> on the
              sign-in screen.
            </p>
          )}
        </div>

        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-[var(--kb-text)]">
          <KeyRound className="h-4 w-4 text-[var(--kb-accent-text)]" />
          Change password
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="settings-current-pw"
              className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
            >
              Current password
            </label>
            <div className="relative">
              <input
                id="settings-current-pw"
                name="currentPassword"
                type={showCurrent ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter your current password"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] pl-3.5 pr-11 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)]"
              >
                {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="settings-new-pw"
              className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
            >
              New password
            </label>
            <div className="relative">
              <input
                id="settings-new-pw"
                name="newPassword"
                type={showNew ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Create a strong password"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] pl-3.5 pr-11 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? 'Hide new password' : 'Show new password'}
                className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)]"
              >
                {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {newPassword.length > 0 && (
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

          <div>
            <label
              htmlFor="settings-confirm-pw"
              className="mb-1.5 block text-xs font-medium text-[var(--kb-text-body)]"
            >
              Confirm new password
            </label>
            <div className="relative">
              <input
                id="settings-confirm-pw"
                name="confirmPassword"
                type={showConfirm ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your new password"
                className="min-h-[44px] w-full rounded-lg border border-[var(--kb-border)] bg-[var(--kb-input-bg)] pl-3.5 pr-11 text-sm text-[var(--kb-text)] placeholder-[var(--kb-text-subtle)] outline-none focus:outline-none focus:border-[var(--kb-text-muted)] focus:ring-1 focus:ring-[var(--kb-text-muted)]"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--kb-text-muted)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)]"
              >
                {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-error-text)]"
            >
              {error}
            </div>
          )}

          {success && (
            <div
              role="status"
              className="rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3.5 py-2.5 text-sm text-[var(--kb-success-text)]"
            >
              {success}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 transition-colors"
          >
            {submitting ? 'Updating password...' : 'Update password'}
          </button>
          <p className="text-[11px] leading-relaxed text-[var(--kb-text-subtle)]">
            Updating your password automatically signs out all other active sessions.
          </p>
        </form>
      </div>
    </div>
  );
}
