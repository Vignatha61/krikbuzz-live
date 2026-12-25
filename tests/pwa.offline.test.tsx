// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { isPublicScorecardCacheable, isSensitiveRequest } from '../src/lib/pwaPolicy.ts';
import {
  loadOfflineMatchDetail,
  loadOfflineMatchesList,
  saveOfflineMatchDetail,
  saveOfflineMatchesList,
} from '../src/lib/offlineCache.ts';
import { ScoreboardHeader } from '../src/components/ScoreboardHeader.tsx';
import { PWAInstallButton } from '../src/components/PWAInstallButton.tsx';
import { WicketAlertsControl } from '../src/components/WicketAlertsControl.tsx';
import { api } from '../src/lib/api.ts';
import type { MatchDetailDTO } from '../src/shared/types.ts';

function buildMatch(overrides: Partial<MatchDetailDTO> = {}): MatchDetailDTO {
  return {
    id: 'm1',
    seriesName: 'Krikbuzz Simulation Series',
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
    totalRuns: 112,
    wickets: 3,
    legalBalls: 78,
    overs: '13.0',
    runRate: '8.62',
    target: null,
    requiredRunRate: null,
    firstInningsRuns: null,
    firstInningsWickets: null,
    firstInningsOvers: null,
    resultText: null,
    currentSeq: 78,
    cycleNumber: 1,
    currentOverNumber: 14,
    nextPredictableOver: 15,
    recentChips: ['1', '4', '0', 'W', '6', '1'],
    updatedAt: '2026-12-25T12:00:00.000Z',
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

describe('Bonus 2 — Offline PWA Scorecard & WicketAlertsControl UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('strictly isolates sensitive routes and Authorization headers from caching', () => {
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/auth/login'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/push/subscribe'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/matches/m1/chat'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/matches/m1/predictions'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/matches/m1/ask'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/matches/m1/simulate'))).toBe(true);
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/ws'))).toBe(true);

    const authHeaders = new Headers({ Authorization: 'Bearer secret-token' });
    expect(isSensitiveRequest(new URL('https://krikbuzz.live/api/matches/m1'), authHeaders)).toBe(true);

    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches'), 'GET')).toBe(true);
    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches/m1'), 'GET')).toBe(true);
    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches/m1/leaderboard'), 'GET')).toBe(true);
    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches/m1'), 'POST')).toBe(false);
    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches/m1/chat'), 'GET')).toBe(false);
    expect(isPublicScorecardCacheable(new URL('https://krikbuzz.live/api/matches/m1/predictions'), 'GET')).toBe(false);
  });

  it('persists and loads public match scorecards with timestamps offline', () => {
    const sample = buildMatch();
    const listSavedAt = saveOfflineMatchesList([sample]);
    const detailSavedAt = saveOfflineMatchDetail(sample);

    expect(typeof listSavedAt).toBe('string');
    expect(typeof detailSavedAt).toBe('string');

    const loadedList = loadOfflineMatchesList();
    expect(loadedList?.matches).toHaveLength(1);
    expect(loadedList?.matches[0]?.id).toBe('m1');

    const loadedDetail = loadOfflineMatchDetail('m1');
    expect(loadedDetail?.match.totalRuns).toBe(112);
    expect(loadedDetail?.cachedAt).toBe(detailSavedAt);
  });

  it('renders offline banner and never labels cached scorecards as Live', () => {
    render(
      <ScoreboardHeader
        match={buildMatch()}
        connectionState="live"
        user={null}
        simulating={false}
        onSimulate={() => {}}
        offlineBanner={{ offline: true, cachedAt: '2026-12-25T12:00:00.000Z' }}
      />,
    );

    expect(screen.getByText('Offline — showing last updated score.')).toBeTruthy();
    expect(screen.getByText('Offline — Cached Score')).toBeTruthy();
    expect(screen.getByText(/^Last updated /)).toBeTruthy();
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('handles PWA manifest and required icon assets in build output', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    for (const file of [
      'icon.svg',
      'pwa-192x192.png',
      'pwa-512x512.png',
      'pwa-maskable-512x512.png',
      'apple-touch-icon.png',
      'favicon-32x32.png',
    ]) {
      expect(fs.existsSync(path.join(publicDir, file))).toBe(true);
    }

    const manifestPath = path.resolve(process.cwd(), 'dist', 'manifest.webmanifest');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        name: string;
        display: string;
        icons: Array<{ src: string; sizes: string; purpose?: string }>;
      };
      expect(manifest.name).toBe('Krikbuzz Live');
      expect(manifest.display).toBe('standalone');
      expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
      expect(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
    }
  });

  it('triggers beforeinstallprompt inside PWAInstallButton', async () => {
    render(<PWAInstallButton />);
    const promptSpy = vi.fn().mockResolvedValue(undefined);
    const evt = new Event('beforeinstallprompt') as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
    };
    evt.prompt = promptSpy;
    evt.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
    window.dispatchEvent(evt);

    const btn = await screen.findByRole('button', { name: /Install Krikbuzz Live app/i });
    fireEvent.click(btn);
    await waitFor(() => expect(promptSpy).toHaveBeenCalledTimes(1));
  });

  it('handles unsupported browser and denied permission states in WicketAlertsControl', async () => {
    const origNotification = (window as unknown as { Notification?: unknown }).Notification;
    const origPushManager = (window as unknown as { PushManager?: unknown }).PushManager;
    delete (window as unknown as { Notification?: unknown }).Notification;
    delete (window as unknown as { PushManager?: unknown }).PushManager;

    const { unmount } = render(
      <WicketAlertsControl user={null} onOpenAuth={() => {}} />,
    );
    expect(screen.getByText('Unsupported browser')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Enable wicket alerts/i }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    const requestPermission = vi.fn().mockResolvedValue('denied');
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'default', requestPermission },
    });
    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      value: function MockPushManager() {},
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve({}),
        getRegistration: vi.fn().mockResolvedValue(null),
      },
    });
    vi.spyOn(api, 'getPushStatus').mockResolvedValue({
      configured: true,
      subscribed: false,
      subscriptionCount: 0,
      publicKey: 'BTestKey',
    });

    render(
      <WicketAlertsControl
        user={{ id: 'u1', email: 'fan@test.com', name: 'Fan', role: 'fan', createdAt: '' }}
        onOpenAuth={() => {}}
      />,
    );
    const enableBtn = await screen.findByRole('button', { name: /Enable wicket alerts/i });
    fireEvent.click(enableBtn);
    await waitFor(() => {
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Notification permission is blocked/i)).toBeTruthy();
    });

    if (origNotification === undefined) delete (window as unknown as { Notification?: unknown }).Notification;
    else Object.defineProperty(window, 'Notification', { configurable: true, value: origNotification });
    if (origPushManager === undefined) delete (window as unknown as { PushManager?: unknown }).PushManager;
    else Object.defineProperty(window, 'PushManager', { configurable: true, value: origPushManager });
  });
});
