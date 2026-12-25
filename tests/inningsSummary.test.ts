import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { inningsSummaries, matches } from '../src/db/schema.ts';
import { DEMO_MATCH_ID } from '../src/db/seedData.ts';
import {
  aiBudgetController,
  generateInningsSummary,
  isInningsSummaryStatisticallyGrounded,
  type InningsSummaryInput,
} from '../src/server/aiService.ts';
import {
  ensureDemoMatchSeeded,
  getMatchDetail,
  setEngineCallbacks,
  simulateNextBall,
  triggerInningsSummary,
} from '../src/server/cricketEngine.ts';
import type { InningsSummaryDTO } from '../src/shared/types.ts';

const SAMPLE_INNINGS_INPUT: InningsSummaryInput = {
  battingTeam: 'Mumbai Strikers',
  bowlingTeam: 'Chennai Royals',
  innings: 1,
  runs: 174,
  wickets: 5,
  overs: '20.0',
  runRate: '8.70',
  topBatter: { name: 'Aarav Mehta', runs: 68, balls: 42 },
  topBowler: { name: 'Vikram Nair', wickets: 3, runs: 29, overs: '4.0' },
  fours: 16,
  sixes: 7,
  extras: 9,
};

describe('G2: AI Innings Summary generation, grounding, persistence & duplicate protection', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;
    await initDatabase({ pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  beforeEach(() => {
    aiBudgetController.reset();
    delete process.env.GEMINI_API_KEY;
  });

  it('produces exactly 3 factual highlights and deterministic fallback when GEMINI_API_KEY is missing or budget exhausted', async () => {
    const result = await generateInningsSummary(SAMPLE_INNINGS_INPUT);

    expect(result.source).toBe('stats');
    expect(result.highlights).toHaveLength(3);
    expect(result.summaryText).toContain('Mumbai Strikers');
    expect(result.summaryText).toContain('174/5');
    expect(result.highlights.join(' ')).toContain('Aarav Mehta');
    expect(result.highlights.join(' ')).toContain('Vikram Nair');
    expect(result.highlights.join(' ')).toContain('3/29');
  });

  it('accepts statistically grounded AI summary and rejects fabricated scores or ungrounded statistics', () => {
    const groundedSummary = 'Mumbai Strikers finished strongly at 174/5 in 20.0 overs against Chennai Royals.';
    const groundedHighlights = [
      'Mumbai Strikers posted 174/5 at 8.70 runs per over.',
      'Aarav Mehta anchored the innings with 68 off 42 balls.',
      'Vikram Nair led the bowling attack with 3/29 in 4.0 overs.',
    ];
    expect(
      isInningsSummaryStatisticallyGrounded(groundedSummary, groundedHighlights, SAMPLE_INNINGS_INPUT),
    ).toBe(true);

    // Reject fabricated score slash (e.g., 210/2 instead of 174/5)
    expect(
      isInningsSummaryStatisticallyGrounded(
        'Mumbai Strikers surged to 210/2 in 20.0 overs.',
        groundedHighlights,
        SAMPLE_INNINGS_INPUT,
      ),
    ).toBe(false);

    // Reject fabricated large run tally (e.g., 145 runs for top batter when actual was 68)
    expect(
      isInningsSummaryStatisticallyGrounded(
        groundedSummary,
        [
          groundedHighlights[0]!,
          'Aarav Mehta smashed an unbeaten 145 off 42 balls.',
          groundedHighlights[2]!,
        ],
        SAMPLE_INNINGS_INPUT,
      ),
    ).toBe(false);

    // Reject unrelated team omission
    expect(
      isInningsSummaryStatisticallyGrounded(
        'The batting side reached 174/5 in 20.0 overs.',
        ['Posted 174/5.', 'Top score 68.', 'Best bowling 3/29.'],
        SAMPLE_INNINGS_INPUT,
      ),
    ).toBe(false);

    // Reject fewer than 3 highlights
    expect(
      isInningsSummaryStatisticallyGrounded(
        groundedSummary,
        groundedHighlights.slice(0, 2),
        SAMPLE_INNINGS_INPUT,
      ),
    ).toBe(false);
  });

  it('triggers innings summary asynchronously without blocking live delivery and prevents duplicate generation', async () => {
    const db = getDb();
    const emittedSummaries: Array<{ matchId: string; summary: InningsSummaryDTO }> = [];

    setEngineCallbacks({
      onInningsSummary: (matchId, summary) => {
        emittedSummaries.push({ matchId, summary });
      },
    });

    // Advance match to the final ball of innings 1 (legalBalls = oversPerInnings * 6)
    const [matchBefore] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, DEMO_MATCH_ID))
      .limit(1);
    expect(matchBefore).toBeDefined();

    const targetCycle = matchBefore!.cycleNumber;
    const totalBallsAllowed = matchBefore!.oversPerInnings * 6;

    // Set match right at the end of innings 1 so the next simulateNextBall detects inningsEnded
    await db
      .update(matches)
      .set({
        currentInnings: 1,
        legalBalls: totalBallsAllowed,
        totalRuns: 158,
        wickets: 6,
      })
      .where(eq(matches.id, DEMO_MATCH_ID));

    const startMs = performance.now();
    const simResult = await simulateNextBall(DEMO_MATCH_ID, { skipAiCommentary: true });
    const elapsedMs = performance.now() - startMs;

    // Delivery returns quickly without blocking on AI/summary persistence
    expect(elapsedMs).toBeLessThan(2000);
    expect(simResult.match.currentInnings).toBe(2);
    expect(simResult.match.target).toBe(159);

    // Wait briefly for async post-commit summary persistence to complete
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const poll = async () => {
        const rows = await db
          .select()
          .from(inningsSummaries)
          .where(
            and(
              eq(inningsSummaries.matchId, DEMO_MATCH_ID),
              eq(inningsSummaries.cycleNumber, targetCycle),
              eq(inningsSummaries.innings, 1),
            ),
          );
        if (rows.length > 0) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('Timed out waiting for innings summary persistence'));
          return;
        }
        setTimeout(() => void poll(), 30);
      };
      void poll();
    });

    const rowsAfterFirst = await db
      .select()
      .from(inningsSummaries)
      .where(
        and(
          eq(inningsSummaries.matchId, DEMO_MATCH_ID),
          eq(inningsSummaries.cycleNumber, targetCycle),
          eq(inningsSummaries.innings, 1),
        ),
      );
    expect(rowsAfterFirst).toHaveLength(1);
    expect(rowsAfterFirst[0]!.runs).toBe(158);
    expect(rowsAfterFirst[0]!.wickets).toBe(6);
    expect(rowsAfterFirst[0]!.highlights).toHaveLength(3);
    expect(emittedSummaries.some((e) => e.summary.cycleNumber === targetCycle && e.summary.innings === 1)).toBe(true);

    // Re-triggering summary generation for the same innings must NOT create a duplicate row
    await triggerInningsSummary(DEMO_MATCH_ID, targetCycle, 1);
    const rowsAfterSecond = await db
      .select()
      .from(inningsSummaries)
      .where(
        and(
          eq(inningsSummaries.matchId, DEMO_MATCH_ID),
          eq(inningsSummaries.cycleNumber, targetCycle),
          eq(inningsSummaries.innings, 1),
        ),
      );
    expect(rowsAfterSecond).toHaveLength(1);

    // Detail endpoint includes the persisted summary
    const detail = await getMatchDetail(DEMO_MATCH_ID);
    expect(detail?.inningsSummaries.length).toBeGreaterThanOrEqual(1);
    const saved = detail?.inningsSummaries.find(
      (s) => s.cycleNumber === targetCycle && s.innings === 1,
    );
    expect(saved).toBeDefined();
    expect(saved!.highlights).toHaveLength(3);
  });
});
