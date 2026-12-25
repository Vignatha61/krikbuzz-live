// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  STABLE_CONNECTION_MS,
  WS_RECONNECT_BASE_MS,
  WS_RECONNECT_MAX_MS,
  computePollDelayMs,
  computeReconnectDelayMs,
  formatConnectionStatusLabel,
  getActiveMatchSocketCount,
  parseRetryAfterMs,
  registerActiveMatchSocket,
  shouldResetBackoff,
  unregisterActiveMatchSocket,
} from '../src/lib/realtime.ts';
import { ApiError, api, clearInFlightRequestsForTests } from '../src/lib/api.ts';
import { ScoreboardHeader } from '../src/components/ScoreboardHeader.tsx';
import type { MatchDetailDTO } from '../src/shared/types.ts';

function makeMatch(overrides: Partial<MatchDetailDTO> = {}): MatchDetailDTO {
  return {
    id: 'resilience-1',
    seriesName: 'Test Series',
    teamA: 'Mumbai Strikers',
    teamB: 'Bengaluru Royals',
    teamAShort: 'MUM',
    teamBShort: 'BLR',
    venue: 'Wankhede Stadium',
    oversPerInnings: 20,
    status: 'live',
    matchType: 't20',
    gender: 'men',
    teamAImg: null,
    teamBImg: null,
    scheduledAt: null,
    matchStarted: true,
    matchEnded: false,
    provider: null,
    lastSyncedAt: null,
    battingTeam: 'Mumbai Strikers',
    bowlingTeam: 'Bengaluru Royals',
    currentInnings: 1,
    totalRuns: 95,
    wickets: 2,
    legalBalls: 60,
    overs: '10.0',
    runRate: '9.50',
    target: null,
    requiredRunRate: null,
    firstInningsRuns: null,
    firstInningsWickets: null,
    firstInningsOvers: null,
    resultText: null,
    currentSeq: 60,
    cycleNumber: 1,
    currentOverNumber: 11,
    nextPredictableOver: 12,
    recentChips: ['1', '4', '0', '1', '2', '1'],
    updatedAt: '2026-12-25T14:00:00.000Z',
    striker: null,
    nonStriker: null,
    currentBowler: null,
    battingCard: [],
    bowlingCard: [],
    recentBalls: [],
    inningsSummaries: [],
    ...overrides,
  };
}

