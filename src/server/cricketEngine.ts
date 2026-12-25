import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { getDb, type AppDatabase } from '../db/index.ts';
import {
  balls,
  chatMessages,
  inningsSummaries,
  leaderboardEntries,
  matches,
  matchPlayerStats,
  players,
  predictions,
} from '../db/schema.ts';
import { DEMO_MATCH_ID, MATCH_PRESETS, SEED_PLAYERS } from '../db/seedData.ts';
import type {
  BallDTO,
  BattingRowDTO,
  BowlingRowDTO,
  ChatMessageDTO,
  InningsSummaryDTO,
  LeaderboardEntryDTO,
  MatchDetailDTO,
  MatchSummaryDTO,
  PredictionBucket,
  PredictionDTO,
  UserRole,
} from '../shared/types.ts';
import {
  calculateEconomy,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  formatOvers,
  generateBallOutcome,
  getOverPredictionState,
  isImportantDelivery,
  scorePrediction,
} from './cricketUtils.ts';
import {
  generateBallAiCommentary,
  generateInningsSummary,
  type GroundedMatchFacts,
} from './aiService.ts';
import { CRICAPI_PROVIDER, getTeamSquadPlayers } from './cricketDataSync.ts';

type DbTransaction = Parameters<Parameters<AppDatabase['transaction']>[0]>[0];
type DbOrTx = AppDatabase | DbTransaction;

const RETRYABLE_PG_CODES = new Set([
  '23505', // unique_violation (e.g. multi-instance seq race)
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '57P01', // admin_shutdown
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
]);

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

function isRetryableDbError(err: unknown): boolean {
  const code = getPgErrorCode(err);
  if (code && RETRYABLE_PG_CODES.has(code)) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /connection terminated|ECONNRESET|socket hang up/i.test(msg);
}

export interface EngineCallbacks {
  onBall?: (ball: BallDTO, match: MatchSummaryDTO) => void;
  onBallCommentary?: (matchId: string, seq: number, aiCommentary: string) => void;
  onMatchUpdate?: (match: MatchDetailDTO) => void;
  onLeaderboardUpdate?: (matchId: string, entries: LeaderboardEntryDTO[]) => void;
  onInningsSummary?: (matchId: string, summary: InningsSummaryDTO) => void;
}

const matchMutexes = new Map<string, Promise<unknown>>();
let callbacks: EngineCallbacks = {};

export function setEngineCallbacks(next: EngineCallbacks): void {
  callbacks = next;
}

function runSerialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = matchMutexes.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  matchMutexes.set(
    key,
    next.finally(() => {
      if (matchMutexes.get(key) === next) {
        matchMutexes.delete(key);
      }
    }),
  );
  return next;
}

