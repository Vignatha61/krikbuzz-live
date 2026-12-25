import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { matches } from '../src/db/schema.ts';
import {
  ensureDemoMatchSeeded,
  getBallsSince,
  simulateNextBall,
  syncMatchSequence,
} from '../src/server/cricketEngine.ts';

describe('cricket engine atomic sequencing & self-healing', () => {
  beforeAll(async () => {
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('self-heals when matches.currentSeq lags behind max(balls.seq)', async () => {
    const db = getDb();
    const initial = await simulateNextBall('demo', { skipAiCommentary: true });
    const actualMaxSeq = initial.ball.seq;
    expect(actualMaxSeq).toBeGreaterThanOrEqual(7);

    // Simulate the failure state left behind by a non-atomic write / interrupted tick
    await db
      .update(matches)
      .set({ currentSeq: Math.max(0, actualMaxSeq - 3) })
      .where(eq(matches.id, 'demo'));

    const next = await simulateNextBall('demo', { skipAiCommentary: true });
    expect(next.ball.seq).toBe(actualMaxSeq + 1);
    expect(next.match.currentSeq).toBe(actualMaxSeq + 1);
  });

  it('reconciles stale currentSeq on ensureDemoMatchSeeded / syncMatchSequence', async () => {
    const db = getDb();
    const before = await simulateNextBall('demo', { skipAiCommentary: true });
    const realSeq = before.ball.seq;

    await db
      .update(matches)
      .set({ currentSeq: Math.max(0, realSeq - 5) })
      .where(eq(matches.id, 'demo'));

    const repaired = await syncMatchSequence('demo');
    expect(repaired).toBe(realSeq);

    await db
      .update(matches)
      .set({ currentSeq: Math.max(0, realSeq - 2) })
      .where(eq(matches.id, 'demo'));
    await ensureDemoMatchSeeded();

    const [matchRow] = await db.select().from(matches).where(eq(matches.id, 'demo')).limit(1);
    expect(matchRow?.currentSeq).toBe(realSeq);
  });

  it('serializes concurrent simulateNextBall calls with strictly increasing unique seq', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => simulateNextBall('demo', { skipAiCommentary: true })),
    );
    const seqs = results.map((r) => r.ball.seq);
    expect(new Set(seqs).size).toBe(5);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    }

    const persisted = await getBallsSince('demo', seqs[0]! - 1, 20);
    expect(persisted.map((b) => b.seq)).toEqual(seqs);
  });
});