describe('Realtime resilience, Retry-After, 429/502 handling, deduplication & status UI', () => {
  beforeEach(() => {
    clearInFlightRequestsForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearInFlightRequestsForTests();
  });

  it('parses Retry-After headers (seconds and HTTP-date) with safe bounds', () => {
    expect(parseRetryAfterMs('7')).toBe(7000);
    expect(parseRetryAfterMs('0')).toBe(500);
    expect(parseRetryAfterMs('999')).toBe(120_000);
    expect(parseRetryAfterMs('invalid')).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();

    const now = Date.UTC(2026, 11, 25, 14, 0, 0);
    const futureDate = new Date(now + 12_000).toUTCString();
    expect(parseRetryAfterMs(futureDate, now)).toBe(12_000);
  });

  it('computes 1s–30s exponential reconnect backoff with jitter and honors Retry-After', () => {
    expect(
      computeReconnectDelayMs(1, () => 0.5, {
        baseMs: WS_RECONNECT_BASE_MS,
        maxMs: WS_RECONNECT_MAX_MS,
      }),
    ).toBe(1000);
    expect(
      computeReconnectDelayMs(6, () => 0.5, {
        baseMs: WS_RECONNECT_BASE_MS,
        maxMs: WS_RECONNECT_MAX_MS,
      }),
    ).toBe(30_000);
    expect(
      computeReconnectDelayMs(1, () => 0.5, {
        baseMs: WS_RECONNECT_BASE_MS,
        maxMs: WS_RECONNECT_MAX_MS,
        retryAfterMs: 18_000,
      }),
    ).toBe(18_000);
  });

  it('applies stronger backoff on simulated HTTP 429 and 502 responses and respects Retry-After', () => {
    const delay429 = computePollDelayMs(1, () => 0.5, {
      healthyMs: 5000,
      maxMs: 30_000,
      status: 429,
      retryAfterMs: 22_000,
    });
    expect(delay429).toBe(22_000);

    const delay502 = computePollDelayMs(1, () => 0.5, {
      healthyMs: 5000,
      maxMs: 30_000,
      status: 502,
    });
    expect(delay502).toBe(20_000);
  });

  it('resets retry backoff only after a stable connection duration', () => {
    expect(shouldResetBackoff(150)).toBe(false);
    expect(shouldResetBackoff(STABLE_CONNECTION_MS - 1)).toBe(false);
    expect(shouldResetBackoff(STABLE_CONNECTION_MS)).toBe(true);
    expect(shouldResetBackoff(STABLE_CONNECTION_MS + 5000)).toBe(true);
  });

  it('enforces only one active WebSocket per match per browser tab', () => {
    const closeSpy1 = vi.fn();
    const closeSpy2 = vi.fn();
    const ws1 = { readyState: WebSocket.OPEN, close: closeSpy1 } as unknown as WebSocket;
    const ws2 = { readyState: WebSocket.OPEN, close: closeSpy2 } as unknown as WebSocket;

    registerActiveMatchSocket('match-tab-1', ws1);
    expect(getActiveMatchSocketCount('match-tab-1')).toBe(1);

    registerActiveMatchSocket('match-tab-1', ws2);
    expect(closeSpy1).toHaveBeenCalledTimes(1);
    expect(getActiveMatchSocketCount('match-tab-1')).toBe(1);

    unregisterActiveMatchSocket('match-tab-1', ws1);
    expect(getActiveMatchSocketCount('match-tab-1')).toBe(1);

    unregisterActiveMatchSocket('match-tab-1', ws2);
    expect(getActiveMatchSocketCount('match-tab-1')).toBe(0);
  });

  it('deduplicates concurrent in-flight GET /api/matches/:id requests', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = api.getMatch('resilience-1');
    const p2 = api.getMatch('resilience-1');
    const p3 = api.getMatch('resilience-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFetch(
      new Response(JSON.stringify({ match: makeMatch() }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.match.id).toBe('resilience-1');
    expect(r2.match.id).toBe('resilience-1');
    expect(r3.match.id).toBe('resilience-1');
  });

  it('surfaces Retry-After metadata on simulated HTTP 429 and 502 errors', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '15' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('Bad Gateway', {
          status: 502,
          headers: { 'Content-Type': 'text/plain' },
        }),
      );

    let err429: unknown;
    try {
      await api.getMatch('resilience-429');
    } catch (err) {
      err429 = err;
    }
    expect(err429).toBeInstanceOf(ApiError);
    expect((err429 as ApiError).status).toBe(429);
    expect((err429 as ApiError).retryAfterMs).toBe(15_000);

    let err502: unknown;
    try {
      await api.getMatch('resilience-502');
    } catch (err) {
      err502 = err;
    }
    expect(err502).toBeInstanceOf(ApiError);
    expect((err502 as ApiError).status).toBe(502);
    expect((err502 as ApiError).message).toMatch(/temporarily unavailable/i);
  });

  it('displays Live, Reconnecting, Temporarily unavailable, and Last updated timestamp without labeling stale data Live', () => {
    expect(formatConnectionStatusLabel('live', false)).toBe('Live');
    expect(formatConnectionStatusLabel('reconnecting', false)).toBe('Reconnecting');
    expect(formatConnectionStatusLabel('polling', false)).toBe('Reconnecting');
    expect(formatConnectionStatusLabel('unavailable', false)).toBe('Temporarily unavailable');

    const { rerender } = render(
      <ScoreboardHeader
        match={makeMatch()}
        connectionState="live"
        user={null}
        simulating={false}
        onSimulate={() => {}}
        lastUpdatedAt="2026-12-25T14:05:00.000Z"
      />,
    );
    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.getByText(/^Last updated /)).toBeTruthy();

    rerender(
      <ScoreboardHeader
        match={makeMatch()}
        connectionState="reconnecting"
        user={null}
        simulating={false}
        onSimulate={() => {}}
        lastUpdatedAt="2026-12-25T14:05:00.000Z"
      />,
    );
    expect(screen.getByText('Reconnecting')).toBeTruthy();
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText(/^Last updated /)).toBeTruthy();

    rerender(
      <ScoreboardHeader
        match={makeMatch()}
        connectionState="unavailable"
        user={null}
        simulating={false}
        onSimulate={() => {}}
        lastUpdatedAt="2026-12-25T14:05:00.000Z"
      />,
    );
    expect(screen.getByText('Temporarily unavailable')).toBeTruthy();
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText(/Temporarily unavailable — retrying automatically/i)).toBeTruthy();
  });
});
