import { eq, inArray, like, or, sql } from 'drizzle-orm';
import { initDatabase, closeDatabase, getDb } from '../src/db/index.ts';
import {
  matches,
  players,
  matchPlayerStats,
  balls,
  inningsSummaries,
} from '../src/db/schema.ts';
import { MATCH_PRESETS, SEED_PLAYERS, DEMO_MATCH_ID } from '../src/db/seedData.ts';

export async function migrateRealisticCricketData(): Promise<void> {
  await initDatabase();
  const db = getDb();

  console.log('[migration] Starting safe, idempotent migration to realistic cricket data...');

  await db.transaction(async (tx) => {
    // 1. Clean up any unreferenced temporary duplicate ind-* / aus-* player rows
    const candidateDupes = await tx
      .select({ id: players.id })
      .from(players)
      .where(or(like(players.id, 'ind-%'), like(players.id, 'aus-%')));

    if (candidateDupes.length > 0) {
      const dupeIds = candidateDupes.map((r) => r.id);
      const referenced = await tx
        .select({ playerId: matchPlayerStats.playerId })
        .from(matchPlayerStats)
        .where(inArray(matchPlayerStats.playerId, dupeIds));
      const referencedSet = new Set(referenced.map((r) => r.playerId));
      const safeToDelete = dupeIds.filter((id) => !referencedSet.has(id));
      if (safeToDelete.length > 0) {
        await tx.delete(players).where(inArray(players.id, safeToDelete));
        console.log(`[migration] Removed ${safeToDelete.length} unreferenced duplicate player IDs.`);
      }
    }

    // 2. Upsert all realistic players (preserving mm-* and bt-* IDs for FK integrity)
    for (const player of SEED_PLAYERS) {
      await tx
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
    console.log(`[migration] Upserted ${SEED_PLAYERS.length} realistic player records into players table.`);

    // 3. Update existing demo match (preserving current scores, balls, and stats)
    const primaryPreset = MATCH_PRESETS[0]!;
    const [existingMatch] = await tx
      .select()
      .from(matches)
      .where(eq(matches.id, DEMO_MATCH_ID))
      .limit(1);

    if (existingMatch) {
      const nextBattingTeam =
        existingMatch.battingTeam === 'Bengaluru Titans' || existingMatch.battingTeam === 'Australia'
          ? 'Australia'
          : 'India';
      const nextBowlingTeam =
        nextBattingTeam === 'India' ? 'Australia' : 'India';

      await tx
        .update(matches)
        .set({
          seriesName: primaryPreset.seriesName,
          teamA: primaryPreset.teamA,
          teamB: primaryPreset.teamB,
          teamAShort: primaryPreset.teamAShort,
          teamBShort: primaryPreset.teamBShort,
          venue: primaryPreset.venue,
          battingTeam: nextBattingTeam,
          bowlingTeam: nextBowlingTeam,
          updatedAt: new Date(),
        })
        .where(eq(matches.id, DEMO_MATCH_ID));
      console.log(`[migration] Updated match "${DEMO_MATCH_ID}" to ${primaryPreset.teamA} vs ${primaryPreset.teamB}.`);
    } else {
      await tx.insert(matches).values({
        id: primaryPreset.id,
        seriesName: primaryPreset.seriesName,
        teamA: primaryPreset.teamA,
        teamB: primaryPreset.teamB,
        teamAShort: primaryPreset.teamAShort,
        teamBShort: primaryPreset.teamBShort,
        venue: primaryPreset.venue,
        oversPerInnings: primaryPreset.oversPerInnings,
        status: 'live',
        cycleNumber: 1,
        currentInnings: 1,
        battingTeam: primaryPreset.teamA,
        bowlingTeam: primaryPreset.teamB,
        currentSeq: 0,
        totalRuns: 0,
        wickets: 0,
        legalBalls: 0,
      });
      console.log(`[migration] Inserted match "${primaryPreset.id}" (${primaryPreset.teamA} vs ${primaryPreset.teamB}).`);
    }

    // 4. Upsert additional realistic fixtures (England vs India, MI vs RCB)
    for (let i = 1; i < MATCH_PRESETS.length; i++) {
      const p = MATCH_PRESETS[i]!;
      await tx
        .insert(matches)
        .values({
          id: p.id,
          seriesName: p.seriesName,
          teamA: p.teamA,
          teamB: p.teamB,
          teamAShort: p.teamAShort,
          teamBShort: p.teamBShort,
          venue: p.venue,
          oversPerInnings: p.oversPerInnings,
          status: 'live',
          cycleNumber: 1,
          currentInnings: 1,
          battingTeam: p.teamA,
          bowlingTeam: p.teamB,
          currentSeq: 0,
          totalRuns: 0,
          wickets: 0,
          legalBalls: 0,
        })
        .onConflictDoUpdate({
          target: matches.id,
          set: {
            seriesName: p.seriesName,
            teamA: p.teamA,
            teamB: p.teamB,
            teamAShort: p.teamAShort,
            teamBShort: p.teamBShort,
            venue: p.venue,
          },
        });
    }

    // 5. Synchronize existing match_player_stats with real names and teams
    for (const player of SEED_PLAYERS) {
      await tx
        .update(matchPlayerStats)
        .set({
          playerName: player.name,
          team: player.team,
        })
        .where(eq(matchPlayerStats.playerId, player.id));
    }

    // 6. Synchronize existing balls table with real teams and player names
    await tx
      .update(balls)
      .set({
        battingTeam: sql`CASE WHEN ${balls.battingTeam} = 'Bengaluru Titans' THEN 'Australia' WHEN ${balls.battingTeam} = 'Mumbai Mavericks' THEN 'India' ELSE ${balls.battingTeam} END`,
        bowlingTeam: sql`CASE WHEN ${balls.bowlingTeam} = 'Mumbai Mavericks' THEN 'India' WHEN ${balls.bowlingTeam} = 'Bengaluru Titans' THEN 'Australia' ELSE ${balls.bowlingTeam} END`,
      })
      .where(
        or(
          inArray(balls.battingTeam, ['Mumbai Mavericks', 'Bengaluru Titans']),
          inArray(balls.bowlingTeam, ['Mumbai Mavericks', 'Bengaluru Titans']),
        ),
      );

    for (const player of SEED_PLAYERS) {
      await tx
        .update(balls)
        .set({ batterName: player.name })
        .where(eq(balls.batterId, player.id));
      await tx
        .update(balls)
        .set({ bowlerName: player.name })
        .where(eq(balls.bowlerId, player.id));
    }

    // 7. Synchronize innings_summaries
    await tx
      .update(inningsSummaries)
      .set({
        battingTeam: sql`CASE WHEN ${inningsSummaries.battingTeam} = 'Bengaluru Titans' THEN 'Australia' WHEN ${inningsSummaries.battingTeam} = 'Mumbai Mavericks' THEN 'India' ELSE ${inningsSummaries.battingTeam} END`,
      })
      .where(
        inArray(inningsSummaries.battingTeam, ['Mumbai Mavericks', 'Bengaluru Titans']),
      );
  });

  console.log('[migration] Realistic cricket data migration completed successfully.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrateRealisticCricketData()
    .then(async () => {
      await closeDatabase();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('[migration] Migration failed:', err);
      await closeDatabase();
      process.exit(1);
    });
}
