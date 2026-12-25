import type {
  BallDTO,
  MatchStatus,
  PredictionDTO,
} from './types.ts';

export function formatOversFromBalls(legalBalls: number): string {
  const safeBalls = Number.isFinite(legalBalls) ? Math.max(0, Math.floor(legalBalls)) : 0;
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrent = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrent}`;
}

export function oversStringToBalls(overs: string | number): number {
  if (typeof overs === 'number') {
    if (!Number.isFinite(overs) || overs < 0) return 0;
    const whole = Math.floor(overs);
    const decimalPart = Math.round((overs - whole) * 10);
    return whole * 6 + Math.min(5, Math.max(0, decimalPart));
  }
  const trimmed = String(overs ?? '').trim();
  if (!trimmed) return 0;
  const [overPart, ballPart] = trimmed.split('.');
  const completed = Number.parseInt(overPart ?? '0', 10);
  const rem = ballPart !== undefined ? Number.parseInt(ballPart, 10) : 0;
  if (!Number.isFinite(completed) || completed < 0) return 0;
  const safeRem = Number.isFinite(rem) && rem >= 0 ? rem : 0;
  return completed * 6 + safeRem;
}

export function calculateCurrentRunRate(runs: number, legalBalls: number): number {
  if (!Number.isFinite(runs) || !Number.isFinite(legalBalls) || legalBalls <= 0) return 0;
  return (Math.max(0, runs) * 6) / legalBalls;
}

export function formatCurrentRunRate(runs: number, legalBalls: number): string {
  return calculateCurrentRunRate(runs, legalBalls).toFixed(2);
}

export function calculateRequiredRunRateValue(
  target: number | null,
  runs: number,
  legalBalls: number,
  oversPerInnings: number,
): number | null {
  if (target === null || !Number.isFinite(target)) return null;
  const safeRuns = Number.isFinite(runs) ? Math.max(0, runs) : 0;
  const remainingRuns = Math.max(0, target - safeRuns);
  if (remainingRuns === 0) return 0;
  const totalBalls = Number.isFinite(oversPerInnings) ? Math.max(0, oversPerInnings * 6) : 0;
  const safeBalls = Number.isFinite(legalBalls) ? Math.max(0, Math.floor(legalBalls)) : 0;
  const remainingBalls = Math.max(0, totalBalls - safeBalls);
  if (remainingBalls === 0) return null;
  return (remainingRuns * 6) / remainingBalls;
}

export function formatRequiredRunRate(
  target: number | null,
  runs: number,
  legalBalls: number,
  oversPerInnings: number,
): string | null {
  const value = calculateRequiredRunRateValue(target, runs, legalBalls, oversPerInnings);
  return value === null ? null : value.toFixed(2);
}

export function calculateProjectedScore(input: {
  runs: number;
  legalBalls: number;
  oversPerInnings: number;
  status: MatchStatus;
  currentInnings: number;
  target: number | null;
}): number | null {
  const { runs, legalBalls, oversPerInnings, status, currentInnings, target } = input;
  if (status === 'completed' || status === 'upcoming') return null;
  if (!Number.isFinite(legalBalls) || legalBalls <= 0) return null;
  if (!Number.isFinite(oversPerInnings) || oversPerInnings <= 0) return null;
  const safeRuns = Number.isFinite(runs) ? Math.max(0, runs) : 0;
  if (currentInnings === 2 && target !== null && safeRuns >= target) return null;
  const totalInningsBalls = oversPerInnings * 6;
  if (legalBalls >= totalInningsBalls) return safeRuns;
  return Math.round((safeRuns * totalInningsBalls) / legalBalls);
}

export function calculateBattingStrikeRate(runs: number, ballsFaced: number): string {
  if (!Number.isFinite(ballsFaced) || ballsFaced <= 0) return '0.0';
  const safeRuns = Number.isFinite(runs) ? Math.max(0, runs) : 0;
  return ((safeRuns * 100) / ballsFaced).toFixed(1);
}

export function calculateBoundaryRuns(fours: number, sixes: number): number {
  const safeFours = Number.isFinite(fours) ? Math.max(0, fours) : 0;
  const safeSixes = Number.isFinite(sixes) ? Math.max(0, sixes) : 0;
  return safeFours * 4 + safeSixes * 6;
}

export function calculateBoundaryPercentage(fours: number, sixes: number, runs: number): string {
  if (!Number.isFinite(runs) || runs <= 0) return '0.0';
  const bRuns = calculateBoundaryRuns(fours, sixes);
  return Math.min(100, (bRuns * 100) / runs).toFixed(1);
}

export function calculateBowlingEconomy(runsConceded: number, ballsBowled: number): string {
  if (!Number.isFinite(ballsBowled) || ballsBowled <= 0) return '0.00';
  const safeRuns = Number.isFinite(runsConceded) ? Math.max(0, runsConceded) : 0;
  return ((safeRuns * 6) / ballsBowled).toFixed(2);
}

export function calculateBowlingStrikeRate(ballsBowled: number, wicketsTaken: number): string {
  if (!Number.isFinite(wicketsTaken) || wicketsTaken <= 0 || !Number.isFinite(ballsBowled) || ballsBowled <= 0) {
    return '—';
  }
  return (ballsBowled / wicketsTaken).toFixed(1);
}

export interface PartnershipBatterContribution {
  batterName: string;
  runs: number;
  balls: number;
}

export interface PartnershipSummary {
  runs: number;
  balls: number;
  totalDeliveries: number;
  extras: number;
  fours: number;
  sixes: number;
  runRate: string;
  isOpeningPartnership: boolean;
  wicketsBefore: number;
  batters: PartnershipBatterContribution[];
}

export function deduplicateSortedBalls(balls: BallDTO[], cycleNumber?: number): BallDTO[] {
  const bySeq = new Map<number, BallDTO>();
  for (const b of balls) {
    if (cycleNumber !== undefined && b.cycleNumber !== cycleNumber) continue;
    if (!bySeq.has(b.seq)) {
      bySeq.set(b.seq, b);
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

export function calculatePartnership(
  balls: BallDTO[],
  context: {
    cycleNumber: number;
    currentInnings: number;
  },
): PartnershipSummary {
  const inningsBalls = deduplicateSortedBalls(balls, context.cycleNumber).filter(
    (b) => b.innings === context.currentInnings,
  );

  let lastWicketIdx = -1;
  let wicketsBefore = 0;
  for (let i = 0; i < inningsBalls.length; i++) {
    if (inningsBalls[i]!.isWicket) {
      lastWicketIdx = i;
      wicketsBefore += 1;
    }
  }

  const partnerBalls = inningsBalls.slice(lastWicketIdx + 1);
  let runs = 0;
  let legalBalls = 0;
  let extras = 0;
  let fours = 0;
  let sixes = 0;
  const batterMap = new Map<string, PartnershipBatterContribution>();

  for (const b of partnerBalls) {
    runs += b.runsTotal;
    if (b.isLegal) legalBalls += 1;
    extras += b.runsExtra;
    if (b.runsBat === 4) fours += 1;
    if (b.runsBat === 6) sixes += 1;

    const existing = batterMap.get(b.batterName) ?? {
      batterName: b.batterName,
      runs: 0,
      balls: 0,
    };
    existing.runs += b.runsBat;
    if (b.extraType !== 'WD') {
      existing.balls += 1;
    }
    batterMap.set(b.batterName, existing);
  }

  return {
    runs,
    balls: legalBalls,
    totalDeliveries: partnerBalls.length,
    extras,
    fours,
    sixes,
    runRate: formatCurrentRunRate(runs, legalBalls),
    isOpeningPartnership: lastWicketIdx === -1,
    wicketsBefore,
    batters: [...batterMap.values()],
  };
}

export interface OverChartPoint {
  overNumber: number;
  runs: number;
  wickets: number;
  extras: number;
  fours: number;
  sixes: number;
  legalBalls: number;
  isPartialOver: boolean;
  cumulativeRuns: number;
  cumulativeWickets: number;
  cumulativeLegalBalls: number;
  runRateAtOver: number;
  overRunRate: number;
}

export interface MatchChartsData {
  innings1: OverChartPoint[];
  innings2: OverChartPoint[];
  availableInnings: number[];
  maxOver: number;
  hasData: boolean;
}

function buildOverSeries(inningsBalls: BallDTO[]): OverChartPoint[] {
  if (inningsBalls.length === 0) return [];

  const overMap = new Map<
    number,
    {
      runs: number;
      wickets: number;
      extras: number;
      fours: number;
      sixes: number;
      legalBalls: number;
      maxScoreAfter: number;
      maxWicketsAfter: number;
    }
  >();

  for (const b of inningsBalls) {
    const overNum = Math.max(1, b.overNumber);
    const entry = overMap.get(overNum) ?? {
      runs: 0,
      wickets: 0,
      extras: 0,
      fours: 0,
      sixes: 0,
      legalBalls: 0,
      maxScoreAfter: 0,
      maxWicketsAfter: 0,
    };
    entry.runs += b.runsTotal;
    if (b.isWicket) entry.wickets += 1;
    entry.extras += b.runsExtra;
    if (b.runsBat === 4) entry.fours += 1;
    if (b.runsBat === 6) entry.sixes += 1;
    if (b.isLegal) entry.legalBalls += 1;
    entry.maxScoreAfter = b.scoreAfter;
    entry.maxWicketsAfter = b.wicketsAfter;
    overMap.set(overNum, entry);
  }

  const sortedOvers = [...overMap.keys()].sort((a, b) => a - b);
  const points: OverChartPoint[] = [];
  let runningRuns = 0;
  let runningWickets = 0;
  let runningLegalBalls = 0;

  for (const overNumber of sortedOvers) {
    const entry = overMap.get(overNumber)!;
    runningRuns += entry.runs;
    runningWickets += entry.wickets;
    runningLegalBalls += entry.legalBalls;

    const runRateAtOver =
      runningLegalBalls > 0 ? Number(((runningRuns * 6) / runningLegalBalls).toFixed(2)) : 0;
    const overRunRate =
      entry.legalBalls > 0
        ? Number(((entry.runs * 6) / entry.legalBalls).toFixed(2))
        : Number(entry.runs.toFixed(2));

    points.push({
      overNumber,
      runs: entry.runs,
      wickets: entry.wickets,
      extras: entry.extras,
      fours: entry.fours,
      sixes: entry.sixes,
      legalBalls: entry.legalBalls,
      isPartialOver: entry.legalBalls < 6,
      cumulativeRuns: runningRuns,
      cumulativeWickets: runningWickets,
      cumulativeLegalBalls: runningLegalBalls,
      runRateAtOver,
      overRunRate,
    });
  }

  return points;
}

export function computeMatchCharts(balls: BallDTO[], cycleNumber: number): MatchChartsData {
  const ordered = deduplicateSortedBalls(balls, cycleNumber);
  const innings1Balls = ordered.filter((b) => b.innings === 1);
  const innings2Balls = ordered.filter((b) => b.innings === 2);

  const innings1 = buildOverSeries(innings1Balls);
  const innings2 = buildOverSeries(innings2Balls);
  const availableInnings: number[] = [];
  if (innings1.length > 0) availableInnings.push(1);
  if (innings2.length > 0) availableInnings.push(2);

  const maxOver = Math.max(
    0,
    innings1[innings1.length - 1]?.overNumber ?? 0,
    innings2[innings2.length - 1]?.overNumber ?? 0,
  );

  return {
    innings1,
    innings2,
    availableInnings,
    maxOver,
    hasData: innings1.length > 0 || innings2.length > 0,
  };
}

export type MatchTimelineEventKind = 'wicket' | 'six' | 'four' | 'milestone' | 'over_complete';

export interface MatchTimelineEvent {
  id: string;
  seq: number;
  innings: number;
  overNumber: number;
  displayOver: string;
  kind: MatchTimelineEventKind;
  title: string;
  detail: string;
  scoreSnapshot: string;
  team: string;
}

const BATTING_MILESTONES = [50, 100, 150] as const;
const BOWLING_MILESTONES = [3, 5] as const;

export function buildMatchTimeline(
  balls: BallDTO[],
  cycleNumber: number,
  inningsFilter: number | 'all' = 'all',
): MatchTimelineEvent[] {
  const ordered = deduplicateSortedBalls(balls, cycleNumber);
  const events: MatchTimelineEvent[] = [];
  const emittedIds = new Set<string>();

  const batterRuns = new Map<string, number>();
  const batterBalls = new Map<string, number>();
  const bowlerWickets = new Map<string, number>();
  const awardedMilestones = new Set<string>();
  const overAccum = new Map<string, { runs: number; wickets: number }>();

  const pushUnique = (event: MatchTimelineEvent) => {
    if (emittedIds.has(event.id)) return;
    emittedIds.add(event.id);
    if (inningsFilter !== 'all' && event.innings !== inningsFilter) return;
    events.push(event);
  };

  for (const b of ordered) {
    const scoreSnapshot = `${b.scoreAfter}/${b.wicketsAfter} (${b.oversAfter} ov)`;
    const overKey = `${b.innings}:${b.overNumber}`;
    const overStat = overAccum.get(overKey) ?? { runs: 0, wickets: 0 };
    overStat.runs += b.runsTotal;
    if (b.isWicket) overStat.wickets += 1;
    overAccum.set(overKey, overStat);

    const batterKey = `${b.innings}:${b.batterId || b.batterName}`;
    const prevBatterRuns = batterRuns.get(batterKey) ?? 0;
    const nextBatterRuns = prevBatterRuns + b.runsBat;
    batterRuns.set(batterKey, nextBatterRuns);

    const prevBatterBalls = batterBalls.get(batterKey) ?? 0;
    const nextBatterBalls = prevBatterBalls + (b.extraType !== 'WD' ? 1 : 0);
    batterBalls.set(batterKey, nextBatterBalls);

    const bowlerKey = `${b.innings}:${b.bowlerId || b.bowlerName}`;
    const prevBowlerWickets = bowlerWickets.get(bowlerKey) ?? 0;
    const nextBowlerWickets = prevBowlerWickets + (b.isWicket ? 1 : 0);
    bowlerWickets.set(bowlerKey, nextBowlerWickets);

    if (b.isWicket) {
      pushUnique({
        id: `wicket-${cycleNumber}-${b.innings}-${b.seq}`,
        seq: b.seq,
        innings: b.innings,
        overNumber: b.overNumber,
        displayOver: b.displayOver,
        kind: 'wicket',
        title: `Wicket · ${b.batterName} out`,
        detail: `${b.wicketType ? `${b.wicketType} · ` : ''}Bowled by ${b.bowlerName}`,
        scoreSnapshot,
        team: b.battingTeam,
      });
    }

    if (b.runsBat === 6) {
      pushUnique({
        id: `six-${cycleNumber}-${b.innings}-${b.seq}`,
        seq: b.seq,
        innings: b.innings,
        overNumber: b.overNumber,
        displayOver: b.displayOver,
        kind: 'six',
        title: `Six · ${b.batterName}`,
        detail: `6 runs off ${b.bowlerName}${b.extraType ? ` (${b.extraType})` : ''}`,
        scoreSnapshot,
        team: b.battingTeam,
      });
    } else if (b.runsBat === 4) {
      pushUnique({
        id: `four-${cycleNumber}-${b.innings}-${b.seq}`,
        seq: b.seq,
        innings: b.innings,
        overNumber: b.overNumber,
        displayOver: b.displayOver,
        kind: 'four',
        title: `Four · ${b.batterName}`,
        detail: `4 runs off ${b.bowlerName}${b.extraType ? ` (${b.extraType})` : ''}`,
        scoreSnapshot,
        team: b.battingTeam,
      });
    }

    for (const threshold of BATTING_MILESTONES) {
      const mKey = `bat:${cycleNumber}:${batterKey}:${threshold}`;
      if (prevBatterRuns < threshold && nextBatterRuns >= threshold && !awardedMilestones.has(mKey)) {
        awardedMilestones.add(mKey);
        pushUnique({
          id: `milestone-${mKey}`,
          seq: b.seq,
          innings: b.innings,
          overNumber: b.overNumber,
          displayOver: b.displayOver,
          kind: 'milestone',
          title: `${threshold} for ${b.batterName}`,
          detail: `Reached ${nextBatterRuns} runs off ${nextBatterBalls} balls`,
          scoreSnapshot,
          team: b.battingTeam,
        });
      }
    }

    for (const wThreshold of BOWLING_MILESTONES) {
      const mKey = `bowl:${cycleNumber}:${bowlerKey}:${wThreshold}`;
      if (
        prevBowlerWickets < wThreshold &&
        nextBowlerWickets >= wThreshold &&
        !awardedMilestones.has(mKey)
      ) {
        awardedMilestones.add(mKey);
        pushUnique({
          id: `milestone-${mKey}`,
          seq: b.seq,
          innings: b.innings,
          overNumber: b.overNumber,
          displayOver: b.displayOver,
          kind: 'milestone',
          title: `${wThreshold}-wicket haul · ${b.bowlerName}`,
          detail: `${b.bowlerName} reached ${nextBowlerWickets} wickets in Innings ${b.innings}`,
          scoreSnapshot,
          team: b.bowlingTeam,
        });
      }
    }

    if (b.isLegal && b.legalBallNumber > 0 && b.legalBallNumber % 6 === 0) {
      pushUnique({
        id: `over-${cycleNumber}-${b.innings}-${b.overNumber}`,
        seq: b.seq,
        innings: b.innings,
        overNumber: b.overNumber,
        displayOver: `${b.overNumber}.0`,
        kind: 'over_complete',
        title: `End of Over ${b.overNumber}`,
        detail: `${overStat.runs} run${overStat.runs === 1 ? '' : 's'}, ${overStat.wickets} wicket${overStat.wickets === 1 ? '' : 's'} in the over`,
        scoreSnapshot,
        team: b.battingTeam,
      });
    }
  }

  return events;
}

export interface PredictionPerformanceSummary {
  totalPredictions: number;
  scoredCount: number;
  pendingCount: number;
  totalPoints: number;
  exactHits: number;
  adjacentHits: number;
  missedCount: number;
  exactAccuracyPct: string;
  scoringAccuracyPct: string;
  averagePoints: string;
}

export function computePredictionSummary(predictions: PredictionDTO[]): PredictionPerformanceSummary {
  let scoredCount = 0;
  let pendingCount = 0;
  let totalPoints = 0;
  let exactHits = 0;
  let adjacentHits = 0;
  let missedCount = 0;

  for (const pred of predictions) {
    if (pred.status === 'pending') {
      pendingCount += 1;
      continue;
    }
    scoredCount += 1;
    const pts = pred.points ?? 0;
    totalPoints += pts;
    if (pts === 10) exactHits += 1;
    else if (pts === 3) adjacentHits += 1;
    else missedCount += 1;
  }

  const exactAccuracyPct = scoredCount > 0 ? ((exactHits * 100) / scoredCount).toFixed(1) : '0.0';
  const scoringAccuracyPct =
    scoredCount > 0 ? (((exactHits + adjacentHits) * 100) / scoredCount).toFixed(1) : '0.0';
  const averagePoints = scoredCount > 0 ? (totalPoints / scoredCount).toFixed(1) : '0.0';

  return {
    totalPredictions: predictions.length,
    scoredCount,
    pendingCount,
    totalPoints,
    exactHits,
    adjacentHits,
    missedCount,
    exactAccuracyPct,
    scoringAccuracyPct,
    averagePoints,
  };
}
