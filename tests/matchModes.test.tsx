// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { ScoreboardHeader } from '../src/components/ScoreboardHeader.tsx';
import type { MatchDetailDTO } from '../src/shared/types.ts';

describe('Phase 2 Match Modes & Real vs Simulation Separation', () => {
  beforeAll(async () => {
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('correctly distinguishes Mode A simulation matches from Mode B real external matches in scoreboard header', () => {
    const simulationMatch: MatchDetailDTO = {
      id: 'demo',
      seriesName: 'Krikbuzz Simulation Series',
      teamA: 'India',
      teamB: 'Australia',
      teamAShort: 'IND',
      teamBShort: 'AUS',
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
      currentInnings: 1,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      target: null,
      firstInningsRuns: null,
      firstInningsWickets: null,
      firstInningsOvers: null,
      resultText: null,
      currentSeq: 12,
      totalRuns: 98,
      wickets: 2,
      legalBalls: 68,
      overs: '11.2',
      runRate: '8.47',
      requiredRunRate: null,
      currentOverNumber: 12,
      nextPredictableOver: 12,
      striker: {
        playerId: 'p1',
        playerName: 'Virat Kohli',
        team: 'India',
        battingPosition: 3,
        runs: 45,
        ballsFaced: 30,
        fours: 5,
        sixes: 1,
        strikeRate: '150.00',
        isOut: false,
        dismissalText: null,
        isAtCrease: true,
        isOnStrike: true,
      },
      nonStriker: {
        playerId: 'p2',
        playerName: 'Rohit Sharma',
        team: 'India',
        battingPosition: 1,
        runs: 38,
        ballsFaced: 28,
        fours: 4,
        sixes: 2,
        strikeRate: '135.71',
        isOut: false,
        dismissalText: null,
        isAtCrease: true,
        isOnStrike: false,
      },
      currentBowler: {
        playerId: 'b1',
        playerName: 'Pat Cummins',
        team: 'Australia',
        overs: '2.2',
        ballsBowled: 14,
        maidens: 0,
        runsConceded: 22,
        wicketsTaken: 1,
        economy: '9.43',
        wides: 1,
        noBalls: 0,
        isCurrentBowler: true,
      },
      recentChips: ['4', '1', 'W', '6', '1', '.'],
      updatedAt: new Date().toISOString(),
      battingCard: [],
      bowlingCard: [],
      inningsSummaries: [],
      recentBalls: [],
    };

    const realExternalMatch: MatchDetailDTO = {
      ...simulationMatch,
      id: 'cd_real-1',
      provider: 'cricapi',
      lastSyncedAt: new Date().toISOString(),
      recentChips: [], // Real matches do not fabricate fake ball chips
    };

    const { rerender } = render(
      <ScoreboardHeader
        match={simulationMatch}
        connectionState="live"
        user={{ id: 'admin1', email: 'admin@krikbuzz.test', name: 'Admin', role: 'admin', createdAt: '' }}
        simulating={false}
        onSimulate={() => {}}
      />,
    );

    // Simulation match with admin user shows "Bowl next ball" button (Mode A)
    expect(screen.getByRole('button', { name: 'Bowl next ball' })).toBeTruthy();
    expect(screen.getByLabelText('Recent deliveries')).toBeTruthy();

    // Rerender with Mode B real external match (provider: 'cricapi')
    rerender(
      <ScoreboardHeader
        match={realExternalMatch}
        connectionState="live"
        user={{ id: 'admin1', email: 'admin@krikbuzz.test', name: 'Admin', role: 'admin', createdAt: '' }}
        simulating={false}
        onSimulate={() => {}}
      />,
    );

    // Real external match suppresses simulation controls even for admins and shows honest unavailable message
    expect(screen.queryByRole('button', { name: 'Bowl next ball' })).toBeNull();
    expect(screen.getByText(/Live ball-by-ball chips are unavailable on this CricketData tier/)).toBeTruthy();
  });
});
