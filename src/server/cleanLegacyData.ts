import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import {
  balls,
  chatMessages,
  inningsSummaries,
  leaderboardEntries,
  matches,
  matchPlayerStats,
  players,
  predictions,
  users,
} from '../db/schema.ts';
import { CRICAPI_PROVIDER } from './cricketDataSync.ts';

export interface CleanupSummary {
  cleaned: boolean;
  backupFile: string | null;
  archivedMatches: string[];
  deletedMatches: string[];
  deletedPlayers: number;
  counts: {
    users: number;
    activeMatches: number;
    archivedMatches: number;
    players: number;
    predictions: number;
    leaderboardEntries: number;
    chatMessages: number;
  };
}

export async function cleanLegacyFictionalData(): Promise<CleanupSummary> {
  const db = getDb();

  const legacyMatchesToInspect = await db
    .select({ id: matches.id, seriesName: matches.seriesName })
    .from(matches)
    .where(
      and(
        eq(matches.isArchived, false),
        or(isNull(matches.provider), ne(matches.provider, CRICAPI_PROVIDER)),
      ),
    );

  const legacyPlayers = await db
    .select({ id: players.id })
    .from(players)
    .where(or(isNull(players.provider), ne(players.provider, CRICAPI_PROVIDER)));

  // Check if any legacy players can be safely removed (unreferenced by remaining matchPlayerStats)
  let hasRemovableLegacyData = legacyMatchesToInspect.length > 0;
  if (!hasRemovableLegacyData && legacyPlayers.length > 0) {
    const legacyIds = legacyPlayers.map((p) => p.id);
    const referenced = await db
      .select({ playerId: matchPlayerStats.playerId })
      .from(matchPlayerStats)
      .where(inArray(matchPlayerStats.playerId, legacyIds));
    const referencedSet = new Set(referenced.map((r) => r.playerId));
    hasRemovableLegacyData = legacyIds.some((id) => !referencedSet.has(id));
  }

  let backupFile: string | null = null;
  const archivedMatches: string[] = [];
  const deletedMatches: string[] = [];
  let deletedPlayers = 0;

  if (hasRemovableLegacyData) {
    // Write a backup snapshot of cricket tables & safe user/activity counts before modifying
    try {
      const [matchesSnap, playersSnap, statsSnap, ballsSnap, summariesSnap] = await Promise.all([
        db.select().from(matches),
        db.select().from(players),
        db.select().from(matchPlayerStats),
        db.select().from(balls),
        db.select().from(inningsSummaries),
      ]);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = path.resolve(process.cwd(), 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const filePath = path.join(backupDir, `legacy-cricket-backup-${timestamp}.json`);
      fs.writeFileSync(
        filePath,
        JSON.stringify(
          {
            metadata: {
              timestamp: new Date().toISOString(),
              purpose: 'pre-clean-legacy-fictional-cricket-data',
              counts: {
                matches: matchesSnap.length,
                players: playersSnap.length,
                matchPlayerStats: statsSnap.length,
                balls: ballsSnap.length,
                inningsSummaries: summariesSnap.length,
              },
            },
            tables: {
              matches: matchesSnap,
              players: playersSnap,
              matchPlayerStats: statsSnap,
              balls: ballsSnap,
              inningsSummaries: summariesSnap,
            },
          },
          null,
          2,
        ),
        'utf8',
      );
      backupFile = filePath;
    } catch (err) {
      console.warn('[krikbuzz] Unable to write legacy backup snapshot before cleanup:', err);
    }

    await db.transaction(async (tx) => {
      for (const m of legacyMatchesToInspect) {
        const [predCount] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(predictions)
          .where(eq(predictions.matchId, m.id));
        const [chatCount] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(chatMessages)
          .where(eq(chatMessages.matchId, m.id));
        const [lbCount] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(leaderboardEntries)
          .where(eq(leaderboardEntries.matchId, m.id));

        const hasUserActivity =
          Number(predCount?.count ?? 0) > 0 ||
          Number(chatCount?.count ?? 0) > 0 ||
          Number(lbCount?.count ?? 0) > 0;

        if (hasUserActivity) {
          await tx
            .update(matches)
            .set({ isArchived: true, updatedAt: new Date() })
            .where(eq(matches.id, m.id));
          archivedMatches.push(m.id);
        } else {
          await tx.delete(matches).where(eq(matches.id, m.id));
          deletedMatches.push(m.id);
        }
      }

      if (legacyPlayers.length > 0) {
        const legacyIds = legacyPlayers.map((p) => p.id);
        const referenced = await tx
          .select({ playerId: matchPlayerStats.playerId })
          .from(matchPlayerStats)
          .where(inArray(matchPlayerStats.playerId, legacyIds));
        const referencedSet = new Set(referenced.map((r) => r.playerId));
        const safeToDelete = legacyIds.filter((id) => !referencedSet.has(id));
        if (safeToDelete.length > 0) {
          await tx.delete(players).where(inArray(players.id, safeToDelete));
          deletedPlayers = safeToDelete.length;
        }
      }
    });
  }

  const [
    usersCountRow,
    activeMatchesRow,
    archivedMatchesRow,
    playersCountRow,
    predsCountRow,
    lbCountRow,
    chatsCountRow,
  ] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(users),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(matches)
      .where(eq(matches.isArchived, false)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(matches)
      .where(eq(matches.isArchived, true)),
    db.select({ count: sql<number>`count(*)::int` }).from(players),
    db.select({ count: sql<number>`count(*)::int` }).from(predictions),
    db.select({ count: sql<number>`count(*)::int` }).from(leaderboardEntries),
    db.select({ count: sql<number>`count(*)::int` }).from(chatMessages),
  ]);

  return {
    cleaned: hasRemovableLegacyData,
    backupFile,
    archivedMatches,
    deletedMatches,
    deletedPlayers,
    counts: {
      users: Number(usersCountRow[0]?.count ?? 0),
      activeMatches: Number(activeMatchesRow[0]?.count ?? 0),
      archivedMatches: Number(archivedMatchesRow[0]?.count ?? 0),
      players: Number(playersCountRow[0]?.count ?? 0),
      predictions: Number(predsCountRow[0]?.count ?? 0),
      leaderboardEntries: Number(lbCountRow[0]?.count ?? 0),
      chatMessages: Number(chatsCountRow[0]?.count ?? 0),
    },
  };
}
