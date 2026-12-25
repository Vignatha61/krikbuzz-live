import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { leaderboardEntries, matches, predictions, users } from '../src/db/schema.ts';
import {
  placePrediction,
  DomainError,
  ensureDemoMatchSeeded,
  getLeaderboard,
  scoreCompletedOverPredictions,
} from '../src/server/cricketEngine.ts';

describe('Prediction Integrity, Server-Side Locking, and Leaderboard Scoring', () => {
  let user1Id: string;
  let user2Id: string;
  let user3Id: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();

    const db = getDb();
    const [u1] = await db
      .insert(users)
      .values({ email: 'fan1@krikbuzz.test', name: 'Fan 1', passwordHash: 'hash', role: 'fan' })
      .returning();
    const [u2] = await db
      .insert(users)
      .values({ email: 'fan2@krikbuzz.test', name: 'Fan 2', passwordHash: 'hash', role: 'fan' })
      .returning();
    const [u3] = await db
      .insert(users)
      .values({ email: 'fan3@krikbuzz.test', name: 'Fan 3', passwordHash: 'hash', role: 'fan' })
      .returning();

    user1Id = u1!.id;
    user2Id = u2!.id;
    user3Id = u3!.id;
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('rejects prediction for locked over that has already begun or finished', async () => {
    const db = getDb();
    const [match] = await db.select().from(matches).where(eq(matches.id, 'demo'));
    expect(match).toBeTruthy();

    // Set match legal balls to 6 (Over 1 finished, Over 2 is next predictable)
    await db.update(matches).set({ legalBalls: 6 }).where(eq(matches.id, 'demo'));

    // Attempting to predict Over 1 when Over 1 has finished throws 409 Conflict
    await expect(
      placePrediction('demo', { id: user1Id, name: 'Fan 1' }, { innings: 1, over: 1, bucket: '6-10' }),
    ).rejects.toThrow(DomainError);

    try {
      await placePrediction('demo', { id: user1Id, name: 'Fan 1' }, { innings: 1, over: 1, bucket: '6-10' });
    } catch (err) {
      const domErr = err as DomainError;
      expect(domErr.status).toBe(409);
      expect(domErr.message).toContain('locked because it has already started or finished');
    }
  });

  it('allows valid prediction for upcoming over and rejects duplicate submission by same fan', async () => {
    const created = await placePrediction(
      'demo',
      { id: user1Id, name: 'Fan 1' },
      { innings: 1, over: 2, bucket: '6-10' },
    );

    expect(created.status).toBe('pending');
    expect(created.bucket).toBe('6-10');
    expect(created.over).toBe(2);

    // Submitting duplicate prediction for same user, match, innings, and over
    await expect(
      placePrediction('demo', { id: user1Id, name: 'Fan 1' }, { innings: 1, over: 2, bucket: '11+' }),
    ).rejects.toThrow(DomainError);

    try {
      await placePrediction('demo', { id: user1Id, name: 'Fan 1' }, { innings: 1, over: 2, bucket: '11+' });
    } catch (err) {
      const domErr = err as DomainError;
      expect(domErr.status).toBe(409);
      expect(domErr.message).toContain('already placed a prediction');
    }
  });

  it('atomically handles concurrent duplicate prediction submissions (one succeeds, rest fail with 409)', async () => {
    const promises = Array.from({ length: 5 }, () =>
      placePrediction('demo', { id: user2Id, name: 'Fan 2' }, { innings: 1, over: 2, bucket: '0-5' }).then(
        (res) => ({ status: 'fulfilled' as const, value: res }),
        (err) => ({ status: 'rejected' as const, reason: err as DomainError }),
      ),
    );

    const outcomes = await Promise.all(promises);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');

    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(4);
    for (const r of rejected) {
      expect((r.reason as DomainError).status).toBe(409);
    }
  });

  it('scores exact (10 pts), adjacent (3 pts), and miss (0 pts) correctly and remains idempotent', async () => {
    // User 3 predicts 11+ for Over 2
    await placePrediction('demo', { id: user3Id, name: 'Fan 3' }, { innings: 1, over: 2, bucket: '11+' });

    // Seed balls for Over 2 totaling 14 runs (falls in '11+' bucket)
    // Predictions placed:
    // User 1: '6-10' -> adjacent bucket (11+ is adjacent to 6-10) -> 3 points
    // User 2: '0-5'  -> distant bucket (distance = 2) -> 0 points
    // User 3: '11+'  -> exact bucket -> 10 points
    const db = getDb();
    const { balls: ballsTable } = await import('../src/db/schema.ts');

    await db.insert(ballsTable).values([
      {
        matchId: 'demo',
        seq: 201,
        cycleNumber: 1,
        innings: 1,
        overNumber: 2,
        ballInOver: 1,
        displayOver: '1.1',
        legalBallNumber: 7,
        battingTeam: 'India',
        bowlingTeam: 'Australia',
        batterId: 'p1',
        batterName: 'Batter',
        nonStrikerName: 'NonStriker',
        bowlerId: 'b1',
        bowlerName: 'Bowler',
        runsBat: 6,
        runsExtra: 0,
        runsTotal: 6,
        isLegal: true,
        isWicket: false,
        isBoundary: true,
        chip: '6',
        scoreAfter: 50,
        wicketsAfter: 1,
        oversAfter: '1.1',
        commentary: 'Six!',
      },
      {
        matchId: 'demo',
        seq: 202,
        cycleNumber: 1,
        innings: 1,
        overNumber: 2,
        ballInOver: 2,
        displayOver: '1.2',
        legalBallNumber: 8,
        battingTeam: 'India',
        bowlingTeam: 'Australia',
        batterId: 'p1',
        batterName: 'Batter',
        nonStrikerName: 'NonStriker',
        bowlerId: 'b1',
        bowlerName: 'Bowler',
        runsBat: 4,
        runsExtra: 0,
        runsTotal: 4,
        isLegal: true,
        isWicket: false,
        isBoundary: true,
        chip: '4',
        scoreAfter: 54,
        wicketsAfter: 1,
        oversAfter: '1.2',
        commentary: 'Four!',
      },
      {
        matchId: 'demo',
        seq: 203,
        cycleNumber: 1,
        innings: 1,
        overNumber: 2,
        ballInOver: 3,
        displayOver: '1.3',
        legalBallNumber: 9,
        battingTeam: 'India',
        bowlingTeam: 'Australia',
        batterId: 'p1',
        batterName: 'Batter',
        nonStrikerName: 'NonStriker',
        bowlerId: 'b1',
        bowlerName: 'Bowler',
        runsBat: 4,
        runsExtra: 0,
        runsTotal: 4,
        isLegal: true,
        isWicket: false,
        isBoundary: true,
        chip: '4',
        scoreAfter: 58,
        wicketsAfter: 1,
        oversAfter: '1.3',
        commentary: 'Four!',
      },
    ]);

    // Score predictions for Over 2
    const scoredFirstTime = await scoreCompletedOverPredictions('demo', 1, 1, 2);
    expect(scoredFirstTime).toBe(true);

    // Verify prediction rows updated
    const user1Pred = await db
      .select()
      .from(predictions)
      .where(eq(predictions.userId, user1Id))
      .limit(1);
    expect(user1Pred[0]?.status).toBe('scored');
    expect(user1Pred[0]?.points).toBe(3); // Adjacent hit
    expect(user1Pred[0]?.actualRuns).toBe(14);

    const user2Pred = await db
      .select()
      .from(predictions)
      .where(eq(predictions.userId, user2Id))
      .limit(1);
    expect(user2Pred[0]?.status).toBe('scored');
    expect(user2Pred[0]?.points).toBe(0); // Miss

    const user3Pred = await db
      .select()
      .from(predictions)
      .where(eq(predictions.userId, user3Id))
      .limit(1);
    expect(user3Pred[0]?.status).toBe('scored');
    expect(user3Pred[0]?.points).toBe(10); // Exact hit

    // Verify Leaderboard standings
    const leaderboard = await getLeaderboard('demo');
    const rank1 = leaderboard.find((l) => l.userId === user3Id);
    expect(rank1?.totalPoints).toBe(10);
    expect(rank1?.exactHits).toBe(1);
    expect(rank1?.adjacentHits).toBe(0);

    const rank2 = leaderboard.find((l) => l.userId === user1Id);
    expect(rank2?.totalPoints).toBe(3);
    expect(rank2?.exactHits).toBe(0);
    expect(rank2?.adjacentHits).toBe(1);

    const rank3 = leaderboard.find((l) => l.userId === user2Id);
    expect(rank3?.totalPoints).toBe(0);
    expect(rank3?.exactHits).toBe(0);
    expect(rank3?.adjacentHits).toBe(0);

    // Idempotency check: Calling scoreCompletedOverPredictions again must be a safe no-op
    const scoredSecondTime = await scoreCompletedOverPredictions('demo', 1, 1, 2);
    expect(scoredSecondTime).toBe(false);

    // Leaderboard points must not double
    const leaderboardRecheck = await getLeaderboard('demo');
    const recheckUser3 = leaderboardRecheck.find((l) => l.userId === user3Id);
    expect(recheckUser3?.totalPoints).toBe(10);
    expect(recheckUser3?.exactHits).toBe(1);
  });
});
