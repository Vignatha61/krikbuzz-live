import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { matches } from '../src/db/schema.ts';
import { DEMO_MATCH_ID } from '../src/db/seedData.ts';
import {
  ensureDemoMatchSeeded,
  getMatchDetail,
  getMatchesList,
  isDemoSimulatorEnabled,
  simulateNextBall,
} from '../src/server/cricketEngine.ts';

describe('demo live match simulator visibility and environment guards', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevEnable = process.env.ENABLE_DEMO_SIMULATOR;

  beforeAll(async () => {
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
  });

  afterAll(async () => {
    if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv;
    else delete process.env.NODE_ENV;
    if (prevEnable !== undefined) process.env.ENABLE_DEMO_SIMULATOR = prevEnable;
    else delete process.env.ENABLE_DEMO_SIMULATOR;
    await closeDatabase();
  });

  it('enables demo simulator by default in development and respects explicit opt-out and production guards', () => {
    delete process.env.ENABLE_DEMO_SIMULATOR;

    process.env.NODE_ENV = 'development';
    expect(isDemoSimulatorEnabled()).toBe(true);

    delete process.env.NODE_ENV;
    expect(isDemoSimulatorEnabled()).toBe(true);

    process.env.ENABLE_DEMO_SIMULATOR = 'false';
    process.env.NODE_ENV = 'development';
    expect(isDemoSimulatorEnabled()).toBe(false);

    delete process.env.ENABLE_DEMO_SIMULATOR;
    process.env.NODE_ENV = 'production';
    expect(isDemoSimulatorEnabled()).toBe(false);

    process.env.ENABLE_DEMO_SIMULATOR = 'true';
    expect(isDemoSimulatorEnabled()).toBe(true);
  });

  it('restores an archived demo match row so getMatchDetail and getMatchesList return it as live', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.ENABLE_DEMO_SIMULATOR;

    await ensureDemoMatchSeeded();
    const initial = await getMatchDetail(DEMO_MATCH_ID);
    expect(initial).not.toBeNull();
    expect(initial?.status).toBe('live');

    // Simulate a legacy cleanup having archived the demo match
    const db = getDb();
    await db
      .update(matches)
      .set({ isArchived: true, status: 'completed' })
      .where(eq(matches.id, DEMO_MATCH_ID));

    expect(await getMatchDetail(DEMO_MATCH_ID)).toBeNull();
    expect((await getMatchesList()).some((m) => m.id === DEMO_MATCH_ID)).toBe(false);

    // Restart seeding should unarchive and restore live status while preserving seq
    await ensureDemoMatchSeeded();

    const restored = await getMatchDetail(DEMO_MATCH_ID);
    expect(restored).not.toBeNull();
    expect(restored?.status).toBe('live');
    expect(restored?.currentSeq).toBe(initial?.currentSeq);
    expect((await getMatchesList())[0]?.id).toBe(DEMO_MATCH_ID);

    const next = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
    expect(next.ball.seq).toBe((initial?.currentSeq ?? 0) + 1);
  });
});
