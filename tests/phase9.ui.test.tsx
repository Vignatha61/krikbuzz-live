// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import request from 'supertest';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { createApiApp } from '../src/server/app.ts';
import { ensureDemoMatchSeeded, simulateNextBall } from '../src/server/cricketEngine.ts';
import { MatchAnalyticsPanel } from '../src/components/MatchAnalyticsPanel.tsx';
import { MatchChartsPanel } from '../src/components/MatchChartsPanel.tsx';
import { MatchTimelinePanel } from '../src/components/MatchTimelinePanel.tsx';
import { ScorecardPanel } from '../src/components/ScorecardPanel.tsx';
import { PredictionPanel } from '../src/components/PredictionPanel.tsx';
import type { BallDTO, MatchDetailDTO, PredictionDTO } from '../src/shared/types.ts';

function buildSampleMatch(overrides: Partial<MatchDetailDTO> = {}): MatchDetailDTO {
  return {
    id: 'demo',
    seriesName: 'Krikbuzz Simulation Series',
    teamA: 'Mumbai Strikers',
    teamB: 'Bengaluru Royals',
    teamAShort: 'MUM',
    teamBShort: 'BLR',
    venue: 'Wankhede Stadium, Mumbai',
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
    cycleNumber: 1,
    currentInnings: 2,
    battingTeam: 'Bengaluru Royals',
    bowlingTeam: 'Mumbai Strikers',
    target: 180,
    firstInningsRuns: 179,
    firstInningsWickets: 5,
    firstInningsOvers: '20.0',
    resultText: null,
    currentSeq: 24,
    totalRuns: 96,
    wickets: 2,
    legalBalls: 72,
    overs: '12.0',
    runRate: '8.00',
    requiredRunRate: '10.50',
    currentOverNumber: 13,
    nextPredictableOver: 14,
    striker: {
      playerId: 'bat-1',
      playerName: 'Virat Kohli',
      team: 'Bengaluru Royals',
      battingPosition: 3,
      runs: 40,
      ballsFaced: 25,
      fours: 4,
      sixes: 2,
      strikeRate: '160.00',
      isOut: false,
      dismissalText: null,
      isAtCrease: true,
      isOnStrike: true,
    },
    nonStriker: {
      playerId: 'bat-2',
      playerName: 'Faf du Plessis',
      team: 'Bengaluru Royals',
      battingPosition: 1,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      strikeRate: '0.00',
      isOut: false,
      dismissalText: null,
      isAtCrease: true,
      isOnStrike: false,
    },
    currentBowler: {
      playerId: 'bowl-1',
      playerName: 'Jasprit Bumrah',
      team: 'Mumbai Strikers',
      overs: '0.0',
      ballsBowled: 0,
      maidens: 0,
      runsConceded: 0,
      wicketsTaken: 0,
      economy: '0.00',
      wides: 0,
      noBalls: 0,
      isCurrentBowler: true,
    },
    recentChips: ['1', '4', '0', '6', '1', '2'],
    updatedAt: '2026-12-25T10:00:00.000Z',
    battingCard: [],
    bowlingCard: [],
    inningsSummaries: [],
    recentBalls: [],
    ...overrides,
  };
}

