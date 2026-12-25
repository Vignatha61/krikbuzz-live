import { describe, expect, it } from 'vitest';
import { computePollDelayMs, computeReconnectDelayMs, mergeOrderedBalls } from '../src/lib/realtime.ts';
import type { BallDTO } from '../src/shared/types.ts';

function makeBall(seq: number): BallDTO {
  return {
    id: `ball-${seq}`,
    matchId: 'demo',
    seq,
    cycleNumber: 1,
    innings: 1,
    over: Math.floor((seq - 1) / 6) + 1,
    overNumber: Math.floor((seq - 1) / 6) + 1,
    ballInOver: ((seq - 1) % 6) + 1,
    displayOver: `${Math.floor((seq - 1) / 6)}.${((seq - 1) % 6) + 1}`,
    legalBallNumber: seq,
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    batterId: 'b1',
    batterName: 'Batter One',
    nonStrikerName: 'Batter Two',
    bowlerId: 'bw1',
    bowlerName: 'Bowler One',
    runsBat: 1,
    runsExtra: 0,
    runsTotal: 1,
    extraType: null,
    isLegal: true,
    isWicket: false,
    wicketType: null,
    isBoundary: false,
    chip: '1',
    scoreAfter: seq,
    wicketsAfter: 0,
    oversAfter: `${Math.floor(seq / 6)}.${seq % 6}`,
    commentary: `Ball ${seq}`,
    aiCommentary: null,
    createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
  };
}

describe('realtime reconnect backoff & REST fallback replay', () => {
  it('applies exponential backoff with jitter and caps maximum delay', () => {
    // At neutral jitter (0.5 -> factor 1.0)
    expect(computeReconnectDelayMs(1, () => 0.5)).toBe(1000);
    expect(computeReconnectDelayMs(2, () => 0.5)).toBe(2000);
    expect(computeReconnectDelayMs(3, () => 0.5)).toBe(4000);
    expect(computeReconnectDelayMs(4, () => 0.5)).toBe(8000);
    expect(computeReconnectDelayMs(10, () => 0.5)).toBe(15_000);

    // Verify jitter spread (+/-30%)
    const low = computeReconnectDelayMs(3, () => 0);
    const high = computeReconnectDelayMs(3, () => 1);
    expect(low).toBe(2800);
    expect(high).toBe(5200);
  });

  it('merges out-of-order deliveries and deduplicates overlaps between REST fallback and WS replay', () => {
    const seen = new Set<number>([10, 11]);
    let balls = [makeBall(11), makeBall(10)];
    let highWater = 11;

    // Simulate REST polling returning balls 13, 11 (dup), 12 out of order
    const pollMerge = mergeOrderedBalls(balls, [makeBall(13), makeBall(11), makeBall(12)], seen, highWater);
    expect(pollMerge.addedCount).toBe(2);
    expect(pollMerge.highestSeq).toBe(13);
    expect(pollMerge.balls.map((b) => b.seq)).toEqual([13, 12, 11, 10]);

    balls = pollMerge.balls;
    highWater = pollMerge.highestSeq;

    // Simulate WS reconnect replaying overlapping 12, 13 plus new 14
    const wsReplay = mergeOrderedBalls(balls, [makeBall(12), makeBall(13), makeBall(14)], seen, highWater);
    expect(wsReplay.addedCount).toBe(1);
    expect(wsReplay.highestSeq).toBe(14);
    expect(wsReplay.balls.map((b) => b.seq)).toEqual([14, 13, 12, 11, 10]);
  });

  it('prunes seen set cleanly while retaining the latest sequence watermark', () => {
    const seen = new Set<number>();
    let balls: BallDTO[] = [];
    let highWater = 0;

    const batch = Array.from({ length: 700 }, (_, i) => makeBall(i + 1));
    const res = mergeOrderedBalls(balls, batch, seen, highWater, 60);
    expect(res.addedCount).toBe(700);
    expect(res.highestSeq).toBe(700);
    expect(res.balls.length).toBe(60);
    expect(res.balls[0]?.seq).toBe(700);
    expect(seen.size).toBeLessThanOrEqual(401);
    expect(seen.has(700)).toBe(true);
  });

  it('backs off REST fallback polling exponentially with jitter on repeated failures', () => {
    expect(computePollDelayMs(0, () => 0.5)).toBe(3000);
    expect(computePollDelayMs(1, () => 0.5)).toBe(6000);
    expect(computePollDelayMs(2, () => 0.5)).toBe(12_000);
    expect(computePollDelayMs(3, () => 0.5)).toBe(24_000);
    expect(computePollDelayMs(6, () => 0.5)).toBe(30_000);

    const low = computePollDelayMs(2, () => 0);
    const high = computePollDelayMs(2, () => 1);
    expect(low).toBe(9600);
    expect(high).toBe(14_400);
  });
});
