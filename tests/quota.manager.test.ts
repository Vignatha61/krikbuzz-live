import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { cricketApiQuota, matches } from '../src/db/schema.ts';
import {
  CRICAPI_ENDPOINT_COSTS,
  CRICAPI_PROVIDER,
  getCricketSyncStatus,
  getEndpointHitCost,
  hydrateSyncStateFromDb,
  resetCricketSyncStateForTests,
  setCricketFetchForTests,
  syncMatchesFromProvider,
  syncMatchScorecardAndSquad,
} from '../src/server/cricketDataSync.ts';
import { getMatchDetail, getMatchesList } from '../src/server/cricketEngine.ts';

describe('Weighted CricketData quota manager, concurrency locks, and DB persistence', () => {
  const prevEnv = { ...process.env };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
  });

  beforeEach(() => {
    resetCricketSyncStateForTests();
    setCricketFetchForTests(null);
    process.env.CRICAPI_KEY = 'quota-test-key-never-exposed';
    process.env.CRICAPI_DAILY_LIMIT = '100';
  });

  afterAll(async () => {
    setCricketFetchForTests(null);
    process.env = prevEnv;
    await closeDatabase();
  });

  it('tracks weighted endpoint costs accurately (list=1, scorecard=10, squad=10)', async () => {
    expect(getEndpointHitCost('currentMatches')).toBe(CRICAPI_ENDPOINT_COSTS.currentMatches);
    expect(getEndpointHitCost('matches')).toBe(1);
    expect(getEndpointHitCost('match_scorecard')).toBe(10);
    expect(getEndpointHitCost('match_squad')).toBe(10);

    const calls: string[] = [];
    setCricketFetchForTests(async (url) => {
      calls.push(url);
      if (url.includes('/currentMatches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'weighted-live-1',
                name: 'India vs Australia, 1st T20I',
                matchType: 't20',
                status: 'India need 12 runs in 6 balls',
                teams: ['India', 'Australia'],
                score: [{ r: 170, w: 4, o: 19, inning: 'India Inning 1' }],
                matchStarted: true,
                matchEnded: false,
              },
            ],
          }),
        };
      }
      if (url.includes('/matches')) {
        return { ok: true, status: 200, json: async () => ({ status: 'success', data: [] }) };
      }
      if (url.includes('/match_scorecard')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: {
              scorecard: [
                {
                  inning: 'India Inning 1',
                  batting: [{ batsman: { id: 'p1', name: 'Shubman Gill' }, r: 74, b: 45, '4s': 8, '6s': 2 }],
                  bowling: [],
                },
              ],
            },
          }),
        };
      }
      if (url.includes('/match_squad')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              { teamName: 'India', players: [{ id: 'p1', name: 'Shubman Gill', role: 'Batter' }] },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    await syncMatchesFromProvider({ force: true, includeSchedule: true });
    // 1 (currentMatches) + 1 (matches) = 2 hits
    let status = await getCricketSyncStatus();
    expect(status.callsToday).toBe(2);

    await syncMatchScorecardAndSquad('cd_weighted-live-1');
    // +10 (scorecard) + 10 (squad) = 22 hits
    status = await getCricketSyncStatus();
    expect(status.callsToday).toBe(22);
    expect(status.remainingToday).toBe(78);
  });

  it('deduplicates concurrent sync & match detail requests so parallel traffic cannot bypass quota', async () => {
    let currentMatchesCalls = 0;
    let scorecardCalls = 0;
    let squadCalls = 0;

    setCricketFetchForTests(async (url) => {
      await new Promise((r) => setTimeout(r, 15));
      if (url.includes('/currentMatches')) {
        currentMatchesCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'conc-live-1',
                name: 'England vs New Zealand, 2nd ODI',
                matchType: 'odi',
                status: 'Live',
                teams: ['England', 'New Zealand'],
                score: [{ r: 120, w: 2, o: 20, inning: 'England Inning 1' }],
                matchStarted: true,
                matchEnded: false,
              },
            ],
          }),
        };
      }
      if (url.includes('/match_scorecard')) {
        scorecardCalls += 1;
        return { ok: true, status: 200, json: async () => ({ status: 'success', data: { scorecard: [] } }) };
      }
      if (url.includes('/match_squad')) {
        squadCalls += 1;
        return { ok: true, status: 200, json: async () => ({ status: 'success', data: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: 'success', data: [] }) };
    });

    // 10 simultaneous sync requests must share 1 single flight and 1 API call
    const syncResults = await Promise.all(
      Array.from({ length: 10 }, () => syncMatchesFromProvider({ force: true, includeSchedule: false })),
    );
    expect(currentMatchesCalls).toBe(1);
    expect(syncResults.every((r) => r.synced === 1)).toBe(true);

    // 10 simultaneous scorecard+squad requests for the same match must execute 1 scorecard + 1 squad call
    await Promise.all(
      Array.from({ length: 10 }, () => syncMatchScorecardAndSquad('cd_conc-live-1')),
    );
    expect(scorecardCalls).toBe(1);
    expect(squadCalls).toBe(1);

    const status = await getCricketSyncStatus();
    expect(status.callsToday).toBe(21); // 1 + 10 + 10
  });

  it('persists quota hits and completed match caches in DB across server restarts', async () => {
    let scorecardFetchCount = 0;
    let squadFetchCount = 0;

    setCricketFetchForTests(async (url) => {
      if (url.includes('/currentMatches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'completed-cache-1',
                name: 'South Africa vs Pakistan, 1st Test',
                matchType: 'test',
                status: 'South Africa won by 4 wickets',
                teams: ['South Africa', 'Pakistan'],
                score: [{ r: 220, w: 6, o: 65, inning: 'South Africa Inning 2' }],
                matchStarted: true,
                matchEnded: true,
              },
            ],
          }),
        };
      }
      if (url.includes('/match_scorecard')) {
        scorecardFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: {
              scorecard: [
                {
                  inning: 'South Africa Inning 2',
                  batting: [{ batsman: { id: 'p-bv', name: 'Temba Bavuma' }, r: 64, b: 92, '4s': 7, '6s': 0 }],
                  bowling: [],
                },
              ],
            },
          }),
        };
      }
      if (url.includes('/match_squad')) {
        squadFetchCount += 1;
        return { ok: true, status: 200, json: async () => ({ status: 'success', data: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ status: 'success', data: [] }) };
    });

    await syncMatchesFromProvider({ force: true, includeSchedule: false });
    await syncMatchScorecardAndSquad('cd_completed-cache-1');
    expect(scorecardFetchCount).toBe(1);
    expect(squadFetchCount).toBe(0); // Completed matches never burn squad quota

    const db = getDb();
    const [quotaBefore] = await db
      .select()
      .from(cricketApiQuota)
      .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER));
    expect(quotaBefore?.hitsUsed).toBe(11);

    const [matchRow] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, 'cd_completed-cache-1'));
    expect(matchRow?.scorecardSyncedAt).not.toBeNull();

    // Hydrate from DB and re-check completed match scorecard: must NOT call API again
    await hydrateSyncStateFromDb();
    await syncMatchScorecardAndSquad('cd_completed-cache-1');
    expect(scorecardFetchCount).toBe(1);

    const detail = await getMatchDetail('cd_completed-cache-1');
    expect(detail?.battingCard.some((b) => b.playerName === 'Temba Bavuma')).toBe(true);
  });

  it('reserves final quota headroom for live score updates and degrades gracefully on exhaustion', async () => {
    const calledEndpoints: string[] = [];
    setCricketFetchForTests(async (url) => {
      calledEndpoints.push(url);
      if (url.includes('/currentMatches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            info: { hitsToday: 85, hitsLimit: 100 },
            data: [
              {
                id: 'priority-live-1',
                name: 'Mumbai Indians vs Royal Challengers Bengaluru, IPL',
                matchType: 't20',
                status: 'Mumbai Indians need 15 in 12 balls',
                teams: ['Mumbai Indians', 'Royal Challengers Bengaluru'],
                score: [{ r: 171, w: 3, o: 18, inning: 'Mumbai Indians Inning 1' }],
                matchStarted: true,
                matchEnded: false,
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ status: 'success', data: {} }) };
    });

    // First sync brings hitsUsed up to 85 via provider info.hitsToday
    await syncMatchesFromProvider({ force: true, includeSchedule: false });
    calledEndpoints.length = 0;

    // Scorecard (cost 10, reserve 15) and squad (cost 10, reserve 30) MUST yield cleanly when only 15 hits left
    await syncMatchScorecardAndSquad('cd_priority-live-1');
    expect(calledEndpoints.some((u) => u.includes('/match_scorecard'))).toBe(false);
    expect(calledEndpoints.some((u) => u.includes('/match_squad'))).toBe(false);

    // Live currentMatches update (cost 1, reserve 0) MUST still be allowed
    const liveUpdate = await syncMatchesFromProvider({ force: true, includeSchedule: true });
    expect(liveUpdate.skipped).toBe(false);
    expect(calledEndpoints.some((u) => u.includes('/currentMatches'))).toBe(true);
    // Schedule /matches (reserve 15) yielded cleanly
    expect(calledEndpoints.some((u) => u.includes('/matches'))).toBe(false);

    // Provider reports daily limit blocked -> sets cooldown and leaves cached matches intact
    setCricketFetchForTests(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'failure',
        reason: 'Blocked for the day because of hitting 100 hits today limit',
      }),
    }));
    const exhausted = await syncMatchesFromProvider({ force: true, includeSchedule: false });
    expect(exhausted.synced).toBe(0);
    expect(exhausted.reason).toContain('Blocked');

    // Cached matches remain readable from DB without error
    const cachedMatches = await getMatchesList();
    expect(cachedMatches.some((m) => m.id === 'cd_priority-live-1')).toBe(true);
  });
});
