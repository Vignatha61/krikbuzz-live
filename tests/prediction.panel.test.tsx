// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PredictionPanel } from '../src/components/PredictionPanel.tsx';
import { api, ApiError } from '../src/lib/api.ts';
import type { MatchDetailDTO, PredictionDTO, PublicUser } from '../src/shared/types.ts';

const TEST_USER: PublicUser = {
  id: 'u-fan-1',
  email: 'fan@example.com',
  name: 'Test Fan',
  role: 'fan',
  emailVerified: true,
  authProvider: 'local',
  createdAt: '2026-12-25T00:00:00.000Z',
};

function makeMatch(overrides: Partial<MatchDetailDTO> = {}): MatchDetailDTO {
  return {
    id: 'demo',
    seriesName: "ICC Men's T20 World Cup - Super 8",
    teamA: 'India',
    teamB: 'Australia',
    teamAShort: 'IND',
    teamBShort: 'AUS',
    venue: 'Wankhede Stadium, Mumbai',
    oversPerInnings: 20,
    status: 'live',
    cycleNumber: 45,
    currentInnings: 1,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    target: null,
    firstInningsRuns: null,
    firstInningsWickets: null,
    firstInningsOvers: null,
    resultText: null,
    currentSeq: 100,
    totalRuns: 150,
    wickets: 4,
    legalBalls: 114,
    overs: '19.0',
    runRate: '7.89',
    requiredRunRate: null,
    currentOverNumber: 20,
    nextPredictableOver: 20,
    striker: null,
    nonStriker: null,
    currentBowler: null,
    recentChips: ['1', '4', '0'],
    updatedAt: '2026-12-25T16:32:00.000Z',
    battingCard: [],
    bowlingCard: [],
    inningsSummaries: [],
    recentBalls: [],
    ...overrides,
  };
}

function makePrediction(overrides: Partial<PredictionDTO> = {}): PredictionDTO {
  return {
    id: 'pred-1',
    matchId: 'demo',
    userId: TEST_USER.id,
    cycleNumber: 45,
    innings: 1,
    over: 20,
    bucket: '6-10',
    status: 'pending',
    actualRuns: null,
    points: null,
    createdAt: '2026-12-25T16:32:25.000Z',
    ...overrides,
  };
}

describe('PredictionPanel stale feedback scoping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears confirmation feedback when the target over advances', async () => {
    const pred = makePrediction({ innings: 1, over: 5, bucket: '6-10' });
    vi.spyOn(api, 'submitPrediction').mockResolvedValueOnce({ prediction: pred });
    const onPredictionSaved = vi.fn();

    const { rerender } = render(
      <PredictionPanel
        match={makeMatch({ currentInnings: 1, nextPredictableOver: 5, legalBalls: 24, overs: '4.0' })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 5/i }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Locked in 6-10 runs for Innings 1, Over 5.',
      );
    });

    rerender(
      <PredictionPanel
        match={makeMatch({ currentInnings: 1, nextPredictableOver: 6, legalBalls: 30, overs: '5.0' })}
        user={TEST_USER}
        predictions={[pred]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(/Innings 1 · Over 6/)).toBeTruthy();
  });

  it('clears confirmation feedback when transitioning from Innings 1 Over 20 to Innings 2 Over 2', async () => {
    const pred = makePrediction({ cycleNumber: 45, innings: 1, over: 20, bucket: '0-5' });
    vi.spyOn(api, 'submitPrediction').mockResolvedValueOnce({ prediction: pred });
    const onPredictionSaved = vi.fn();

    const { rerender } = render(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 45, currentInnings: 1, nextPredictableOver: 20 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /0–5 runs/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit 0-5 for Over 20/i }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Locked in 0-5 runs for Innings 1, Over 20.',
      );
    });

    rerender(
      <PredictionPanel
        match={makeMatch({
          cycleNumber: 45,
          currentInnings: 2,
          nextPredictableOver: 2,
          legalBalls: 7,
          overs: '1.1',
        })}
        user={TEST_USER}
        predictions={[pred]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(/Innings 2 · Over 2/)).toBeTruthy();
  });

  it('suppresses stale confirmation when a delayed submit response resolves after target changes', async () => {
    let resolveSubmit!: (value: { prediction: PredictionDTO }) => void;
    vi.spyOn(api, 'submitPrediction').mockReturnValueOnce(
      new Promise<{ prediction: PredictionDTO }>((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    const onPredictionSaved = vi.fn();

    const { rerender } = render(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 45, currentInnings: 1, nextPredictableOver: 20 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 20/i }));

    rerender(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 45, currentInnings: 2, nextPredictableOver: 2 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    const latePrediction = makePrediction({ cycleNumber: 45, innings: 1, over: 20, bucket: '6-10' });
    await act(async () => {
      resolveSubmit({ prediction: latePrediction });
    });

    expect(onPredictionSaved).toHaveBeenCalledWith(latePrediction);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('suppresses stale error feedback when a delayed submit rejects after target changes', async () => {
    let rejectSubmit!: (err: unknown) => void;
    vi.spyOn(api, 'submitPrediction').mockReturnValueOnce(
      new Promise<{ prediction: PredictionDTO }>((_, reject) => {
        rejectSubmit = reject;
      }),
    );

    const { rerender } = render(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 45, currentInnings: 1, nextPredictableOver: 20 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 20/i }));

    rerender(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 46, currentInnings: 1, nextPredictableOver: 1 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={vi.fn()}
      />,
    );

    await act(async () => {
      rejectSubmit(new ApiError(409, 'Over 20 is locked.'));
    });

    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not render mismatched feedback if server returns a different target than displayed', async () => {
    const mismatched = makePrediction({ cycleNumber: 45, innings: 1, over: 19, bucket: '6-10' });
    vi.spyOn(api, 'submitPrediction').mockResolvedValueOnce({ prediction: mismatched });
    const onPredictionSaved = vi.fn();

    render(
      <PredictionPanel
        match={makeMatch({ cycleNumber: 45, currentInnings: 1, nextPredictableOver: 20 })}
        user={TEST_USER}
        predictions={[]}
        compact
        onOpenAuth={vi.fn()}
        onPredictionSaved={onPredictionSaved}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 20/i }));

    await waitFor(() => {
      expect(onPredictionSaved).toHaveBeenCalledWith(mismatched);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
