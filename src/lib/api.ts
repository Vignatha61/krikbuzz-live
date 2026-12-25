import type {
  BallDTO,
  ChatMessageDTO,
  CricketSyncStatusDTO,
  LeaderboardEntryDTO,
  MatchDetailDTO,
  MatchSummaryDTO,
  PredictionBucket,
  PredictionDTO,
  PublicUser,
} from '../shared/types.ts';
import { parseRetryAfterMs } from './realtime.ts';

let authTokenMemory: string | null = null;

export function setAuthToken(token: string | null): void {
  authTokenMemory = token;
}

export function getAuthToken(): string | null {
  return authTokenMemory;
}

export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown> | null;
  readonly retryAfterMs: number | null;
  constructor(
    status: number,
    message: string,
    data: Record<string, unknown> | null = null,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.status = status;
    this.data = data;
    this.retryAfterMs = retryAfterMs;
  }
}

const DEFAULT_TIMEOUT_MS = 12_000;
const inFlightGets = new Map<string, Promise<unknown>>();

export function clearInFlightRequestsForTests(): void {
  inFlightGets.clear();
}

function deduplicatedGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const existing = inFlightGets.get(path) as Promise<T> | undefined;
  const sharedPromise =
    existing ??
    apiRequest<T>(path).finally(() => {
      if (inFlightGets.get(path) === sharedPromise) {
        inFlightGets.delete(path);
      }
    });

  if (!existing) {
    inFlightGets.set(path, sharedPromise);
  }

  if (!signal) {
    return sharedPromise;
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    sharedPromise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function apiRequest<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers);
  if (typeof fetchInit.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (authTokenMemory) {
    headers.set('Authorization', `Bearer ${authTokenMemory}`);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const forwardAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(path, { ...fetchInit, headers, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new ApiError(504, 'Request timed out. Please try again.');
    }
    throw err;
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', forwardAbort);
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const headerRetryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const bodyRetryAfterMs =
      obj && typeof obj.retryAfterMs === 'number' && Number.isFinite(obj.retryAfterMs)
        ? Math.max(500, Math.min(120_000, Math.round(obj.retryAfterMs)))
        : null;
    const retryAfterMs = headerRetryAfterMs ?? bodyRetryAfterMs;
    const errMsg =
      obj && typeof obj.error === 'string'
        ? obj.error
        : res.status === 429
          ? 'Too many requests. Backing off before retrying.'
          : res.status === 502 || res.status === 503 || res.status === 504
            ? 'Service temporarily unavailable.'
            : `Request failed (${res.status})`;
    throw new ApiError(res.status, errMsg, obj, retryAfterMs);
  }

  return payload as T;
}

export interface SignupVerificationResponse {
  verificationRequired: boolean;
  email: string;
  emailSent: boolean;
  emailConfigured: boolean;
  emailError?: string;
  emailErrorCode?: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
  message: string;
}

export const api = {
  health: () => apiRequest<{ status: string }>('/api/health'),

  signup: (body: { email: string; password: string; name: string }) =>
    apiRequest<SignupVerificationResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  verifySignupOtp: (body: { email: string; otp: string }) =>
    apiRequest<{ token: string; user: PublicUser }>('/api/auth/verify-signup-otp', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  resendSignupOtp: (body: { email: string }) =>
    apiRequest<{
      emailSent?: boolean;
      emailConfigured: boolean;
      emailError?: string;
      emailErrorCode?: string;
      expiresInSeconds?: number;
      cooldownSeconds: number;
      message: string;
    }>('/api/auth/resend-signup-otp', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  login: (body: { email: string; password: string }) =>
    apiRequest<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  changePassword: (body: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    apiRequest<{ message: string; token: string; user: PublicUser }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  forgotPassword: (body: { email: string }) =>
    apiRequest<{
      message: string;
      emailConfigured: boolean;
      emailSent?: boolean;
      emailError?: string;
      emailErrorCode?: string;
      expiresInSeconds: number;
      cooldownSeconds: number;
    }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  verifyResetOtp: (body: { email: string; otp: string }) =>
    apiRequest<{ resetToken: string; expiresInSeconds: number }>('/api/auth/verify-reset-otp', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  resetPassword: (body: { resetToken: string; newPassword: string; confirmPassword: string }) =>
    apiRequest<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  googleStatus: () =>
    apiRequest<{ configured: boolean; redirectUri: string }>('/api/auth/google/status'),

  googleAuthUrl: () =>
    apiRequest<{
      url: string;
      callbackOrigin?: string;
      crossOrigin?: boolean;
      clientProof?: string;
    }>('/api/auth/google/url', {
      credentials: 'include',
    }),

  claimGoogleSession: (proof?: string) =>
    apiRequest<{ token: string; user: PublicUser }>('/api/auth/google/session', {
      method: 'POST',
      credentials: 'include',
      ...(proof ? { body: JSON.stringify({ proof }) } : {}),
    }),

  firebaseSession: (idToken: string) =>
    apiRequest<{ token: string; user: PublicUser }>('/api/auth/firebase-session', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    }),

  me: () => apiRequest<{ user: PublicUser }>('/api/auth/me'),

  getMatches: (signal?: AbortSignal) =>
    deduplicatedGet<{ matches: MatchSummaryDTO[] }>('/api/matches', signal),

  getMatch: (id: string, signal?: AbortSignal) =>
    deduplicatedGet<{ match: MatchDetailDTO }>(`/api/matches/${encodeURIComponent(id)}`, signal),

  getBalls: (
    id: string,
    since = 0,
    options?: { limit?: number; cycle?: number; signal?: AbortSignal },
  ) => {
    const limitParam = options?.limit ? `&limit=${options.limit}` : '';
    const cycleParam =
      typeof options?.cycle === 'number' && options.cycle > 0 ? `&cycle=${options.cycle}` : '';
    return apiRequest<{ balls: BallDTO[]; hasMore?: boolean }>(
      `/api/matches/${encodeURIComponent(id)}/balls?since=${since}${limitParam}${cycleParam}`,
      { signal: options?.signal },
    );
  },

  getPredictions: (id: string) =>
    apiRequest<{ predictions: PredictionDTO[] }>(`/api/matches/${encodeURIComponent(id)}/predictions`),

  submitPrediction: (id: string, body: { innings: number; over: number; bucket: PredictionBucket }) =>
    apiRequest<{ prediction: PredictionDTO }>(`/api/matches/${encodeURIComponent(id)}/predictions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getLeaderboard: (id: string) =>
    apiRequest<{ leaderboard: LeaderboardEntryDTO[] }>(
      `/api/matches/${encodeURIComponent(id)}/leaderboard`,
    ),

  getChat: (id: string) =>
    apiRequest<{ messages: ChatMessageDTO[] }>(`/api/matches/${encodeURIComponent(id)}/chat`),

  sendChat: (id: string, text: string) =>
    apiRequest<{ message: ChatMessageDTO }>(`/api/matches/${encodeURIComponent(id)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  askMatch: (id: string, question: string) =>
    apiRequest<{ answer: string; refused: boolean }>(`/api/matches/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  getCricketStatus: () => apiRequest<CricketSyncStatusDTO>('/api/cricket/status'),

  syncCricketData: (options?: { force?: boolean }) =>
    apiRequest<{
      synced: number;
      skipped: boolean;
      reason?: string;
      status: CricketSyncStatusDTO;
    }>('/api/cricket/sync', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  simulateBall: (id: string) =>
    apiRequest<{ ball: BallDTO; match: MatchSummaryDTO }>(
      `/api/matches/${encodeURIComponent(id)}/simulate`,
      { method: 'POST' },
    ),

  getPushConfig: () =>
    apiRequest<{ configured: boolean; publicKey: string | null }>('/api/push/config'),

  getPushStatus: () =>
    apiRequest<{
      configured: boolean;
      subscribed: boolean;
      subscriptionCount: number;
      publicKey: string | null;
    }>('/api/push/status'),

  subscribePush: (subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }) =>
    apiRequest<{ subscribed: boolean; endpoint: string }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),

  unsubscribePush: (endpoint?: string) =>
    apiRequest<{ subscribed: boolean; removedCount: number }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify(endpoint ? { endpoint } : {}),
    }),
};

