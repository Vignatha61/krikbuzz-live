import type { BallDTO } from '../shared/types.ts';

export type ConnectionState =
  | 'connecting'
  | 'live'
  | 'polling'
  | 'reconnecting'
  | 'unavailable';

export const STABLE_CONNECTION_MS = 10_000;
export const WS_RECONNECT_BASE_MS = 1000;
export const WS_RECONNECT_MAX_MS = 30_000;
export const FALLBACK_POLL_HEALTHY_MS = 5000;
export const FALLBACK_POLL_MAX_MS = 30_000;

/**
 * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
 * Clamps valid values to [500ms, 120_000ms] to avoid zero-delay storms or runaway sleeps.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.max(500, Math.min(120_000, Math.round(seconds * 1000)));
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - nowMs;
    if (diff <= 0) return 500;
    return Math.max(500, Math.min(120_000, Math.round(diff)));
  }
  return null;
}

export function shouldResetBackoff(
  connectedDurationMs: number,
  thresholdMs = STABLE_CONNECTION_MS,
): boolean {
  return connectedDurationMs >= thresholdMs;
}

export function isTransientHttpStatus(status: number | undefined): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export function formatConnectionStatusLabel(
  state: ConnectionState,
  offline = false,
): string {
  if (offline) return 'Offline — Cached Score';
  if (state === 'live') return 'Live';
  if (state === 'unavailable') return 'Temporarily unavailable';
  return 'Reconnecting';
}

export function computeReconnectDelayMs(
  attempt: number,
  randomFn: () => number = Math.random,
  options?: { baseMs?: number; maxMs?: number; retryAfterMs?: number | null },
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const baseMs = options?.baseMs ?? 1000;
  const maxMs = options?.maxMs ?? 15_000;
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.min(safeAttempt - 1, 6));
  // Apply +/-30% jitter to avoid synchronized reconnect bursts
  const jitterFactor = 0.7 + Math.min(1, Math.max(0, randomFn())) * 0.6;
  const computed = Math.max(
    500,
    Math.min(Math.round(maxMs * 1.2), Math.round(exponential * jitterFactor)),
  );
  if (typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0) {
    return Math.min(120_000, Math.max(computed, Math.round(options.retryAfterMs)));
  }
  return computed;
}

/**
 * Computes the next REST fallback polling interval.
 * Uses a responsive 3s cadence when healthy (caller can override to 5s) and backs off
 * exponentially up to 30s with jitter on consecutive failures, honoring Retry-After
 * and enforcing a stronger floor on HTTP 429 / 502 / 503 / 504 responses.
 */
export function computePollDelayMs(
  consecutiveFailures: number,
  randomFn: () => number = Math.random,
  options?: {
    healthyMs?: number;
    maxMs?: number;
    retryAfterMs?: number | null;
    status?: number;
  },
): number {
  const healthyMs = options?.healthyMs ?? 3000;
  const maxMs = options?.maxMs ?? 30_000;
  const failures = Math.max(0, Math.floor(consecutiveFailures));
  const isRateLimitedOrGateway = isTransientHttpStatus(options?.status);

  let delay: number;
  if (failures === 0 && !isRateLimitedOrGateway) {
    delay = healthyMs;
  } else {
    const effectiveFailures = isRateLimitedOrGateway ? Math.max(2, failures) : failures;
    const exponential = Math.min(maxMs, healthyMs * 2 ** Math.min(effectiveFailures, 5));
    const jitterFactor = 0.8 + Math.min(1, Math.max(0, randomFn())) * 0.4;
    delay = Math.max(
      healthyMs,
      Math.min(Math.round(maxMs * 1.1), Math.round(exponential * jitterFactor)),
    );
  }

  if (typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0) {
    return Math.min(120_000, Math.max(delay, Math.round(options.retryAfterMs)));
  }
  return delay;
}

/**
 * Guarantees at most one active WebSocket connection per match per browser tab.
 */
const activeMatchSockets = new Map<string, WebSocket>();

export function registerActiveMatchSocket(matchId: string, ws: WebSocket): void {
  const existing = activeMatchSockets.get(matchId);
  if (existing && existing !== ws) {
    activeMatchSockets.delete(matchId);
    try {
      if (
        existing.readyState === WebSocket.OPEN ||
        existing.readyState === WebSocket.CONNECTING
      ) {
        existing.close(1000, 'Replaced by newer tab connection');
      }
    } catch {
      // Ignore close errors on stale sockets
    }
  }
  activeMatchSockets.set(matchId, ws);
}

export function unregisterActiveMatchSocket(matchId: string, ws: WebSocket): void {
  if (activeMatchSockets.get(matchId) === ws) {
    activeMatchSockets.delete(matchId);
  }
}

export function getActiveMatchSocketCount(matchId?: string): number {
  if (matchId) {
    const ws = activeMatchSockets.get(matchId);
    return ws ? 1 : 0;
  }
  return activeMatchSockets.size;
}

export interface MergeBallsResult {
  balls: BallDTO[];
  addedCount: number;
  highestSeq: number;
}

/**
 * Merges incoming deliveries strictly in ascending sequence order, deduplicates
 * against already-seen sequence numbers, and returns the feed sorted newest-first.
 */
export function mergeOrderedBalls(
  existing: BallDTO[],
  incoming: BallDTO[],
  seen: Set<number>,
  currentHighWaterSeq: number,
  maxBalls = 60,
): MergeBallsResult {
  if (incoming.length === 0) {
    return { balls: existing, addedCount: 0, highestSeq: currentHighWaterSeq };
  }

  const orderedIncoming = [...incoming].sort((a, b) => a.seq - b.seq);
  const existingSeqs = new Set(existing.map((b) => b.seq));
  const added: BallDTO[] = [];
  let highestSeq = currentHighWaterSeq;

  for (const ball of orderedIncoming) {
    if (seen.has(ball.seq) || existingSeqs.has(ball.seq)) {
      continue;
    }
    seen.add(ball.seq);
    existingSeqs.add(ball.seq);
    added.push(ball);
    if (ball.seq > highestSeq) {
      highestSeq = ball.seq;
    }
  }

  if (added.length === 0) {
    return { balls: existing, addedCount: 0, highestSeq };
  }

  // Keep the seen set bounded for long-lived live browser sessions
  if (seen.size > 600) {
    const cutoff = highestSeq - 400;
    for (const seq of seen) {
      if (seq < cutoff) seen.delete(seq);
    }
  }

  const nextBalls = [...added, ...existing]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, maxBalls);

  return {
    balls: nextBalls,
    addedCount: added.length,
    highestSeq,
  };
}

/**
 * Maintains all deliveries for the active match cycle in ascending sequence order
 * with strict deduplication, automatically dropping stale balls when a new cycle starts.
 */
export function mergeChronologicalCycleBalls(
  existing: BallDTO[],
  incoming: BallDTO[],
  activeCycleNumber: number,
): BallDTO[] {
  const bySeq = new Map<number, BallDTO>();
  for (const b of existing) {
    if (b.cycleNumber === activeCycleNumber && !bySeq.has(b.seq)) {
      bySeq.set(b.seq, b);
    }
  }
  for (const b of incoming) {
    if (b.cycleNumber === activeCycleNumber && !bySeq.has(b.seq)) {
      bySeq.set(b.seq, b);
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}