function mapBallRow(row: typeof balls.$inferSelect): BallDTO {
  return {
    id: row.id,
    matchId: row.matchId,
    seq: row.seq,
    cycleNumber: row.cycleNumber,
    innings: row.innings,
    over: row.overNumber,
    overNumber: row.overNumber,
    ballInOver: row.ballInOver,
    displayOver: row.displayOver,
    legalBallNumber: row.legalBallNumber,
    battingTeam: row.battingTeam,
    bowlingTeam: row.bowlingTeam,
    batterId: row.batterId,
    batterName: row.batterName,
    nonStrikerName: row.nonStrikerName,
    bowlerId: row.bowlerId,
    bowlerName: row.bowlerName,
    runsBat: row.runsBat,
    runsExtra: row.runsExtra,
    runsTotal: row.runsTotal,
    extraType: row.extraType,
    isLegal: row.isLegal,
    isWicket: row.isWicket,
    wicketType: row.wicketType,
    isBoundary: row.isBoundary,
    chip: row.chip,
    scoreAfter: row.scoreAfter,
    wicketsAfter: row.wicketsAfter,
    oversAfter: row.oversAfter,
    commentary: row.commentary,
    aiCommentary: row.aiCommentary,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapBattingRow(row: typeof matchPlayerStats.$inferSelect): BattingRowDTO {
  return {
    playerId: row.playerId,
    playerName: row.playerName,
    team: row.team,
    battingPosition: row.battingPosition,
    runs: row.runs,
    ballsFaced: row.ballsFaced,
    fours: row.fours,
    sixes: row.sixes,
    strikeRate: calculateStrikeRate(row.runs, row.ballsFaced),
    isOut: row.isOut,
    dismissalText: row.dismissalText,
    isAtCrease: row.isAtCrease,
    isOnStrike: row.isOnStrike,
  };
}

function mapBowlingRow(
  row: typeof matchPlayerStats.$inferSelect,
  currentBowlerId: string | null,
): BowlingRowDTO {
  return {
    playerId: row.playerId,
    playerName: row.playerName,
    team: row.team,
    overs: formatOvers(row.ballsBowled),
    ballsBowled: row.ballsBowled,
    maidens: row.maidens,
    runsConceded: row.runsConceded,
    wicketsTaken: row.wicketsTaken,
    economy: calculateEconomy(row.runsConceded, row.ballsBowled),
    wides: row.wides,
    noBalls: row.noBalls,
    isCurrentBowler: row.playerId === currentBowlerId,
  };
}

function mapSummaryRow(row: typeof inningsSummaries.$inferSelect): InningsSummaryDTO {
  return {
    id: row.id,
    cycleNumber: row.cycleNumber,
    innings: row.innings,
    battingTeam: row.battingTeam,
    runs: row.runs,
    wickets: row.wickets,
    overs: row.overs,
    runRate: row.runRate,
    highlights: row.highlights,
    summaryText: row.summaryText,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapPredictionRow(row: typeof predictions.$inferSelect): PredictionDTO {
  return {
    id: row.id,
    matchId: row.matchId,
    userId: row.userId,
    cycleNumber: row.cycleNumber,
    innings: row.innings,
    over: row.overNumber,
    bucket: row.bucket as PredictionBucket,
    status: row.status,
    actualRuns: row.actualRuns,
    points: row.points,
    createdAt: row.createdAt.toISOString(),
  };
}

async function initInningsPlayerStats(
  matchId: string,
  cycleNumber: number,
  innings: number,
  battingTeam: string,
  bowlingTeam: string,
  executor: DbOrTx = getDb(),
) {
  const teamPlayers = await executor.select().from(players).orderBy(asc(players.battingOrder));
  const batters = teamPlayers.filter((p) => p.team === battingTeam);
  const bowlers = teamPlayers.filter((p) => p.team === bowlingTeam);

  const striker = batters[0]!;
  const nonStriker = batters[1]!;
  const bowlingCandidates = bowlers.filter((p) => p.role === 'bowler' || p.role === 'allrounder');
  const openingBowler = bowlingCandidates[0] ?? bowlers[bowlers.length - 1]!;

  const rows = [...batters, ...bowlers].map((p) => {
    const isStriker = p.id === striker.id;
    const isNonStriker = p.id === nonStriker.id;
    return {
      matchId,
      cycleNumber,
      innings,
      playerId: p.id,
      playerName: p.name,
      team: p.team,
      battingPosition: p.battingOrder,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      isOut: false,
      dismissalText: null,
      hasBatted: isStriker || isNonStriker,
      isOnStrike: isStriker,
      isAtCrease: isStriker || isNonStriker,
      ballsBowled: 0,
      runsConceded: 0,
      wicketsTaken: 0,
      wides: 0,
      noBalls: 0,
      maidens: 0,
    };
  });

  await executor
    .insert(matchPlayerStats)
    .values(rows)
    .onConflictDoNothing({
      target: [
        matchPlayerStats.matchId,
        matchPlayerStats.cycleNumber,
        matchPlayerStats.innings,
        matchPlayerStats.playerId,
      ],
    });

  return {
    strikerId: striker.id,
    nonStrikerId: nonStriker.id,
    openingBowlerId: openingBowler.id,
  };
}

export async function syncMatchSequence(matchId: string): Promise<number> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [matchRow] = await tx
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .for('update')
      .limit(1);
    if (!matchRow) return 0;

    const [seqRow] = await tx
      .select({ maxSeq: sql<number>`coalesce(max(${balls.seq}), 0)::int` })
      .from(balls)
      .where(eq(balls.matchId, matchId));
    const maxBallSeq = Number(seqRow?.maxSeq ?? 0);

    if (maxBallSeq > matchRow.currentSeq) {
      await tx
        .update(matches)
        .set({ currentSeq: maxBallSeq, updatedAt: new Date() })
        .where(eq(matches.id, matchId));
      console.warn(
        `[krikbuzz] Reconciled match "${matchId}" currentSeq from ${matchRow.currentSeq} to ${maxBallSeq}.`,
      );
      return maxBallSeq;
    }

    return matchRow.currentSeq;
  });
}

export function isDemoSimulatorEnabled(): boolean {
  if (process.env.ENABLE_DEMO_SIMULATOR === 'true') {
    return true;
  }
  if (process.env.ENABLE_DEMO_SIMULATOR === 'false') {
    return false;
  }
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return true;
}

export async function ensureDemoMatchSeeded(): Promise<void> {
  if (!isDemoSimulatorEnabled()) {
    return;
  }
  const db = getDb();

  for (const player of SEED_PLAYERS) {
    await db
      .insert(players)
      .values(player)
      .onConflictDoUpdate({
        target: players.id,
        set: {
          name: player.name,
          team: player.team,
          teamShort: player.teamShort,
          role: player.role,
          battingOrder: player.battingOrder,
        },
      });
  }

  const preset = MATCH_PRESETS[0]!;
  const [existing] = await db
    .select()
    .from(matches)
    .where(eq(matches.id, preset.id))
    .limit(1);

  if (!existing) {
    await db
      .insert(matches)
      .values({
        id: preset.id,
        seriesName: preset.seriesName,
        teamA: preset.teamA,
        teamB: preset.teamB,
        teamAShort: preset.teamAShort,
        teamBShort: preset.teamBShort,
        venue: preset.venue,
        oversPerInnings: preset.oversPerInnings,
        status: 'live',
        cycleNumber: 1,
        currentInnings: 1,
        battingTeam: preset.teamA,
        bowlingTeam: preset.teamB,
        currentSeq: 0,
        totalRuns: 0,
        wickets: 0,
        legalBalls: 0,
      })
      .onConflictDoNothing({ target: matches.id });

    const starters = await initInningsPlayerStats(
      preset.id,
      1,
      1,
      preset.teamA,
      preset.teamB,
    );

    await db
      .update(matches)
      .set({
        strikerPlayerId: starters.strikerId,
        nonStrikerPlayerId: starters.nonStrikerId,
        currentBowlerId: starters.openingBowlerId,
        updatedAt: new Date(),
      })
      .where(eq(matches.id, preset.id));

    // Seed 6 initial opening deliveries so the scoreboard immediately has live context
    for (let i = 0; i < 6; i++) {
      await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
    }
    return;
  }

  // Smoothly update placeholder series/team names if present
  if (
    existing.teamA === 'Mumbai Mavericks' ||
    existing.seriesName === 'Krikbuzz Premier T20 Series'
  ) {
    const nextBattingTeam =
      existing.battingTeam === 'Bengaluru Titans' ? preset.teamB : preset.teamA;
    const nextBowlingTeam =
      nextBattingTeam === preset.teamA ? preset.teamB : preset.teamA;

    await db
      .update(matches)
      .set({
        seriesName: preset.seriesName,
        teamA: preset.teamA,
        teamB: preset.teamB,
        teamAShort: preset.teamAShort,
        teamBShort: preset.teamBShort,
        venue: preset.venue,
        battingTeam: nextBattingTeam,
        bowlingTeam: nextBowlingTeam,
        updatedAt: new Date(),
      })
      .where(eq(matches.id, preset.id));

    for (const player of SEED_PLAYERS) {
      await db
        .update(matchPlayerStats)
        .set({ playerName: player.name, team: player.team })
        .where(eq(matchPlayerStats.playerId, player.id));
    }
  }

  // Ensure the demo match is visible and active when the simulator is enabled
  // (e.g., if a previous legacy cleanup archived it while preserving user activity).
  if (existing.isArchived) {
    await db
      .update(matches)
      .set({
        isArchived: false,
        status: existing.status === 'completed' || existing.status === 'upcoming' ? 'live' : existing.status,
        updatedAt: new Date(),
      })
      .where(eq(matches.id, preset.id));
    console.log(`[krikbuzz] Restored archived demo match "${preset.id}" (isArchived -> false, status -> live).`);
  }

  // Self-heal if an earlier non-atomic write left balls ahead of matches.currentSeq
  await syncMatchSequence(preset.id);

  // Ensure current innings player stats exist (e.g. after an interrupted rollover)
  const statsCount = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(matchPlayerStats)
    .where(
      and(
        eq(matchPlayerStats.matchId, preset.id),
        eq(matchPlayerStats.cycleNumber, existing.cycleNumber),
        eq(matchPlayerStats.innings, existing.currentInnings),
      ),
    );
  if (Number(statsCount[0]?.count ?? 0) < 2) {
    const starters = await initInningsPlayerStats(
      preset.id,
      existing.cycleNumber,
      existing.currentInnings,
      existing.battingTeam,
      existing.bowlingTeam,
    );
    await db
      .update(matches)
      .set({
        strikerPlayerId: existing.strikerPlayerId ?? starters.strikerId,
        nonStrikerPlayerId: existing.nonStrikerPlayerId ?? starters.nonStrikerId,
        currentBowlerId: existing.currentBowlerId ?? starters.openingBowlerId,
        updatedAt: new Date(),
      })
      .where(eq(matches.id, preset.id));
  }
}

export async function getMatchesList(): Promise<MatchSummaryDTO[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(matches)
    .where(eq(matches.isArchived, false))
    .orderBy(desc(matches.updatedAt), asc(matches.id));

  const statusOrder: Record<string, number> = {
    live: 0,
    innings_break: 1,
    upcoming: 2,
    completed: 3,
  };

  rows.sort((a, b) => {
    const orderDiff = (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
    if (orderDiff !== 0) return orderDiff;
    const aIsTbc = /^(tbc|tba)$/i.test(a.teamA.trim()) || /^(tbc|tba)$/i.test(a.teamB.trim());
    const bIsTbc = /^(tbc|tba)$/i.test(b.teamA.trim()) || /^(tbc|tba)$/i.test(b.teamB.trim());
    if (aIsTbc !== bIsTbc) return aIsTbc ? 1 : -1;
    if (a.status === 'upcoming') {
      const aTime = a.scheduledAt ? a.scheduledAt.getTime() : Number.MAX_SAFE_INTEGER;
      const bTime = b.scheduledAt ? b.scheduledAt.getTime() : Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
    } else {
      const aTime = a.scheduledAt ? a.scheduledAt.getTime() : a.updatedAt.getTime();
      const bTime = b.scheduledAt ? b.scheduledAt.getTime() : b.updatedAt.getTime();
      if (aTime !== bTime) return bTime - aTime;
    }
    return a.id.localeCompare(b.id);
  });

  const results: MatchSummaryDTO[] = [];
  for (const row of rows) {
    results.push(await buildMatchSummary(row));
  }
  return results;
}

async function buildMatchSummary(row: typeof matches.$inferSelect): Promise<MatchSummaryDTO> {
  const db = getDb();
  const [statsRows, recentBallRows] = await Promise.all([
    db
      .select()
      .from(matchPlayerStats)
      .where(
        and(
          eq(matchPlayerStats.matchId, row.id),
          eq(matchPlayerStats.cycleNumber, row.cycleNumber),
          eq(matchPlayerStats.innings, row.currentInnings),
        ),
      ),
    db
      .select({ chip: balls.chip })
      .from(balls)
      .where(eq(balls.matchId, row.id))
      .orderBy(desc(balls.seq))
      .limit(12),
  ]);

  const strikerRow = statsRows.find((s) => s.playerId === row.strikerPlayerId) ?? null;
  const nonStrikerRow = statsRows.find((s) => s.playerId === row.nonStrikerPlayerId) ?? null;
  const bowlerRow = statsRows.find((s) => s.playerId === row.currentBowlerId) ?? null;
  const overState = getOverPredictionState(row.legalBalls, row.oversPerInnings);

  return {
    id: row.id,
    seriesName: row.seriesName,
    teamA: row.teamA,
    teamB: row.teamB,
    teamAShort: row.teamAShort,
    teamBShort: row.teamBShort,
    venue: row.venue,
    oversPerInnings: row.oversPerInnings,
    status: row.status,
    matchType: row.matchType,
    gender: row.gender,
    category: row.category,
    teamAImg: row.teamAImg,
    teamBImg: row.teamBImg,
    scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
    matchStarted: row.matchStarted,
    matchEnded: row.matchEnded,
    provider: row.provider,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    cycleNumber: row.cycleNumber,
    currentInnings: row.currentInnings,
    battingTeam: row.battingTeam,
    bowlingTeam: row.bowlingTeam,
    target: row.target,
    firstInningsRuns: row.firstInningsRuns,
    firstInningsWickets: row.firstInningsWickets,
    firstInningsOvers: row.firstInningsOvers,
    resultText: row.resultText,
    currentSeq: row.currentSeq,
    totalRuns: row.totalRuns,
    wickets: row.wickets,
    legalBalls: row.legalBalls,
    overs: formatOvers(row.legalBalls),
    runRate: calculateRunRate(row.totalRuns, row.legalBalls),
    requiredRunRate: calculateRequiredRunRate(
      row.target,
      row.totalRuns,
      row.legalBalls,
      row.oversPerInnings,
    ),
    currentOverNumber: overState.activeOverNumber,
    nextPredictableOver: overState.nextPredictableOver,
    striker: strikerRow ? mapBattingRow(strikerRow) : null,
    nonStriker: nonStrikerRow ? mapBattingRow(nonStrikerRow) : null,
    currentBowler: bowlerRow ? mapBowlingRow(bowlerRow, row.currentBowlerId) : null,
    recentChips: recentBallRows.map((b) => b.chip).reverse(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getMatchDetail(matchId: string): Promise<MatchDetailDTO | null> {
  const db = getDb();
  const [matchRow] = await db
    .select()
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);
  if (!matchRow || matchRow.isArchived) return null;

  const [statsRows, summaryRows, recentBallRows, squadRows] = await Promise.all([
    db
      .select()
      .from(matchPlayerStats)
      .where(
        and(
          eq(matchPlayerStats.matchId, matchId),
          eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
          eq(matchPlayerStats.innings, matchRow.currentInnings),
        ),
      )
      .orderBy(asc(matchPlayerStats.battingPosition)),
    db
      .select()
      .from(inningsSummaries)
      .where(eq(inningsSummaries.matchId, matchId))
      .orderBy(desc(inningsSummaries.cycleNumber), desc(inningsSummaries.innings))
      .limit(6),
    db
      .select()
      .from(balls)
      .where(eq(balls.matchId, matchId))
      .orderBy(desc(balls.seq))
      .limit(36),
    getTeamSquadPlayers(
      matchRow.teamA,
      matchRow.teamB,
      matchRow.provider === CRICAPI_PROVIDER,
    ),
  ]);

  const strikerRow = statsRows.find((s) => s.playerId === matchRow.strikerPlayerId) ?? null;
  const nonStrikerRow = statsRows.find((s) => s.playerId === matchRow.nonStrikerPlayerId) ?? null;
  const bowlerRow = statsRows.find((s) => s.playerId === matchRow.currentBowlerId) ?? null;
  const overState = getOverPredictionState(matchRow.legalBalls, matchRow.oversPerInnings);

  const summary: MatchSummaryDTO = {
    id: matchRow.id,
    seriesName: matchRow.seriesName,
    teamA: matchRow.teamA,
    teamB: matchRow.teamB,
    teamAShort: matchRow.teamAShort,
    teamBShort: matchRow.teamBShort,
    venue: matchRow.venue,
    oversPerInnings: matchRow.oversPerInnings,
    status: matchRow.status,
    matchType: matchRow.matchType,
    gender: matchRow.gender,
    category: matchRow.category,
    teamAImg: matchRow.teamAImg,
    teamBImg: matchRow.teamBImg,
    scheduledAt: matchRow.scheduledAt ? matchRow.scheduledAt.toISOString() : null,
    matchStarted: matchRow.matchStarted,
    matchEnded: matchRow.matchEnded,
    provider: matchRow.provider,
    lastSyncedAt: matchRow.lastSyncedAt ? matchRow.lastSyncedAt.toISOString() : null,
    cycleNumber: matchRow.cycleNumber,
    currentInnings: matchRow.currentInnings,
    battingTeam: matchRow.battingTeam,
    bowlingTeam: matchRow.bowlingTeam,
    target: matchRow.target,
    firstInningsRuns: matchRow.firstInningsRuns,
    firstInningsWickets: matchRow.firstInningsWickets,
    firstInningsOvers: matchRow.firstInningsOvers,
    resultText: matchRow.resultText,
    currentSeq: matchRow.currentSeq,
    totalRuns: matchRow.totalRuns,
    wickets: matchRow.wickets,
    legalBalls: matchRow.legalBalls,
    overs: formatOvers(matchRow.legalBalls),
    runRate: calculateRunRate(matchRow.totalRuns, matchRow.legalBalls),
    requiredRunRate: calculateRequiredRunRate(
      matchRow.target,
      matchRow.totalRuns,
      matchRow.legalBalls,
      matchRow.oversPerInnings,
    ),
    currentOverNumber: overState.activeOverNumber,
    nextPredictableOver: overState.nextPredictableOver,
    striker: strikerRow ? mapBattingRow(strikerRow) : null,
    nonStriker: nonStrikerRow ? mapBattingRow(nonStrikerRow) : null,
    currentBowler: bowlerRow ? mapBowlingRow(bowlerRow, matchRow.currentBowlerId) : null,
    recentChips: recentBallRows
      .slice(0, 12)
      .map((b) => b.chip)
      .reverse(),
    updatedAt: matchRow.updatedAt.toISOString(),
  };

  const battingCard = statsRows
    .filter((s) => s.team === matchRow.battingTeam && (s.hasBatted || s.isAtCrease || s.isOut))
    .map(mapBattingRow);

  const bowlingCard = statsRows
    .filter(
      (s) =>
        s.team === matchRow.bowlingTeam &&
        (s.ballsBowled > 0 || s.wides > 0 || s.noBalls > 0 || s.playerId === matchRow.currentBowlerId),
    )
    .sort((a, b) => b.wicketsTaken - a.wicketsTaken || a.runsConceded - b.runsConceded)
    .map((s) => mapBowlingRow(s, matchRow.currentBowlerId));

  return {
    ...summary,
    battingCard,
    bowlingCard,
    inningsSummaries: summaryRows.map(mapSummaryRow),
    recentBalls: recentBallRows.map(mapBallRow),
    squad: squadRows,
  };
}

export async function getBallsSince(
  matchId: string,
  sinceSeq: number,
  limit = 100,
  cycleNumber?: number,
): Promise<BallDTO[]> {
  const db = getDb();
  const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? Math.floor(sinceSeq) : 0;
  const conditions = [eq(balls.matchId, matchId), gt(balls.seq, safeSince)];
  if (typeof cycleNumber === 'number' && Number.isInteger(cycleNumber) && cycleNumber > 0) {
    conditions.push(eq(balls.cycleNumber, cycleNumber));
  }
  const rows = await db
    .select()
    .from(balls)
    .where(and(...conditions))
    .orderBy(asc(balls.seq))
    .limit(Math.min(300, Math.max(1, limit)));
  return rows.map(mapBallRow);
}

/**
 * Fetches at most `limit` most-recent balls after `sinceSeq` in ascending seq order.
 * Prevents stale reconnecting WebSocket clients from triggering massive old replay bursts.
 */
export async function getLatestBallsSince(
  matchId: string,
  sinceSeq: number,
  limit = 120,
): Promise<BallDTO[]> {
  const db = getDb();
  const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? Math.floor(sinceSeq) : 0;
  const rows = await db
    .select()
    .from(balls)
    .where(and(eq(balls.matchId, matchId), gt(balls.seq, safeSince)))
    .orderBy(desc(balls.seq))
    .limit(Math.min(200, Math.max(1, limit)));
  return rows.reverse().map(mapBallRow);
}

/**
 * Fetches all missed balls after `sinceSeq` in ascending seq order using bounded pagination,
 * ensuring zero truncation for arbitrarily large gaps (e.g. 121, 250+ missed deliveries) while protecting memory.
 */
export async function getAllBallsSince(matchId: string, sinceSeq: number): Promise<BallDTO[]> {
  const db = getDb();
  let currentSince = Math.max(0, Math.floor(sinceSeq));
  const all: BallDTO[] = [];
  const batchSize = 250;
  while (true) {
    const rows = await db
      .select()
      .from(balls)
      .where(and(eq(balls.matchId, matchId), gt(balls.seq, currentSince)))
      .orderBy(asc(balls.seq))
      .limit(batchSize);
    if (rows.length === 0) break;
    for (const r of rows) {
      all.push(mapBallRow(r));
      currentSince = r.seq;
    }
    if (rows.length < batchSize) break;
  }
  return all;
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntryDTO[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(leaderboardEntries)
    .where(eq(leaderboardEntries.matchId, matchId))
    .orderBy(
      desc(leaderboardEntries.totalPoints),
      desc(leaderboardEntries.exactHits),
      asc(leaderboardEntries.updatedAt),
    )
    .limit(50);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.userId,
    userName: row.userName,
    totalPoints: row.totalPoints,
    predictionsCount: row.predictionsCount,
    exactHits: row.exactHits,
    adjacentHits: row.adjacentHits,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function scoreCompletedOverPredictions(
  matchId: string,
  cycleNumber: number,
  innings: number,
  overNumber: number,
  executor: DbOrTx = getDb(),
): Promise<boolean> {
  const pending = await executor
    .select()
    .from(predictions)
    .where(
      and(
        eq(predictions.matchId, matchId),
        eq(predictions.cycleNumber, cycleNumber),
        eq(predictions.innings, innings),
        eq(predictions.overNumber, overNumber),
        eq(predictions.status, 'pending'),
      ),
    );

  if (pending.length === 0) return false;

  const overBalls = await executor
    .select({ runsTotal: balls.runsTotal })
    .from(balls)
    .where(
      and(
        eq(balls.matchId, matchId),
        eq(balls.cycleNumber, cycleNumber),
        eq(balls.innings, innings),
        eq(balls.overNumber, overNumber),
      ),
    );

  const actualRuns = overBalls.reduce((sum, b) => sum + b.runsTotal, 0);

  for (const pred of pending) {
    const pts = scorePrediction(pred.bucket as PredictionBucket, actualRuns);
    await executor
      .update(predictions)
      .set({
        status: 'scored',
        actualRuns,
        points: pts,
      })
      .where(eq(predictions.id, pred.id));

    await executor
      .update(leaderboardEntries)
      .set({
        totalPoints: sql`${leaderboardEntries.totalPoints} + ${pts}`,
        predictionsCount: sql`${leaderboardEntries.predictionsCount} + 1`,
        exactHits: sql`${leaderboardEntries.exactHits} + ${pts === 10 ? 1 : 0}`,
        adjacentHits: sql`${leaderboardEntries.adjacentHits} + ${pts === 3 ? 1 : 0}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(leaderboardEntries.matchId, matchId),
          eq(leaderboardEntries.userId, pred.userId),
        ),
      );
  }

  return true;
}

export async function createAndPersistInningsSummary(
  matchRow: typeof matches.$inferSelect,
  statsRows: Array<typeof matchPlayerStats.$inferSelect>,
  inningsBalls: Array<typeof balls.$inferSelect>,
): Promise<InningsSummaryDTO | null> {
  const db = getDb();
  const battingRows = statsRows.filter((s) => s.team === matchRow.battingTeam);
  const bowlingRows = statsRows.filter((s) => s.team === matchRow.bowlingTeam);

  const topBatterRow =
    [...battingRows].sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced)[0] ?? null;
  const topBowlerRow =
    [...bowlingRows].sort(
      (a, b) => b.wicketsTaken - a.wicketsTaken || a.runsConceded - b.runsConceded,
    )[0] ?? null;

  const fours = battingRows.reduce((sum, b) => sum + b.fours, 0);
  const sixes = battingRows.reduce((sum, b) => sum + b.sixes, 0);
  const extras = inningsBalls.reduce((sum, b) => sum + b.runsExtra, 0);
  const overs = formatOvers(matchRow.legalBalls);
  const runRate = calculateRunRate(matchRow.totalRuns, matchRow.legalBalls);

  const generated = await generateInningsSummary({
    battingTeam: matchRow.battingTeam,
    bowlingTeam: matchRow.bowlingTeam,
    innings: matchRow.currentInnings,
    runs: matchRow.totalRuns,
    wickets: matchRow.wickets,
    overs,
    runRate,
    topBatter: topBatterRow
      ? { name: topBatterRow.playerName, runs: topBatterRow.runs, balls: topBatterRow.ballsFaced }
      : null,
    topBowler: topBowlerRow
      ? {
          name: topBowlerRow.playerName,
          wickets: topBowlerRow.wicketsTaken,
          runs: topBowlerRow.runsConceded,
          overs: formatOvers(topBowlerRow.ballsBowled),
        }
      : null,
    fours,
    sixes,
    extras,
  });

  const [inserted] = await db
    .insert(inningsSummaries)
    .values({
      matchId: matchRow.id,
      cycleNumber: matchRow.cycleNumber,
      innings: matchRow.currentInnings,
      battingTeam: matchRow.battingTeam,
      runs: matchRow.totalRuns,
      wickets: matchRow.wickets,
      overs,
      runRate,
      highlights: generated.highlights,
      summaryText: generated.summaryText,
      source: generated.source,
    })
    .onConflictDoNothing({
      target: [
        inningsSummaries.matchId,
        inningsSummaries.cycleNumber,
        inningsSummaries.innings,
      ],
    })
    .returning();

  if (inserted) {
    const dto = mapSummaryRow(inserted);
    callbacks.onInningsSummary?.(matchRow.id, dto);
    return dto;
  }
  return null;
}

export async function triggerInningsSummary(
  matchId: string,
  cycleNumber?: number,
  innings?: number,
): Promise<InningsSummaryDTO | null> {
  const db = getDb();
  const [matchRow] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!matchRow) return null;
  const targetCycle = cycleNumber ?? matchRow.cycleNumber;
  const targetInnings = innings ?? matchRow.currentInnings;

  const stats = await db
    .select()
    .from(matchPlayerStats)
    .where(
      and(
        eq(matchPlayerStats.matchId, matchId),
        eq(matchPlayerStats.cycleNumber, targetCycle),
        eq(matchPlayerStats.innings, targetInnings),
      ),
    );
  const inningsBalls = await db
    .select()
    .from(balls)
    .where(
      and(
        eq(balls.matchId, matchId),
        eq(balls.cycleNumber, targetCycle),
        eq(balls.innings, targetInnings),
      ),
    );

  await createAndPersistInningsSummary(
    { ...matchRow, cycleNumber: targetCycle, currentInnings: targetInnings },
    stats,
    inningsBalls,
  );

  const [created] = await db
    .select()
    .from(inningsSummaries)
    .where(
      and(
        eq(inningsSummaries.matchId, matchId),
        eq(inningsSummaries.cycleNumber, targetCycle),
        eq(inningsSummaries.innings, targetInnings),
      ),
    )
    .limit(1);
  return created ? mapSummaryRow(created) : null;
}

export async function simulateNextBall(
  matchId: string,
  options?: { skipAiCommentary?: boolean },
): Promise<{ ball: BallDTO; match: MatchSummaryDTO }> {
  return runSerialized(matchId, async () => {
    const db = getDb();
    const maxAttempts = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const txResult = await db.transaction(async (tx) => {
          let [matchRow] = await tx
            .select()
            .from(matches)
            .where(eq(matches.id, matchId))
            .for('update')
            .limit(1);

          if (!matchRow) {
            throw new Error(`Match "${matchId}" not found.`);
          }

          let pendingSummaryJob: {
            match: typeof matches.$inferSelect;
            stats: Array<typeof matchPlayerStats.$inferSelect>;
            balls: Array<typeof balls.$inferSelect>;
          } | null = null;
          let leaderboardChanged = false;

          const totalBallsAllowed = matchRow.oversPerInnings * 6;
          const inningsEnded =
            matchRow.wickets >= 10 ||
            matchRow.legalBalls >= totalBallsAllowed ||
            (matchRow.currentInnings === 2 &&
              matchRow.target !== null &&
              matchRow.totalRuns >= matchRow.target);

          if (inningsEnded) {
            const completedStats = await tx
              .select()
              .from(matchPlayerStats)
              .where(
                and(
                  eq(matchPlayerStats.matchId, matchId),
                  eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                  eq(matchPlayerStats.innings, matchRow.currentInnings),
                ),
              );
            const completedBalls = await tx
              .select()
              .from(balls)
              .where(
                and(
                  eq(balls.matchId, matchId),
                  eq(balls.cycleNumber, matchRow.cycleNumber),
                  eq(balls.innings, matchRow.currentInnings),
                ),
              );

            // Score final partial over if wickets fell mid-over
            const lastOver = Math.floor(Math.max(0, matchRow.legalBalls - 1) / 6) + 1;
            const scoredFinal = await scoreCompletedOverPredictions(
              matchId,
              matchRow.cycleNumber,
              matchRow.currentInnings,
              lastOver,
              tx,
            );
            if (scoredFinal) leaderboardChanged = true;

            pendingSummaryJob = {
              match: { ...matchRow },
              stats: completedStats,
              balls: completedBalls,
            };

            if (matchRow.currentInnings === 1) {
              const newBattingTeam = matchRow.bowlingTeam;
              const newBowlingTeam = matchRow.battingTeam;
              const starters = await initInningsPlayerStats(
                matchId,
                matchRow.cycleNumber,
                2,
                newBattingTeam,
                newBowlingTeam,
                tx,
              );
              const [updated] = await tx
                .update(matches)
                .set({
                  status: 'live',
                  currentInnings: 2,
                  battingTeam: newBattingTeam,
                  bowlingTeam: newBowlingTeam,
                  target: matchRow.totalRuns + 1,
                  firstInningsRuns: matchRow.totalRuns,
                  firstInningsWickets: matchRow.wickets,
                  firstInningsOvers: formatOvers(matchRow.legalBalls),
                  resultText: `${newBattingTeam} need ${matchRow.totalRuns + 1} to win`,
                  totalRuns: 0,
                  wickets: 0,
                  legalBalls: 0,
                  strikerPlayerId: starters.strikerId,
                  nonStrikerPlayerId: starters.nonStrikerId,
                  currentBowlerId: starters.openingBowlerId,
                  updatedAt: new Date(),
                })
                .where(eq(matches.id, matchId))
                .returning();
              matchRow = updated!;
            } else {
              // Cycle indefinitely into a brand new match while keeping seq strictly increasing!
              const nextCycle = matchRow.cycleNumber + 1;
              const newBattingTeam = nextCycle % 2 === 1 ? matchRow.teamA : matchRow.teamB;
              const newBowlingTeam = nextCycle % 2 === 1 ? matchRow.teamB : matchRow.teamA;
              const starters = await initInningsPlayerStats(
                matchId,
                nextCycle,
                1,
                newBattingTeam,
                newBowlingTeam,
                tx,
              );
              const [updated] = await tx
                .update(matches)
                .set({
                  status: 'live',
                  cycleNumber: nextCycle,
                  currentInnings: 1,
                  battingTeam: newBattingTeam,
                  bowlingTeam: newBowlingTeam,
                  target: null,
                  firstInningsRuns: null,
                  firstInningsWickets: null,
                  firstInningsOvers: null,
                  resultText: null,
                  totalRuns: 0,
                  wickets: 0,
                  legalBalls: 0,
                  strikerPlayerId: starters.strikerId,
                  nonStrikerPlayerId: starters.nonStrikerId,
                  currentBowlerId: starters.openingBowlerId,
                  updatedAt: new Date(),
                })
                .where(eq(matches.id, matchId))
                .returning();
              matchRow = updated!;
            }
          }

          let statsRows = await tx
            .select()
            .from(matchPlayerStats)
            .where(
              and(
                eq(matchPlayerStats.matchId, matchId),
                eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                eq(matchPlayerStats.innings, matchRow.currentInnings),
              ),
            )
            .orderBy(asc(matchPlayerStats.battingPosition));

          let battingRows = statsRows.filter((s) => s.team === matchRow.battingTeam);
          let bowlingRows = statsRows.filter((s) => s.team === matchRow.bowlingTeam);

          if (battingRows.length < 2 || bowlingRows.length < 1) {
            await initInningsPlayerStats(
              matchId,
              matchRow.cycleNumber,
              matchRow.currentInnings,
              matchRow.battingTeam,
              matchRow.bowlingTeam,
              tx,
            );
            statsRows = await tx
              .select()
              .from(matchPlayerStats)
              .where(
                and(
                  eq(matchPlayerStats.matchId, matchId),
                  eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                  eq(matchPlayerStats.innings, matchRow.currentInnings),
                ),
              )
              .orderBy(asc(matchPlayerStats.battingPosition));
            battingRows = statsRows.filter((s) => s.team === matchRow.battingTeam);
            bowlingRows = statsRows.filter((s) => s.team === matchRow.bowlingTeam);
          }

          const striker =
            battingRows.find((s) => s.playerId === matchRow.strikerPlayerId) ?? battingRows[0]!;
          const nonStriker =
            battingRows.find(
              (s) => s.playerId === matchRow.nonStrikerPlayerId && s.playerId !== striker.playerId,
            ) ??
            battingRows.find((s) => s.playerId !== striker.playerId) ??
            battingRows[1]!;
          const bowler =
            bowlingRows.find((s) => s.playerId === matchRow.currentBowlerId) ??
            bowlingRows[bowlingRows.length - 1]!;

          // Compute nextSeq from both matches.currentSeq and max(balls.seq) so stale metadata never collides
          const [seqRow] = await tx
            .select({ maxSeq: sql<number>`coalesce(max(${balls.seq}), 0)::int` })
            .from(balls)
            .where(eq(balls.matchId, matchId));
          const maxBallSeq = Number(seqRow?.maxSeq ?? 0);
          const seqReconciled = maxBallSeq > matchRow.currentSeq;
          const prevSeq = matchRow.currentSeq;
          const nextSeq = Math.max(matchRow.currentSeq, maxBallSeq) + 1;

          const overNumber = Math.floor(matchRow.legalBalls / 6) + 1;
          const outcome = generateBallOutcome(Math.random, {
            batterName: striker.playerName,
            bowlerName: bowler.playerName,
            isPowerplay: overNumber <= 6,
            isDeath: overNumber >= Math.max(1, matchRow.oversPerInnings - 4),
          });

          const newLegalBalls = matchRow.legalBalls + (outcome.isLegal ? 1 : 0);
          const ballInOver = outcome.isLegal
            ? (matchRow.legalBalls % 6) + 1
            : matchRow.legalBalls % 6;
          const completedOversBefore = Math.floor(matchRow.legalBalls / 6);
          const displayOver = outcome.isLegal
            ? `${completedOversBefore}.${ballInOver}`
            : `${completedOversBefore}.${Math.max(1, (matchRow.legalBalls % 6) + 1)}*`;
          const newTotalRuns = matchRow.totalRuns + outcome.runsTotal;
          const newWickets = matchRow.wickets + (outcome.isWicket ? 1 : 0);
          const oversAfter = formatOvers(newLegalBalls);

          // Update striker stats
          const countsAsBallFaced = outcome.extraType !== 'WD';
          const strikerNewRuns = striker.runs + outcome.runsBat;
          const strikerNewBalls = striker.ballsFaced + (countsAsBallFaced ? 1 : 0);
          const strikerNewFours = striker.fours + (outcome.runsBat === 4 ? 1 : 0);
          const strikerNewSixes = striker.sixes + (outcome.runsBat === 6 ? 1 : 0);

          // Update bowler stats (byes/leg-byes are NOT charged to bowler)
          const chargedToBowler =
            outcome.extraType === 'LB' || outcome.extraType === 'B' ? 0 : outcome.runsTotal;
          const bowlerNewBalls = bowler.ballsBowled + (outcome.isLegal ? 1 : 0);
          const bowlerNewRuns = bowler.runsConceded + chargedToBowler;
          const bowlerNewWickets = bowler.wicketsTaken + (outcome.isWicket ? 1 : 0);
          const bowlerNewWides = bowler.wides + (outcome.extraType === 'WD' ? 1 : 0);
          const bowlerNewNoBalls = bowler.noBalls + (outcome.extraType === 'NB' ? 1 : 0);

          await tx
            .update(matchPlayerStats)
            .set({
              runs: strikerNewRuns,
              ballsFaced: strikerNewBalls,
              fours: strikerNewFours,
              sixes: strikerNewSixes,
              hasBatted: true,
              isOut: outcome.isWicket,
              dismissalText: outcome.isWicket
                ? `${outcome.wicketType} b ${bowler.playerName}`
                : null,
              isAtCrease: !outcome.isWicket,
              isOnStrike: !outcome.isWicket,
            })
            .where(eq(matchPlayerStats.id, striker.id));

          await tx
            .update(matchPlayerStats)
            .set({
              ballsBowled: bowlerNewBalls,
              runsConceded: bowlerNewRuns,
              wicketsTaken: bowlerNewWickets,
              wides: bowlerNewWides,
              noBalls: bowlerNewNoBalls,
            })
            .where(eq(matchPlayerStats.id, bowler.id));

          let nextStrikerId = striker.playerId;
          let nextNonStrikerId = nonStriker.playerId;

          if (outcome.isWicket) {
            const nextBatter = battingRows.find(
              (b) =>
                !b.hasBatted &&
                !b.isOut &&
                b.playerId !== striker.playerId &&
                b.playerId !== nonStriker.playerId,
            );
            if (nextBatter) {
              nextStrikerId = nextBatter.playerId;
              await tx
                .update(matchPlayerStats)
                .set({ hasBatted: true, isAtCrease: true, isOnStrike: true })
                .where(eq(matchPlayerStats.id, nextBatter.id));
            }
          } else if (outcome.runsTotal % 2 === 1 && outcome.extraType !== 'WD') {
            nextStrikerId = nonStriker.playerId;
            nextNonStrikerId = striker.playerId;
          }

          const overCompleted = outcome.isLegal && newLegalBalls > 0 && newLegalBalls % 6 === 0;
          let nextBowlerId = bowler.playerId;

          if (overCompleted) {
            // Check maiden over (0 bowler-charged runs in the 6 deliveries of this over)
            const prevBallsInOver = await tx
              .select({
                runsBat: balls.runsBat,
                runsExtra: balls.runsExtra,
                extraType: balls.extraType,
              })
              .from(balls)
              .where(
                and(
                  eq(balls.matchId, matchId),
                  eq(balls.cycleNumber, matchRow.cycleNumber),
                  eq(balls.innings, matchRow.currentInnings),
                  eq(balls.overNumber, overNumber),
                ),
              );
            const prevCharged = prevBallsInOver.reduce(
              (sum, b) =>
                sum + (b.extraType === 'LB' || b.extraType === 'B' ? 0 : b.runsBat + b.runsExtra),
              0,
            );
            if (prevCharged + chargedToBowler === 0) {
              await tx
                .update(matchPlayerStats)
                .set({ maidens: sql`${matchPlayerStats.maidens} + 1` })
                .where(eq(matchPlayerStats.id, bowler.id));
            }

            // Swap strike at end of over
            const tmp = nextStrikerId;
            nextStrikerId = nextNonStrikerId;
            nextNonStrikerId = tmp;

            // Rotate bowler so no bowler bowls consecutive overs
            const bowlingPool = bowlingRows.filter((p) => p.battingPosition >= 5);
            const candidates = (bowlingPool.length >= 2 ? bowlingPool : bowlingRows).filter(
              (p) => p.playerId !== bowler.playerId,
            );
            if (candidates.length > 0) {
              const nextBowlerIdx = Math.floor(newLegalBalls / 6) % candidates.length;
              nextBowlerId = candidates[nextBowlerIdx]?.playerId ?? bowler.playerId;
            }
          }

          // Update strike flags cleanly
          await tx
            .update(matchPlayerStats)
            .set({ isOnStrike: false })
            .where(
              and(
                eq(matchPlayerStats.matchId, matchId),
                eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                eq(matchPlayerStats.innings, matchRow.currentInnings),
                eq(matchPlayerStats.team, matchRow.battingTeam),
              ),
            );
          await tx
            .update(matchPlayerStats)
            .set({ isOnStrike: true })
            .where(
              and(
                eq(matchPlayerStats.matchId, matchId),
                eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                eq(matchPlayerStats.innings, matchRow.currentInnings),
                eq(matchPlayerStats.playerId, nextStrikerId),
              ),
            );

          let resultText: string | null = matchRow.resultText;
          if (matchRow.currentInnings === 2 && matchRow.target !== null) {
            if (newTotalRuns >= matchRow.target) {
              resultText = `${matchRow.battingTeam} won by ${Math.max(1, 10 - newWickets)} wickets`;
            } else if (newWickets >= 10 || newLegalBalls >= totalBallsAllowed) {
              const diff = matchRow.target - 1 - newTotalRuns;
              resultText =
                diff === 0
                  ? 'Match tied'
                  : `${matchRow.bowlingTeam} won by ${diff} run${diff === 1 ? '' : 's'}`;
            } else {
              const runsNeeded = matchRow.target - newTotalRuns;
              const ballsLeft = totalBallsAllowed - newLegalBalls;
              resultText = `${matchRow.battingTeam} need ${runsNeeded} off ${ballsLeft} balls`;
            }
          }

          const [insertedBall] = await tx
            .insert(balls)
            .values({
              matchId,
              seq: nextSeq,
              cycleNumber: matchRow.cycleNumber,
              innings: matchRow.currentInnings,
              overNumber,
              ballInOver,
              displayOver,
              legalBallNumber: newLegalBalls,
              battingTeam: matchRow.battingTeam,
              bowlingTeam: matchRow.bowlingTeam,
              batterId: striker.playerId,
              batterName: striker.playerName,
              nonStrikerName: nonStriker.playerName,
              bowlerId: bowler.playerId,
              bowlerName: bowler.playerName,
              runsBat: outcome.runsBat,
              runsExtra: outcome.runsExtra,
              runsTotal: outcome.runsTotal,
              extraType: outcome.extraType,
              isLegal: outcome.isLegal,
              isWicket: outcome.isWicket,
              wicketType: outcome.wicketType,
              isBoundary: outcome.isBoundary,
              chip: outcome.chip,
              scoreAfter: newTotalRuns,
              wicketsAfter: newWickets,
              oversAfter,
              commentary: outcome.commentaryTemplate,
              aiCommentary: null,
            })
            .returning();

          const [updatedMatch] = await tx
            .update(matches)
            .set({
              currentSeq: nextSeq,
              totalRuns: newTotalRuns,
              wickets: newWickets,
              legalBalls: newLegalBalls,
              strikerPlayerId: nextStrikerId,
              nonStrikerPlayerId: nextNonStrikerId,
              currentBowlerId: nextBowlerId,
              resultText,
              updatedAt: new Date(),
            })
            .where(eq(matches.id, matchId))
            .returning();

          if (overCompleted) {
            const scoredOver = await scoreCompletedOverPredictions(
              matchId,
              matchRow.cycleNumber,
              matchRow.currentInnings,
              overNumber,
              tx,
            );
            if (scoredOver) leaderboardChanged = true;
          }

          return {
            insertedBall: insertedBall!,
            updatedMatch: updatedMatch!,
            pendingSummaryJob,
            leaderboardChanged,
            seqReconciled,
            prevSeq,
            maxBallSeq,
          };
        });

        if (txResult.seqReconciled) {
          console.warn(
            `[krikbuzz] Self-healed match "${matchId}" seq (${txResult.prevSeq} -> max ${txResult.maxBallSeq}, inserted ${txResult.insertedBall.seq}).`,
          );
        }

        // Run post-commit side effects only after the transaction succeeded
        if (txResult.pendingSummaryJob) {
          const job = txResult.pendingSummaryJob;
          void createAndPersistInningsSummary(job.match, job.stats, job.balls).catch((err) =>
            console.warn('Innings summary generation failed:', err),
          );
        }

        if (txResult.leaderboardChanged && callbacks.onLeaderboardUpdate) {
          void getLeaderboard(matchId)
            .then((updatedLeaderboard) => callbacks.onLeaderboardUpdate?.(matchId, updatedLeaderboard))
            .catch((err) => console.warn('Leaderboard broadcast failed:', err));
        }

        const ballDTO = mapBallRow(txResult.insertedBall);
        const matchSummary = await buildMatchSummary(txResult.updatedMatch);

        // Emit immediately (<1s) without blocking on AI commentary
        callbacks.onBall?.(ballDTO, matchSummary);

        // Only call Gemini for configured important match events (e.g., wickets and sixes),
        // never on every routine ball delivery, so free-tier quota is reserved for users.
        const aiCommentaryEnabled = process.env.AI_COMMENTARY_ENABLED !== 'false';
        if (!options?.skipAiCommentary && aiCommentaryEnabled && isImportantDelivery(ballDTO)) {
          void (async () => {
            const aiLine = await generateBallAiCommentary(ballDTO);
            if (!aiLine) return;
            await db
              .update(balls)
              .set({ aiCommentary: aiLine })
              .where(eq(balls.id, txResult.insertedBall.id));
            callbacks.onBallCommentary?.(matchId, ballDTO.seq, aiLine);
          })().catch((err) => console.warn('Async AI commentary failed:', err));
        }

        return { ball: ballDTO, match: matchSummary };
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts && isRetryableDbError(err)) {
          const code = getPgErrorCode(err) ?? 'transient';
          console.warn(
            `[krikbuzz] Retrying simulateNextBall("${matchId}") after ${code} (attempt ${attempt}/${maxAttempts}).`,
          );
          await new Promise((resolve) => setTimeout(resolve, 60 * attempt));
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Failed to simulate next ball.');
  });
}

export class DomainError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function placePrediction(
  matchId: string,
  user: { id: string; name: string },
  input: { innings: number; over: number; bucket: PredictionBucket },
): Promise<PredictionDTO> {
  const db = getDb();
  const [matchRow] = await db
    .select()
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);

  if (!matchRow) {
    throw new DomainError(404, 'Match not found.');
  }

  if (input.innings !== matchRow.currentInnings) {
    throw new DomainError(
      409,
      `Predictions must target the current innings (${matchRow.currentInnings}).`,
    );
  }

  if (input.over < 1 || input.over > matchRow.oversPerInnings) {
    throw new DomainError(
      400,
      `Over must be between 1 and ${matchRow.oversPerInnings}.`,
    );
  }

  const overState = getOverPredictionState(matchRow.legalBalls, matchRow.oversPerInnings);
  if (input.over < overState.nextPredictableOver) {
    throw new DomainError(
      409,
      `Over ${input.over} is locked because it has already started or finished.`,
    );
  }

  const existing = await db
    .select({ id: predictions.id })
    .from(predictions)
    .where(
      and(
        eq(predictions.matchId, matchId),
        eq(predictions.userId, user.id),
        eq(predictions.cycleNumber, matchRow.cycleNumber),
        eq(predictions.innings, input.innings),
        eq(predictions.overNumber, input.over),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    throw new DomainError(
      409,
      `You already placed a prediction for innings ${input.innings}, over ${input.over}.`,
    );
  }

  let created: typeof predictions.$inferSelect;
  try {
    const [row] = await db
      .insert(predictions)
      .values({
        matchId,
        userId: user.id,
        cycleNumber: matchRow.cycleNumber,
        innings: input.innings,
        overNumber: input.over,
        bucket: input.bucket,
        status: 'pending',
      })
      .returning();
    created = row!;
  } catch (err) {
    if (getPgErrorCode(err) === '23505') {
      throw new DomainError(
        409,
        `You already placed a prediction for innings ${input.innings}, over ${input.over}.`,
      );
    }
    throw err;
  }

  // Ensure user appears in leaderboard table so updates are atomic
  await db
    .insert(leaderboardEntries)
    .values({
      matchId,
      userId: user.id,
      userName: user.name,
      totalPoints: 0,
      predictionsCount: 0,
      exactHits: 0,
      adjacentHits: 0,
    })
    .onConflictDoNothing({
      target: [leaderboardEntries.matchId, leaderboardEntries.userId],
    });

  return mapPredictionRow(created!);
}

export async function getUserPredictions(
  matchId: string,
  userId: string,
): Promise<PredictionDTO[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(predictions)
    .where(and(eq(predictions.matchId, matchId), eq(predictions.userId, userId)))
    .orderBy(desc(predictions.createdAt))
    .limit(40);
  return rows.map(mapPredictionRow);
}

export async function getChatMessages(matchId: string, limit = 80): Promise<ChatMessageDTO[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.matchId, matchId))
    .orderBy(desc(chatMessages.createdAt))
    .limit(Math.min(150, Math.max(1, limit)));

  return rows.reverse().map((row) => ({
    id: row.id,
    matchId: row.matchId,
    userId: row.userId,
    userName: row.userName,
    userRole: row.userRole,
    text: row.text,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function saveChatMessage(
  matchId: string,
  user: { id: string; name: string; role: UserRole },
  text: string,
): Promise<ChatMessageDTO> {
  const db = getDb();
  const [matchExists] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(eq(matches.id, matchId))
    .limit(1);
  if (!matchExists) {
    throw new DomainError(404, 'Match not found.');
  }

  const [row] = await db
    .insert(chatMessages)
    .values({
      matchId,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      text,
    })
    .returning();

  return {
    id: row!.id,
    matchId: row!.matchId,
    userId: row!.userId,
    userName: row!.userName,
    userRole: row!.userRole,
    text: row!.text,
    createdAt: row!.createdAt.toISOString(),
  };
}

export async function buildMatchFacts(matchId: string): Promise<GroundedMatchFacts | null> {
  const detail = await getMatchDetail(matchId);
  if (!detail) return null;

  const db = getDb();
  const inningsBalls = await db
    .select()
    .from(balls)
    .where(
      and(
        eq(balls.matchId, matchId),
        eq(balls.cycleNumber, detail.cycleNumber),
        eq(balls.innings, detail.currentInnings),
      ),
    )
    .orderBy(asc(balls.seq));

  const overMap = new Map<number, { over: number; runs: number; wickets: number; legalBalls: number }>();
  let wides = 0;
  let noBalls = 0;
  let legByes = 0;
  let totalExtras = 0;

  for (const b of inningsBalls) {
    totalExtras += b.runsExtra;
    if (b.extraType === 'WD') wides += b.runsExtra;
    if (b.extraType === 'NB') noBalls += b.runsExtra;
    if (b.extraType === 'LB' || b.extraType === 'B') legByes += b.runsExtra;

    const bucket = overMap.get(b.overNumber) ?? {
      over: b.overNumber,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
    };
    bucket.runs += b.runsTotal;
    if (b.isWicket) bucket.wickets += 1;
    if (b.isLegal) bucket.legalBalls += 1;
    overMap.set(b.overNumber, bucket);
  }

  const fours = detail.battingCard.reduce((sum, b) => sum + b.fours, 0);
  const sixes = detail.battingCard.reduce((sum, b) => sum + b.sixes, 0);
  const topBatterRow =
    [...detail.battingCard].sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced)[0] ?? null;
  const topBowlerRow =
    [...detail.bowlingCard].sort(
      (a, b) => b.wicketsTaken - a.wicketsTaken || a.runsConceded - b.runsConceded,
    )[0] ?? null;

  const leaderboard = await getLeaderboard(matchId);
  const allPlayers = await db.select({ name: players.name }).from(players);

  return {
    matchId: detail.id,
    seriesName: detail.seriesName,
    venue: detail.venue,
    teams: { teamA: detail.teamA, teamB: detail.teamB },
    status: detail.status,
    cycleNumber: detail.cycleNumber,
    currentInnings: detail.currentInnings,
    battingTeam: detail.battingTeam,
    bowlingTeam: detail.bowlingTeam,
    score: `${detail.totalRuns}/${detail.wickets}`,
    runs: detail.totalRuns,
    wickets: detail.wickets,
    overs: detail.overs,
    runRate: detail.runRate,
    target: detail.target,
    requiredRunRate: detail.requiredRunRate,
    firstInnings: {
      runs: detail.firstInningsRuns,
      wickets: detail.firstInningsWickets,
      overs: detail.firstInningsOvers,
    },
    striker: detail.striker
      ? {
          name: detail.striker.playerName,
          runs: detail.striker.runs,
          balls: detail.striker.ballsFaced,
          fours: detail.striker.fours,
          sixes: detail.striker.sixes,
          strikeRate: detail.striker.strikeRate,
        }
      : null,
    nonStriker: detail.nonStriker
      ? {
          name: detail.nonStriker.playerName,
          runs: detail.nonStriker.runs,
          balls: detail.nonStriker.ballsFaced,
          fours: detail.nonStriker.fours,
          sixes: detail.nonStriker.sixes,
          strikeRate: detail.nonStriker.strikeRate,
        }
      : null,
    currentBowler: detail.currentBowler
      ? {
          name: detail.currentBowler.playerName,
          overs: detail.currentBowler.overs,
          runs: detail.currentBowler.runsConceded,
          wickets: detail.currentBowler.wicketsTaken,
          economy: detail.currentBowler.economy,
        }
      : null,
    topBatter: topBatterRow
      ? {
          name: topBatterRow.playerName,
          runs: topBatterRow.runs,
          balls: topBatterRow.ballsFaced,
          strikeRate: topBatterRow.strikeRate,
        }
      : null,
    topBowler: topBowlerRow
      ? {
          name: topBowlerRow.playerName,
          wickets: topBowlerRow.wicketsTaken,
          runs: topBowlerRow.runsConceded,
          overs: topBowlerRow.overs,
          economy: topBowlerRow.economy,
        }
      : null,
    boundaries: { fours, sixes },
    extras: { total: totalExtras, wides, noBalls, legByes },
    battingCard: detail.battingCard.map((b) => ({
      name: b.playerName,
      runs: b.runs,
      balls: b.ballsFaced,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      isOut: b.isOut,
      dismissalText: b.dismissalText,
    })),
    bowlingCard: detail.bowlingCard.map((b) => ({
      name: b.playerName,
      overs: b.overs,
      runs: b.runsConceded,
      wickets: b.wicketsTaken,
      economy: b.economy,
      wides: b.wides,
      noBalls: b.noBalls,
    })),
    overByOver: Array.from(overMap.values()).sort((a, b) => a.over - b.over),
    recentBalls: detail.recentBalls.slice(0, 12).map((b) => ({
      seq: b.seq,
      displayOver: b.displayOver,
      batter: b.batterName,
      bowler: b.bowlerName,
      chip: b.chip,
      runsTotal: b.runsTotal,
      commentary: b.aiCommentary ?? b.commentary,
    })),
    knownPlayerNames: allPlayers.map((p) => p.name),
    leaderboardTop: leaderboard.slice(0, 5).map((e) => ({
      name: e.userName,
      points: e.totalPoints,
      predictions: e.predictionsCount,
    })),
  };
}