function makeBall(overrides: Partial<BallDTO> = {}): BallDTO {
  return {
    id: `b-${overrides.seq ?? 1}`,
    matchId: 'demo',
    cycleNumber: 1,
    seq: 1,
    innings: 2,
    over: 0,
    overNumber: 1,
    ballInOver: 1,
    legalBallNumber: 1,
    displayOver: '0.1',
    battingTeam: 'Bengaluru Royals',
    bowlingTeam: 'Mumbai Strikers',
    batterId: 'bat-1',
    batterName: 'Virat Kohli',
    nonStrikerName: 'Faf du Plessis',
    bowlerId: 'bowl-1',
    bowlerName: 'Jasprit Bumrah',
    runsBat: 1,
    runsExtra: 0,
    runsTotal: 1,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    isBoundary: false,
    chip: '1',
    commentary: 'Worked through midwicket.',
    aiCommentary: null,
    scoreAfter: 1,
    wicketsAfter: 0,
    oversAfter: '0.1',
    createdAt: '2026-12-25T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 9 UI Panels, Accessibility & Replay API', () => {
  const apiApp = createApiApp();

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('renders MatchAnalyticsPanel metrics, simulated badge, upcoming empty state, and honest external tier message', () => {
    const match = buildSampleMatch();
    const balls = [
      makeBall({ seq: 1, innings: 2, overNumber: 1, legalBallNumber: 1, runsBat: 4, runsTotal: 4, scoreAfter: 4 }),
      makeBall({ seq: 2, innings: 2, overNumber: 1, legalBallNumber: 2, runsBat: 6, runsTotal: 6, scoreAfter: 10 }),
    ];

    const { rerender } = render(<MatchAnalyticsPanel match={match} balls={balls} />);
    expect(screen.getByText('Live Match Analytics')).toBeTruthy();
    expect(screen.getByText('Simulated match data')).toBeTruthy();
    expect(screen.getByText('8.00')).toBeTruthy(); // CRR
    expect(screen.getByText('10.50')).toBeTruthy(); // RRR
    expect(screen.getByText('160')).toBeTruthy(); // Projected 96 * 120 / 72 = 160
    expect(screen.getByText('10 (2)')).toBeTruthy(); // Partnership 10 runs, 2 balls

    // Upcoming match shows clean non-fabricated empty state
    rerender(<MatchAnalyticsPanel match={buildSampleMatch({ status: 'upcoming', legalBalls: 0, totalRuns: 0 })} balls={[]} />);
    expect(screen.getByText(/analytics begin once the first delivery is bowled/i)).toBeTruthy();

    // Real CricAPI match without ball feed never fabricates partnership
    rerender(<MatchAnalyticsPanel match={buildSampleMatch({ provider: 'cricapi' })} balls={[]} />);
    expect(screen.getByText('Official match feed')).toBeTruthy();
    expect(screen.getByText('Ball feed unavailable on tier')).toBeTruthy();
  });

  it('renders interactive MatchChartsPanel with keyboard tab switching and honest CricAPI empty state', () => {
    const match = buildSampleMatch();
    const balls = [
      makeBall({ seq: 1, innings: 1, overNumber: 1, legalBallNumber: 1, runsBat: 4, runsTotal: 4, scoreAfter: 4 }),
      makeBall({ seq: 2, innings: 2, overNumber: 1, legalBallNumber: 1, runsBat: 6, runsTotal: 6, scoreAfter: 6 }),
    ];

    const { rerender } = render(<MatchChartsPanel match={match} balls={balls} />);
    expect(screen.getByText(/Simulated delivery data/)).toBeTruthy();
    expect(screen.getByRole('img', { name: /Manhattan bar chart/i })).toBeTruthy();

    const manhattanTab = screen.getByRole('tab', { name: 'Manhattan' });
    fireEvent.keyDown(manhattanTab, { key: 'ArrowRight' });
    expect(screen.getByRole('img', { name: /Cumulative runs worm chart/i })).toBeTruthy();

    const wormTab = screen.getByRole('tab', { name: 'Worm' });
    fireEvent.keyDown(wormTab, { key: 'ArrowRight' });
    expect(screen.getByRole('img', { name: /Run rate progression chart/i })).toBeTruthy();

    // Honest empty state for CricAPI match with zero balls
    rerender(<MatchChartsPanel match={buildSampleMatch({ provider: 'cricapi' })} balls={[]} />);
    expect(screen.getByText(/Over charts are never fabricated from summary totals/i)).toBeTruthy();
  });

  it('renders MatchTimelinePanel chronologically with interactive event filters', () => {
    const match = buildSampleMatch();
    const balls = [
      makeBall({ seq: 1, innings: 2, overNumber: 1, legalBallNumber: 1, runsBat: 4, runsTotal: 4, scoreAfter: 4 }),
      makeBall({ seq: 2, innings: 2, overNumber: 1, legalBallNumber: 2, runsBat: 0, runsTotal: 0, isWicket: true, wicketType: 'lbw', scoreAfter: 4, wicketsAfter: 1 }),
      makeBall({ seq: 3, innings: 2, overNumber: 1, legalBallNumber: 6, runsBat: 6, runsTotal: 6, scoreAfter: 10, wicketsAfter: 1 }),
    ];

    render(<MatchTimelinePanel match={match} balls={balls} />);
    const list = screen.getByRole('list', { name: 'Chronological match events' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4); // Four, Wicket, Six, End of Over 1

    fireEvent.click(screen.getByRole('button', { name: 'Wickets' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText(/Wicket · Virat Kohli out/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '4s & 6s' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders ScorecardPanel with Boundary % and zero-ball player safety', () => {
    const match = buildSampleMatch({
      battingCard: [
        buildSampleMatch().striker!,
        buildSampleMatch().nonStriker!,
      ],
      bowlingCard: [buildSampleMatch().currentBowler!],
    });

    render(<ScorecardPanel match={match} />);
    expect(screen.getByText('Bdry %')).toBeTruthy();
    expect(screen.getByText('70.0%')).toBeTruthy(); // (4*4 + 2*6) / 40 = 70.0%
    expect(screen.getByText('0.0%')).toBeTruthy(); // 0-ball non-striker
    expect(screen.getByText('0.00')).toBeTruthy(); // 0-ball bowler economy
  });

  it('renders PredictionPanel personal summary, filters, loading skeleton, and preserves over lock rules', () => {
    const match = buildSampleMatch();
    const predictions: PredictionDTO[] = [
      {
        id: 'pred-1',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 2,
        over: 10,
        bucket: '6-10',
        status: 'scored',
        actualRuns: 8,
        points: 10,
        createdAt: '2026-12-25T10:00:00Z',
      },
      {
        id: 'pred-2',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 2,
        over: 14, // matches nextPredictableOver -> locked banner must appear!
        bucket: '11+',
        status: 'pending',
        actualRuns: null,
        points: null,
        createdAt: '2026-12-25T10:05:00Z',
      },
    ];

    const user = {
      id: 'u1',
      email: 'fan@krikbuzz.test',
      name: 'Fan One',
      role: 'fan' as const,
      createdAt: '2026-12-25T09:00:00Z',
    };

    const { rerender } = render(
      <PredictionPanel
        match={match}
        user={user}
        predictions={predictions}
        onOpenAuth={vi.fn()}
        onPredictionSaved={vi.fn()}
      />,
    );

    // Existing prediction locking rule preserved for target over 14
    expect(screen.getByText(/Prediction locked for Over 14/i)).toBeTruthy();

    // Performance summary metrics
    const summary = screen.getByLabelText('Personal prediction performance summary');
    expect(within(summary).getByText('10')).toBeTruthy();
    expect(within(summary).getAllByText('100.0%')).toHaveLength(2);

    // Filter to Pending
    fireEvent.click(screen.getByRole('button', { name: 'Pending (1)' }));
    expect(screen.queryByText(/Exact · \+10 pts/)).toBeNull();
    expect(screen.getByText('Pending')).toBeTruthy();

    // Loading state
    rerender(
      <PredictionPanel
        match={match}
        user={user}
        predictions={[]}
        loading
        onOpenAuth={vi.fn()}
        onPredictionSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Loading prediction history')).toBeTruthy();
  });

  it('serves cycle-filtered ordered deliveries on GET /api/matches/:id/balls?cycle=... without duplicates', async () => {
    await simulateNextBall('demo');
    await simulateNextBall('demo');
    await simulateNextBall('demo');

    const matchRes = await request(apiApp).get('/api/matches/demo');
    expect(matchRes.status).toBe(200);
    const activeCycle = matchRes.body.match.cycleNumber as number;

    const fullRes = await request(apiApp).get(
      `/api/matches/demo/balls?since=0&limit=300&cycle=${activeCycle}`,
    );
    expect(fullRes.status).toBe(200);
    const cycleBalls = fullRes.body.balls as BallDTO[];
    expect(cycleBalls.length).toBeGreaterThanOrEqual(3);
    expect(cycleBalls.every((b) => b.cycleNumber === activeCycle)).toBe(true);

    // Strict ascending sequence order with zero duplicates
    const seqs = cycleBalls.map((b) => b.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    }

    // Reconnect cursor replay from first seq returns only newer balls
    const replayRes = await request(apiApp).get(
      `/api/matches/demo/balls?since=${seqs[0]}&limit=300&cycle=${activeCycle}`,
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.balls.map((b: BallDTO) => b.seq)).toEqual(seqs.slice(1));
  });
});
