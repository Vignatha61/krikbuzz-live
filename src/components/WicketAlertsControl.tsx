import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import type { PublicUser } from '../shared/types.ts';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function isWebPushBrowserSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

interface WicketAlertsControlProps {
  user: PublicUser | null;
  offline?: boolean;
  onOpenAuth: () => void;
}

export function WicketAlertsControl({
  user,
  offline = false,
  onOpenAuth,
}: WicketAlertsControlProps) {
  const supported = isWebPushBrowserSupported();
  const [configured, setConfigured] = useState<boolean>(true);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState<boolean>(false);
  const [permission, setPermission] = useState<NotificationPermission>(
    supported && typeof Notification !== 'undefined' ? Notification.permission : 'default',
  );
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const refreshPushState = useCallback(async () => {
    if (!supported) return;
    setPermission(Notification.permission);
    try {
      if (user) {
        const status = await api.getPushStatus();
        setConfigured(status.configured);
        setPublicKey(status.publicKey);
        setSubscribed(status.subscribed);
      } else {
        const cfg = await api.getPushConfig();
        setConfigured(cfg.configured);
        setPublicKey(cfg.publicKey);
        setSubscribed(false);
      }
    } catch {
      // Keep UI usable offline or if status check temporarily fails
    }
  }, [supported, user]);

  useEffect(() => {
    void refreshPushState();
  }, [refreshPushState]);

  const handleEnable = async () => {
    setStatusMessage(null);
    if (!supported) {
      setStatusMessage('Web Push is not supported in this browser.');
      return;
    }
    if (!user) {
      onOpenAuth();
      return;
    }
    if (offline) {
      setStatusMessage('Reconnect to the internet to enable wicket alerts.');
      return;
    }

    setBusy(true);
    try {
      // Request notification permission strictly on explicit user interaction
      const result = await Notification.requestPermission();
      setPermission(result);

      if (result === 'denied') {
        setStatusMessage(
          'Notification permission is blocked. Enable alerts in your browser site settings.',
        );
        return;
      }
      if (result !== 'granted') {
        setStatusMessage('Notification permission was dismissed.');
        return;
      }

      if (!configured || !publicKey) {
        setStatusMessage('Push alerts require server VAPID keys (not configured).');
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const json = subscription.toJSON();
      const endpoint = json.endpoint ?? subscription.endpoint;
      const p256dh = json.keys?.p256dh ?? '';
      const auth = json.keys?.auth ?? '';
      if (!endpoint || !p256dh || !auth) {
        setStatusMessage('Browser returned an incomplete push subscription.');
        return;
      }

      await api.subscribePush({
        endpoint,
        keys: { p256dh, auth },
      });
      setSubscribed(true);
      setStatusMessage('Wicket alerts enabled for live dismissals.');
    } catch (err) {
      setStatusMessage(
        err instanceof ApiError
          ? err.message
          : 'Unable to subscribe for push notifications.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setStatusMessage(null);
    setBusy(true);
    try {
      let endpoint: string | undefined;
      if (supported && navigator.serviceWorker) {
        const reg = await navigator.serviceWorker.getRegistration();
        const existingSub = await reg?.pushManager?.getSubscription();
        if (existingSub) {
          endpoint = existingSub.endpoint;
          await existingSub.unsubscribe().catch(() => {});
        }
      }
      await api.unsubscribePush(endpoint);
      setSubscribed(false);
      setStatusMessage('Wicket alerts disabled.');
    } catch (err) {
      setStatusMessage(
        err instanceof ApiError ? err.message : 'Unable to disable wicket alerts.',
      );
    } finally {
      setBusy(false);
    }
  };

  const statusText = !supported
    ? 'Unsupported browser'
    : permission === 'denied'
      ? 'Blocked in browser'
      : !configured
        ? 'Push unconfigured on server'
        : subscribed
          ? 'Wicket alerts active'
          : user
            ? 'Alerts off'
            : 'Sign in for alerts';

  return (
    <div className="flex flex-wrap items-center gap-2">
      {subscribed ? (
        <button
          type="button"
          onClick={() => void handleDisable()}
          disabled={busy}
          aria-pressed="true"
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3 py-1.5 text-xs font-medium text-[var(--kb-success-text)] hover:opacity-90 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{busy ? 'Updating...' : 'Disable wicket alerts'}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void handleEnable()}
          disabled={busy || !supported}
          aria-pressed="false"
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 py-1.5 text-xs font-medium text-[var(--kb-text)] hover:bg-[var(--kb-surface-hover)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <Bell className="h-3.5 w-3.5 text-[var(--kb-accent-text)]" aria-hidden="true" />
          <span>{busy ? 'Enabling...' : 'Enable wicket alerts'}</span>
        </button>
      )}

      <span
        aria-live="polite"
        className="text-xs text-[var(--kb-text-muted)]"
      >
        {statusMessage ?? statusText}
      </span>
    </div>
  );
}
