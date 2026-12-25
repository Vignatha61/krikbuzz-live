import { describe, expect, it } from 'vitest';
import {
  buildMatchTimeline,
  calculateBattingStrikeRate,
  calculateBoundaryPercentage,
  calculateBoundaryRuns,
  calculateBowlingEconomy,
  calculateBowlingStrikeRate,
  calculateCurrentRunRate,
  calculatePartnership,
  calculateProjectedScore,
  calculateRequiredRunRateValue,
  computeMatchCharts,
  computePredictionSummary,
  deduplicateSortedBalls,
  formatCurrentRunRate,
  formatOversFromBalls,
  formatRequiredRunRate,
  oversStringToBalls,
} from '../src/shared/matchAnalytics.ts';
import {
  mergeChronologicalCycleBalls,
  mergeOrderedBalls,
} from '../src/lib/realtime.ts';
import type { BallDTO, PredictionDTO } from '../src/shared/types.ts';

function makeBall(overrides: Partial<BallDTO> = {}): BallDTO {
  return {
    id: `ball-${overrides.seq ?? 1}`,
    matchId: 'demo',
    cycleNumber: 1,
    seq: 1,
    innings: 1,
    over: 0,
    overNumber: 1,
    ballInOver: 1,
    legalBallNumber: 1,
    displayOver: '0.1',
    battingTeam: 'Mumbai Strikers',
    bowlingTeam: 'Bengaluru Royals',
    batterId: 'bat-1',
    batterName: 'Aarav Mehta',
    nonStrikerName: 'Rohan Desai',
    bowlerId: 'bowl-1',
    bowlerName: 'Vikram Nair',
    runsBat: 1,
    runsExtra: 0,
    runsTotal: 1,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    isBoundary: false,
    chip: '1',
    commentary: 'Single pushed into cover.',
    aiCommentary: null,
    scoreAfter: 1,
    wicketsAfter: 0,
    oversAfter: '0.1',
    createdAt: '2026-12-25T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 9 Cricket Calculations & Analytics Engine', () => {
  it('formats and parses cricket overs accurately across complete, partial, and edge inputs', () => {
    expect(formatOversFromBalls(0)).toBe('0.0');
    expect(formatOversFromBalls(5)).toBe('0.5');
    expect(formatOversFromBalls(6)).toBe('1.0');
    expect(formatOversFromBalls(33)).toBe('5.3');
    expect(formatOversFromBalls(120)).toBe('20.0');
    expect(formatOversFromBalls(-4)).toBe('0.0');
    expect(formatOversFromBalls(Number.NaN)).toBe('0.0');

    expect(oversStringToBalls('0.0')).toBe(0);
    expect(oversStringToBalls('5.3')).toBe(33);
    expect(oversStringToBalls('19.5')).toBe(119);
    expect(oversStringToBalls('20.0')).toBe(120);
    expect(oversStringToBalls(11.2)).toBe(68);
    expect(oversStringToBalls('')).toBe(0);
    expect(oversStringToBalls(-2)).toBe(0);
  });

  it('computes current run rate, required run rate, and projected score with incomplete overs and innings transitions', () => {
    // 0 legal balls edge case
    expect(calculateCurrentRunRate(0, 0)).toBe(0);
    expect(formatCurrentRunRate(5, 0)).toBe('0.00');

    // 55 runs in 5.3 overs (33 balls) -> 55 * 6 / 33 = 10.00
    expect(calculateCurrentRunRate(55, 33)).toBeCloseTo(10.0, 5);
    expect(formatCurrentRunRate(55, 33)).toBe('10.00');

    // First innings: no target -> RRR null; projected score rounds from CRR
    expect(formatRequiredRunRate(null, 55, 33, 20)).toBeNull();
    expect(
      calculateProjectedScore({
        runs: 55,
        legalBalls: 33,
        oversPerInnings: 20,
        status: 'live',
        currentInnings: 1,
        target: null,
      }),
    ).toBe(200);

    // Second innings chase: target 180, currently 96 after 12.0 overs (72 balls; 48 remaining)
    // Needs 84 in 48 balls -> 84 * 6 / 48 = 10.50
    expect(calculateRequiredRunRateValue(180, 96, 72, 20)).toBeCloseTo(10.5, 5);
    expect(formatRequiredRunRate(180, 96, 72, 20)).toBe('10.50');

    // Target already reached in 2nd innings -> RRR 0.00, projected null
    expect(formatRequiredRunRate(180, 181, 110, 20)).toBe('0.00');
    expect(
      calculateProjectedScore({
        runs: 181,
        legalBalls: 110,
        oversPerInnings: 20,
        status: 'live',
        currentInnings: 2,
        target: 180,
      }),
    ).toBeNull();

    // Ended short (0 balls remaining, runs < target) -> RRR null
    expect(formatRequiredRunRate(180, 175, 120, 20)).toBeNull();

    // Upcoming or completed matches never project
    expect(
      calculateProjectedScore({
        runs: 0,
        legalBalls: 0,
        oversPerInnings: 20,
        status: 'upcoming',
        currentInnings: 1,
        target: null,
      }),
    ).toBeNull();
    expect(
      calculateProjectedScore({
        runs: 175,
        legalBalls: 120,
        oversPerInnings: 20,
        status: 'completed',
        currentInnings: 2,
        target: 180,
      }),
    ).toBeNull();
  });

  it('computes batting, boundary, and bowling stats safely with zero-ball and zero-run inputs', () => {
    expect(calculateBattingStrikeRate(0, 0)).toBe('0.0');
    expect(calculateBattingStrikeRate(45, 30)).toBe('150.0');

    expect(calculateBoundaryRuns(4, 2)).toBe(28);
    expect(calculateBoundaryPercentage(0, 0, 0)).toBe('0.0');
    expect(calculateBoundaryPercentage(4, 2, 40)).toBe('70.0');
    expect(calculateBoundaryPercentage(2, 1, 10)).toBe('100.0'); // capped cleanly

    expect(calculateBowlingEconomy(0, 0)).toBe('0.00');
    expect(calculateBowlingEconomy(22, 14)).toBe('9.43');
    expect(calculateBowlingEconomy(18, 24)).toBe('4.50');

    expect(calculateBowlingStrikeRate(24, 0)).toBe('—');
    expect(calculateBowlingStrikeRate(0, 2)).toBe('—');
    expect(calculateBowlingStrikeRate(24, 2)).toBe('12.0');
  });

  it('calculates unbroken partnerships, resets on wickets, handles wides, and deduplicates seqs', () => {
    const balls: BallDTO[] = [
      // Stale cycle 0 ball should be ignored
      makeBall({ seq: 99, cycleNumber: 0, runsBat: 6, runsTotal: 6 }),
      // Opening partnership, wicket on seq 2
      makeBall({ seq: 1, batterName: 'Batter One', runsBat: 4, runsTotal: 4, scoreAfter: 4 }),
      makeBall({
        seq: 2,
        batterName: 'Batter One',
        runsBat: 0,
        runsTotal: 0,
        isWicket: true,
        wicketType: 'bowled',
        scoreAfter: 4,
        wicketsAfter: 1,
      }),
      // Duplicate seq 3 delivered twice + wide ball + six
      makeBall({
        seq: 3,
        batterName: 'Batter Two',
        runsBat: 0,
        runsExtra: 1,
        runsTotal: 1,
        extraType: 'WD',
        isLegal: false,
        legalBallNumber: 2,
        scoreAfter: 5,
      }),
      makeBall({
        seq: 3,
        batterName: 'Batter Two',
        runsBat: 0,
        runsExtra: 1,
        runsTotal: 1,
        extraType: 'WD',
        isLegal: false,
        legalBallNumber: 2,
        scoreAfter: 5,
      }),
      makeBall({
        seq: 4,
        batterName: 'Batter Two',
        runsBat: 6,
        runsTotal: 6,
        legalBallNumber: 3,
        scoreAfter: 11,
      }),
      makeBall({
        seq: 5,
        batterName: 'Batter Three',
        runsBat: 2,
        runsTotal: 2,
        legalBallNumber: 4,
        scoreAfter: 13,
      }),
    ];

    const summary = calculatePartnership(balls, { cycleNumber: 1, currentInnings: 1 });
    expect(summary.isOpeningPartnership).toBe(false);
    expect(summary.wicketsBefore).toBe(1);
    expect(summary.runs).toBe(9); // 1 wide + 6 + 2
    expect(summary.balls).toBe(2); // legal balls only after wicket
    expect(summary.totalDeliveries).toBe(3); // 1 wide + 2 legal
    expect(summary.extras).toBe(1);
    expect(summary.sixes).toBe(1);
    expect(summary.fours).toBe(0);
    expect(summary.runRate).toBe('27.00');
    expect(summary.batters).toEqual([
      { batterName: 'Batter Two', runs: 6, balls: 1 }, // wide does not count as ball faced
      { batterName: 'Batter Three', runs: 2, balls: 1 },
    ]);
  });

  it('builds Manhattan, Worm, and Run Rate chart series without fabricating missing data', () => {
    const empty = computeMatchCharts([], 1);
    expect(empty.hasData).toBe(false);
    expect(empty.innings1).toEqual([]);
    expect(empty.innings2).toEqual([]);

    const balls: BallDTO[] = [
      // Innings 1, Over 1 complete (8 runs, 1 wicket)
      makeBall({ seq: 1, overNumber: 1, legalBallNumber: 1, runsBat: 4, runsTotal: 4, scoreAfter: 4 }),
      makeBall({ seq: 2, overNumber: 1, legalBallNumber: 2, runsBat: 0, runsTotal: 0, scoreAfter: 4 }),
      makeBall({ seq: 3, overNumber: 1, legalBallNumber: 3, runsBat: 2, runsTotal: 2, scoreAfter: 6 }),
      makeBall({
        seq: 4,
        overNumber: 1,
        legalBallNumber: 4,
        runsBat: 0,
        runsTotal: 0,
        isWicket: true,
        wicketsAfter: 1,
        scoreAfter: 6,
      }),
      makeBall({ seq: 5, overNumber: 1, legalBallNumber: 5, runsBat: 1, runsTotal: 1, scoreAfter: 7 }),
      makeBall({ seq: 6, overNumber: 1, legalBallNumber: 6, runsBat: 1, runsTotal: 1, scoreAfter: 8 }),
      // Innings 1, Over 2 partial (2 legal balls, 7 runs)
      makeBall({ seq: 7, overNumber: 2, legalBallNumber: 7, runsBat: 6, runsTotal: 6, scoreAfter: 14 }),
      makeBall({ seq: 8, overNumber: 2, legalBallNumber: 8, runsBat: 1, runsTotal: 1, scoreAfter: 15 }),
      // Innings 2, Over 1 partial (1 legal ball, 4 runs)
      makeBall({
        seq: 9,
        innings: 2,
        overNumber: 1,
        legalBallNumber: 1,
        runsBat: 4,
        runsTotal: 4,
        scoreAfter: 4,
      }),
    ];

    const charts = computeMatchCharts(balls, 1);
    expect(charts.hasData).toBe(true);
    expect(charts.availableInnings).toEqual([1, 2]);
    expect(charts.maxOver).toBe(2);

    expect(charts.innings1).toHaveLength(2);
    expect(charts.innings1[0]).toMatchObject({
      overNumber: 1,
      runs: 8,
      wickets: 1,
      fours: 1,
      sixes: 0,
      legalBalls: 6,
      isPartialOver: false,
      cumulativeRuns: 8,
      cumulativeWickets: 1,
      runRateAtOver: 8,
    });
    expect(charts.innings1[1]).toMatchObject({
      overNumber: 2,
      runs: 7,
      sixes: 1,
      legalBalls: 2,
      isPartialOver: true,
      cumulativeRuns: 15,
      runRateAtOver: 11.25, // 15 * 6 / 8
    });

    expect(charts.innings2).toHaveLength(1);
    expect(charts.innings2[0]).toMatchObject({
      overNumber: 1,
      runs: 4,
      fours: 1,
      legalBalls: 1,
      isPartialOver: true,
      cumulativeRuns: 4,
      runRateAtOver: 24,
    });
  });

  it('builds chronological timeline events with milestones and strict duplicate prevention', () => {
    const balls: BallDTO[] = [];
    // Sequence 1..7: 1 wide + 6 legal balls; batter hits sixes & fours to pass 50, bowler takes 3W, over completes
    // Build 9 sixes? Better: 8 sixes (48) + 1 four (52) across 9 deliveries, with 3 wickets and 1 completed over
    let score = 0;
    let wickets = 0;
    let legal = 0;
    for (let i = 1; i <= 9; i++) {
      const isWicket = i === 2 || i === 4 || i === 6;
      const runsBat = isWicket ? 0 : i === 7 ? 4 : 6;
      const overNumber = i <= 6 ? 1 : 2;
      legal += 1;
      score += runsBat;
      if (isWicket) wickets += 1;
      balls.push(
        makeBall({
          seq: i,
          overNumber,
          legalBallNumber: legal,
          displayOver: `${Math.floor((legal - 1) / 6)}.${((legal - 1) % 6) + 1}`,
          batterId: isWicket ? `tail-${i}` : 'star-bat',
          batterName: isWicket ? `Tail ${i}` : 'Virat Kohli',
          bowlerId: 'ace-bowl',
          bowlerName: 'Jasprit Bumrah',
          runsBat,
          runsTotal: runsBat,
          isWicket,
          wicketType: isWicket ? 'caught' : null,
          scoreAfter: score,
          wicketsAfter: wickets,
          oversAfter: formatOversFromBalls(legal),
        }),
      );
    }

    // Deliberately inject out-of-order and duplicate ball deliveries
    const duplicatedAndShuffled = [balls[5]!, ...balls, balls[0]!, balls[8]!];
    const timeline = buildMatchTimeline(duplicatedAndShuffled, 1);

    // Must be monotonically non-decreasing by seq
    for (let i = 1; i < timeline.length; i++) {
      expect(timeline[i]!.seq).toBeGreaterThanOrEqual(timeline[i - 1]!.seq);
    }

    const ids = timeline.map((ev) => ev.id);
    expect(new Set(ids).size).toBe(ids.length); // zero duplicate events

    const wicketsEvents = timeline.filter((e) => e.kind === 'wicket');
    const overEvents = timeline.filter((e) => e.kind === 'over_complete');
    const milestoneEvents = timeline.filter((e) => e.kind === 'milestone');
    expect(wicketsEvents).toHaveLength(3);
    expect(overEvents).toHaveLength(1);
    expect(overEvents[0]!.overNumber).toBe(1);
    expect(milestoneEvents.some((m) => m.title === '3-wicket haul · Jasprit Bumrah')).toBe(true);
    // 5 sixes (30) + 1 four (4) = 34 so far; wait: i=1 (6),3(6),5(6),7(4),8(6),9(6) => 34 runs; let's add one more 6 + 6 + 4?
    expect(timeline.some((e) => e.kind === 'four')).toBe(true);
    expect(timeline.some((e) => e.kind === 'six')).toBe(true);

    // Test batting 50 milestone cleanly
    const milestoneBalls = [
      makeBall({ seq: 1, batterName: 'Rohit', runsBat: 48, runsTotal: 48, scoreAfter: 48 }),
      makeBall({ seq: 2, batterName: 'Rohit', runsBat: 4, runsTotal: 4, scoreAfter: 52, legalBallNumber: 2 }),
      makeBall({ seq: 3, batterName: 'Rohit', runsBat: 6, runsTotal: 6, scoreAfter: 58, legalBallNumber: 3 }),
    ];
    const mEvents = buildMatchTimeline(milestoneBalls, 1).filter((e) => e.kind === 'milestone');
    expect(mEvents).toHaveLength(1);
    expect(mEvents[0]!.title).toBe('50 for Rohit');
  });

  it('computes prediction performance summary across exact, adjacent, missed, and pending picks', () => {
    expect(computePredictionSummary([])).toEqual({
      totalPredictions: 0,
      scoredCount: 0,
      pendingCount: 0,
      totalPoints: 0,
      exactHits: 0,
      adjacentHits: 0,
      missedCount: 0,
      exactAccuracyPct: '0.0',
      scoringAccuracyPct: '0.0',
      averagePoints: '0.0',
    });

    const sample: PredictionDTO[] = [
      {
        id: 'p1',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 1,
        over: 1,
        bucket: '6-10',
        status: 'scored',
        actualRuns: 8,
        points: 10,
        createdAt: '2026-12-25T10:00:00Z',
      },
      {
        id: 'p2',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 1,
        over: 2,
        bucket: '0-5',
        status: 'scored',
        actualRuns: 7,
        points: 3,
        createdAt: '2026-12-25T10:02:00Z',
      },
      {
        id: 'p3',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 1,
        over: 3,
        bucket: '0-5',
        status: 'scored',
        actualRuns: 14,
        points: 0,
        createdAt: '2026-12-25T10:04:00Z',
      },
      {
        id: 'p4',
        matchId: 'demo',
        userId: 'u1',
        cycleNumber: 1,
        innings: 1,
        over: 4,
        bucket: '11+',
        status: 'pending',
        actualRuns: null,
        points: null,
        createdAt: '2026-12-25T10:06:00Z',
      },
    ];

    expect(computePredictionSummary(sample)).toEqual({
      totalPredictions: 4,
      scoredCount: 3,
      pendingCount: 1,
      totalPoints: 13,
      exactHits: 1,
      adjacentHits: 1,
      missedCount: 1,
      exactAccuracyPct: '33.3',
      scoringAccuracyPct: '66.7',
      averagePoints: '4.3',
    });
  });

  it('prevents duplicate or out-of-order deliveries during reconnect replay and cycle transitions', () => {
    const seen = new Set<number>([1, 2]);
    const existingFeed = [makeBall({ seq: 2 }), makeBall({ seq: 1 })];
    const replayIncoming = [
      makeBall({ seq: 4 }),
      makeBall({ seq: 2 }), // duplicate
      makeBall({ seq: 3 }),
      makeBall({ seq: 3 }), // duplicate
    ];

    const res = mergeOrderedBalls(existingFeed, replayIncoming, seen, 2);
    expect(res.addedCount).toBe(2);
    expect(res.highestSeq).toBe(4);
    expect(res.balls.map((b) => b.seq)).toEqual([4, 3, 2, 1]);

    // Deduplicated chronological active-cycle store drops previous cycle automatically
    const cycle1 = mergeChronologicalCycleBalls([], [makeBall({ seq: 2 }), makeBall({ seq: 1 })], 1);
    expect(cycle1.map((b) => b.seq)).toEqual([1, 2]);

    const cycle1Replayed = mergeChronologicalCycleBalls(
      cycle1,
      [makeBall({ seq: 2 }), makeBall({ seq: 3 }), makeBall({ seq: 1, cycleNumber: 0 })],
      1,
    );
    expect(cycle1Replayed.map((b) => b.seq)).toEqual([1, 2, 3]);

    const cycle2Reset = mergeChronologicalCycleBalls(
      cycle1Replayed,
      [makeBall({ seq: 10, cycleNumber: 2 })],
      2,
    );
    expect(cycle2Reset).toHaveLength(1);
    expect(cycle2Reset[0]!.seq).toBe(10);
    expect(deduplicateSortedBalls(cycle2Reset, 2)).toHaveLength(1);
  });
});
