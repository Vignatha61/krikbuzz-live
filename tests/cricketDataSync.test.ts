import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDb, initDatabase } from '../src/db/index.ts';
import { matches, predictions, users } from '../src/db/schema.ts';
import { createApiApp } from '../src/server/app.ts';
import { getMatchDetail, getMatchesList } from '../src/server/cricketEngine.ts';
import {
  classifyMatchMetadata,
  deriveMatchStatus,
  getCricketSyncStatus,
  matchInningOwner,
  resetCricketSyncStateForTests,
  setCricketFetchForTests,
  syncMatchesFromProvider,
  syncMatchScorecardAndSquad,
} from '../src/server/cricketDataSync.ts';
import { cleanFictionalProductionData } from '../scripts/migrate-clean-production.ts';

const app = createApiApp();

describe('CricketData real API sync, quota guard, and production cleanup', () => {
  const prevEnv = { ...process.env };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
  });

  beforeEach(() => {
    resetCricketSyncStateForTests();
    setCricketFetchForTests(null);
    delete process.env.CRICAPI_KEY;
    delete process.env.CRICAPI_DAILY_LIMIT;
  });

  afterAll(async () => {
    setCricketFetchForTests(null);
    process.env = prevEnv;
    await closeDatabase();
  });

  it('skips cleanly and returns 0 fabricated matches when CRICAPI_KEY is missing', async () => {
    const syncRes = await syncMatchesFromProvider({ force: true });
    expect(syncRes.skipped).toBe(true);
    expect(syncRes.synced).toBe(0);
    expect(syncRes.reason).toContain('CRICAPI_KEY');

    const statusRes = await request(app).get('/api/cricket/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.configured).toBe(false);
    expect(statusRes.body.counts.totalMatches).toBe(0);
  });

  it('classifies live, upcoming, completed, women, international, IPL, and BBL fixtures accurately', () => {
    const staleDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    expect(
      deriveMatchStatus({
        id: 'stale-1',
        matchStarted: true,
        matchEnded: false,
        dateTimeGMT: staleDate,
        status: 'Live',
      }).status,
    ).toBe('completed');

    expect(
      deriveMatchStatus({
        id: 'up-1',
        matchStarted: false,
        matchEnded: false,
        status: 'Match starts at Mar 25, 14:00 GMT',
      }).status,
    ).toBe('upcoming');

    expect(
      deriveMatchStatus({
        id: 'brk-1',
        matchStarted: true,
        matchEnded: false,
        status: 'Innings break',
      }).status,
    ).toBe('innings_break');

    expect(
      deriveMatchStatus({
        id: 'live-rain-reduced',
        matchStarted: true,
        matchEnded: false,
        score: [{ r: 92, w: 5, o: 21, inning: 'Sri Lanka Women Inning 1' }],
        status: 'Match reduced to 45 overs due to rain - Australia Women opt to bowl',
      }).status,
    ).toBe('live');

    expect(
      deriveMatchStatus({
        id: 'tbc-stale',
        matchStarted: true,
        matchEnded: false,
        teams: ['Tbc', 'Tbc'],
        dateTimeGMT: staleDate,
        score: [],
        status: 'Match starts at Dec 21, 02:30 GMT',
      }).status,
    ).toBe('completed');

    expect(
      matchInningOwner('Jammu and Kashmir,Saurashtra Inning 1', 'Jammu and Kashmir', 'Saurashtra'),
    ).toBe('Saurashtra');
    expect(
      matchInningOwner('Jammu and Kashmir Inning 1', 'Jammu and Kashmir', 'Saurashtra'),
    ).toBe('Jammu and Kashmir');

    const iplMeta = classifyMatchMetadata(
      { id: '1', name: 'MI vs CSK, Indian Premier League', matchType: 't20' },
      'Mumbai Indians',
      'Chennai Super Kings',
    );
    expect(iplMeta.category).toBe('ipl');
    expect(iplMeta.gender).toBe('men');

    const bblWomenMeta = classifyMatchMetadata(
      { id: '2', name: 'Sydney Sixers Women vs Perth Scorchers Women, WBBL', matchType: 't20' },
      'Sydney Sixers Women',
      'Perth Scorchers Women',
    );
    expect(bblWomenMeta.category).toBe('bbl');
    expect(bblWomenMeta.gender).toBe('women');

    const intlMeta = classifyMatchMetadata(
      { id: '3', name: 'India Women vs Australia Women, 2nd T20I', matchType: 't20' },
      'India Women',
      'Australia Women',
    );
    expect(intlMeta.category).toBe('international');
    expect(intlMeta.gender).toBe('women');
  });

  it('syncs live, upcoming, and completed matches from CricketData without duplicates and fetches scorecard + squad', async () => {
    process.env.CRICAPI_KEY = 'secret-test-key-never-leak';
    process.env.CRICAPI_DAILY_LIMIT = '100';

    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    setCricketFetchForTests(async (url) => {
      if (url.includes('/currentMatches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            info: { hitsToday: 1, hitsLimit: 100 },
            data: [
              {
                id: 'real-live-1',
                name: 'India vs England, 3rd T20I',
                matchType: 't20',
                status: 'India need 24 runs in 18 balls',
                venue: 'Eden Gardens, Kolkata',
                dateTimeGMT: new Date().toISOString(),
                teams: ['India', 'England'],
                teamInfo: [
                  { name: 'India', shortname: 'IND', img: 'https://cdn.cricapi.com/ind.png' },
                  { name: 'England', shortname: 'ENG', img: 'https://cdn.cricapi.com/eng.png' },
                ],
                score: [
                  { r: 178, w: 7, o: 20, inning: 'England Inning 1' },
                  { r: 155, w: 4, o: 17, inning: 'India Inning 1' },
                ],
                matchStarted: true,
                matchEnded: false,
              },
              {
                id: 'real-done-1',
                name: 'Mumbai Indians vs Chennai Super Kings, Match 10, IPL',
                matchType: 't20',
                status: 'Mumbai Indians won by 5 wkts',
                venue: 'Wankhede Stadium, Mumbai',
                dateTimeGMT: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
                teams: ['Mumbai Indians', 'Chennai Super Kings'],
                teamInfo: [
                  { name: 'Mumbai Indians', shortname: 'MI' },
                  { name: 'Chennai Super Kings', shortname: 'CSK' },
                ],
                score: [
                  { r: 185, w: 6, o: 20, inning: 'Chennai Super Kings Inning 1' },
                  { r: 186, w: 5, o: 19.2, inning: 'Mumbai Indians Inning 1' },
                ],
                matchStarted: true,
                matchEnded: true,
              },
            ],
          }),
        };
      }

      if (url.includes('/matches')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'success',
            data: [
              {
                id: 'real-upcoming-1',
                name: 'Sydney Sixers vs Melbourne Stars, BBL',
                matchType: 't20',
                status: 'Fixture confirmed',
                venue: 'Sydney Cricket Ground',
                dateTimeGMT: futureIso,
                teams: ['Sydney Sixers', 'Melbourne Stars'],
                matchStarted: false,
                matchEnded: false,
              },
            ],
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
              {
                teamName: 'India',
                shortname: 'IND',
                players: [
                  { id: 'p-surya', name: 'Suryakumar Yadav', role: 'Batter', battingStyle: 'Right Handed Bat' },
                ],
              },
              {
                teamName: 'England',
                shortname: 'ENG',
                players: [
                  { id: 'p-buttler', name: 'Jos Buttler', role: 'WK-Batter', battingStyle: 'Right Handed Bat' },
                ],
              },
            ],
          }),
        };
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
                  inning: 'England Inning 1',
                  batting: [
                    {
                      batsman: { id: 'p-buttler', name: 'Jos Buttler' },
                      'dismissal-text': 'c Yadav b Bumrah',
                      r: 52,
                      b: 31,
                      '4s': 5,
                      '6s': 2,
                    },
                  ],
                  bowling: [],
                },
                {
                  inning: 'India Inning 1',
                  batting: [
                    {
                      batsman: { id: 'p-surya', name: 'Suryakumar Yadav' },
                      'dismissal-text': 'batting',
                      r: 68,
                      b: 34,
                      '4s': 7,
                      '6s': 4,
                    },
                  ],
                  bowling: [
                    {
                      bowler: { id: 'p-archer', name: 'Jofra Archer' },
                      o: 3.4,
                      m: 0,
                      r: 28,
                      w: 2,
                      wd: 1,
                      nb: 0,
                    },
                  ],
                },
              ],
            },
          }),
        };
      }

      return { ok: false, status: 404, json: async () => ({}) };
    });

    const first = await syncMatchesFromProvider({ force: true, includeSchedule: true });
    expect(first.synced).toBe(3);

    // Syncing a second time updates cleanly in-place with zero duplicate rows
    const second = await syncMatchesFromProvider({ force: true, includeSchedule: true });
    expect(second.synced).toBe(3);

    const list = await getMatchesList();
    expect(list).toHaveLength(3);
    // Ordered live -> upcoming -> completed
    expect(list.map((m) => m.status)).toEqual(['live', 'upcoming', 'completed']);
    expect(list[0]!.id).toBe('cd_real-live-1');
    expect(list[0]!.totalRuns).toBe(155);
    expect(list[0]!.wickets).toBe(4);
    expect(list[0]!.overs).toBe('17.0');
    expect(list[0]!.target).toBe(179);

    await syncMatchScorecardAndSquad('cd_real-live-1');
    const detail = await getMatchDetail('cd_real-live-1');
    expect(detail).not.toBeNull();
    expect(detail!.battingCard.some((b) => b.playerName === 'Suryakumar Yadav' && b.runs === 68 && !b.isOut && b.isAtCrease)).toBe(true);
    expect(detail!.striker?.playerName).toBe('Suryakumar Yadav');
    expect(detail!.currentBowler?.playerName).toBe('Jofra Archer');
    expect(detail!.bowlingCard.some((b) => b.playerName === 'Jofra Archer' && b.wicketsTaken === 2)).toBe(true);
    expect(detail!.inningsSummaries.length).toBeGreaterThanOrEqual(1);
    expect(detail!.squad?.some((p) => p.name === 'Jos Buttler')).toBe(true);
  });

  it('enforces daily quota limit, sanitizes API key on errors, and blocks production simulation', async () => {
    process.env.CRICAPI_KEY = 'super-secret-cricapi-token';
    process.env.CRICAPI_DAILY_LIMIT = '1';

    setCricketFetchForTests(async () => {
      throw new Error('Request failed for https://api.cricapi.com/v1/currentMatches?apikey=super-secret-cricapi-token');
    });

    const failRes = await syncMatchesFromProvider({ force: true });
    expect(failRes.synced).toBe(0);
    expect(failRes.reason).not.toContain('super-secret-cricapi-token');
    expect(failRes.reason).toContain('[REDACTED]');

    // Second call respects daily limit of 1 hit
    const limitedRes = await syncMatchesFromProvider({ force: true });
    expect(limitedRes.skipped).toBe(true);
    expect(limitedRes.reason).toContain('Daily CricketData limit reached');

    const status = await getCricketSyncStatus();
    expect(status.callsToday).toBe(1);
    expect(status.remainingToday).toBe(0);

    // Ensure simulation endpoint refuses in production mode
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_DEMO_SIMULATOR;
      const simRes = await request(app).post('/api/matches/cd_real-live-1/simulate');
      expect([401, 403]).toContain(simRes.status);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('archives legacy matches that have user predictions instead of deleting user data', async () => {
    const db = getDb();
    const [u] = await db
      .insert(users)
      .values({
        email: 'hist_fan@krikbuzz.test',
        name: 'Historical Fan',
        passwordHash: 'hash',
        role: 'fan',
        emailVerified: true,
      })
      .returning();

    await db.insert(matches).values({
      id: 'legacy-fixture',
      seriesName: 'Old Series',
      teamA: 'Team One',
      teamB: 'Team Two',
      teamAShort: 'T1',
      teamBShort: 'T2',
      venue: 'Test Ground',
      status: 'live',
      battingTeam: 'Team One',
      bowlingTeam: 'Team Two',
      provider: null,
    });

    await db.insert(predictions).values({
      matchId: 'legacy-fixture',
      userId: u!.id,
      cycleNumber: 1,
      innings: 1,
      overNumber: 2,
      bucket: '6-10',
      status: 'pending',
    });

    const summary = await cleanFictionalProductionData({ syncProvider: false });
    expect(summary.archivedMatches).toContain('legacy-fixture');

    const [archivedRow] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, 'legacy-fixture'));
    expect(archivedRow?.isArchived).toBe(true);

    // Archived match is excluded from public /api/matches
    const activeList = await getMatchesList();
    expect(activeList.some((m) => m.id === 'legacy-fixture')).toBe(false);
  });
});
