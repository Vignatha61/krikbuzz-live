import { beforeEach, describe, expect, it } from 'vitest';
import {
  AiBudgetController,
  BoundedCache,
  buildDeterministicGroundedAnswer,
  type GroundedMatchFacts,
} from '../src/server/aiService.ts';
import { isImportantDelivery } from '../src/server/cricketUtils.ts';

const SAMPLE_FACTS: GroundedMatchFacts = {
  matchId: 't20-sample',
  seriesName: 'T20 International Series',
  venue: 'Wankhede Stadium, Mumbai',
  teams: { teamA: 'India', teamB: 'Australia' },
  status: 'live',
  cycleNumber: 1,
  currentInnings: 1,
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  score: '92/3',
  runs: 92,
  wickets: 3,
  overs: '10.0',
  runRate: '9.20',
  target: null,
  requiredRunRate: null,
  firstInnings: { runs: null, wickets: null, overs: null },
  striker: { name: 'Dev Patel', runs: 28, balls: 16, fours: 3, sixes: 1, strikeRate: '175.0' },
  nonStriker: { name: 'Nikhil Verma', runs: 14, balls: 10, fours: 1, sixes: 0, strikeRate: '140.0' },
  currentBowler: { name: 'Kunal Bansal', overs: '2.0', runs: 18, wickets: 1, economy: '9.00' },
  topBatter: { name: 'Suryakumar Yadav', runs: 41, balls: 24, strikeRate: '170.8' },
  topBowler: { name: 'Mitchell Starc', wickets: 2, runs: 19, overs: '2.0', economy: '9.50' },
  boundaries: { fours: 9, sixes: 4 },
  extras: { total: 5, wides: 3, noBalls: 1, legByes: 1 },
  battingCard: [
    { name: 'Suryakumar Yadav', runs: 41, balls: 24, fours: 5, sixes: 2, strikeRate: '170.8', isOut: true, dismissalText: 'caught at long-on' },
    { name: 'Dev Patel', runs: 28, balls: 16, fours: 3, sixes: 1, strikeRate: '175.0', isOut: false, dismissalText: null },
  ],
  bowlingCard: [
    { name: 'Mitchell Starc', overs: '2.0', runs: 19, wickets: 2, economy: '9.50', wides: 1, noBalls: 0 },
  ],
  overByOver: [
    { over: 1, runs: 7, wickets: 0, legalBalls: 6 },
    { over: 5, runs: 16, wickets: 1, legalBalls: 6 },
  ],
  recentBalls: [
    { seq: 60, displayOver: '9.6', batter: 'Dev Patel', bowler: 'Kunal Bansal', chip: '4', runsTotal: 4, commentary: 'FOUR! Cracked through covers.' },
  ],
  knownPlayerNames: ['Suryakumar Yadav', 'Dev Patel', 'Nikhil Verma', 'Mitchell Starc', 'Kunal Bansal'],
  leaderboardTop: [{ name: 'Fan Alpha', points: 23, predictions: 3 }],
};

describe('AiBudgetController', () => {
  let controller: AiBudgetController;

  beforeEach(() => {
    controller = new AiBudgetController();
  });

  it('reserves quota for user-initiated requests and enforces daily budget', () => {
    const cfg = { dailyBudget: 5, reservedForUser: 3, minIntervalMs: 0 };
    const t = 1_700_000_000_000;

    // 2 event calls allowed (5 total - 3 reserved = 2)
    expect(controller.canCall('key-a', 'event', cfg, t)).toBe(true);
    controller.consume(t);
    expect(controller.canCall('key-a', 'event', cfg, t)).toBe(true);
    controller.consume(t);

    // 3rd event call blocked to protect reserved user quota
    expect(controller.canCall('key-a', 'event', cfg, t)).toBe(false);

    // 3 user calls still allowed
    for (let i = 0; i < 3; i++) {
      expect(controller.canCall('key-a', 'user', cfg, t)).toBe(true);
      controller.consume(t);
    }

    // Total daily budget now exhausted
    expect(controller.canCall('key-a', 'user', cfg, t)).toBe(false);
    expect(controller.getStatus('key-a', cfg, t).remainingTotal).toBe(0);
  });

  it('throttles consecutive calls according to minIntervalMs', () => {
    const cfg = { dailyBudget: 20, reservedForUser: 5, minIntervalMs: 5000 };
    const t = 1_700_000_000_000;

    expect(controller.canCall('key-a', 'user', cfg, t)).toBe(true);
    controller.consume(t);
    expect(controller.canCall('key-a', 'user', cfg, t + 2000)).toBe(false);
    expect(controller.canCall('key-a', 'user', cfg, t + 5001)).toBe(true);
  });

  it('circuit-breaks invalid API keys without repeated retries and unlocks on a new key', () => {
    const cfg = { dailyBudget: 20, reservedForUser: 5, minIntervalMs: 0 };
    const t = 1_700_000_000_000;

    controller.recordError('bad-key', { status: 400, body: 'API_KEY_INVALID' }, t);
    expect(controller.canCall('bad-key', 'user', cfg, t + 1000)).toBe(false);
    expect(controller.getStatus('bad-key', cfg, t).invalidKeyDisabled).toBe(true);
    expect(controller.canCall('fresh-good-key', 'user', cfg, t + 1000)).toBe(true);
  });

  it('cools down on 429 rate limits using retry hint', () => {
    const cfg = { dailyBudget: 20, reservedForUser: 5, minIntervalMs: 0 };
    const t = 1_700_000_000_000;

    controller.recordError(
      'rate-limited-key',
      { status: 429, body: 'Rate limit exceeded. Please retry in 2m30s.' },
      t,
    );
    expect(controller.canCall('rate-limited-key', 'user', cfg, t + 60_000)).toBe(false);
    expect(controller.canCall('rate-limited-key', 'user', cfg, t + 151_000)).toBe(true);
  });
});

describe('BoundedCache & key-event filtering', () => {
  it('caches values with TTL and evicts oldest entries past capacity', () => {
    const cache = new BoundedCache<string>(2, 1000);
    cache.set('a', '1', 100);
    cache.set('b', '2', 100);
    cache.set('c', '3', 100);
    expect(cache.get('a', 200)).toBeUndefined();
    expect(cache.get('b', 200)).toBe('2');
    expect(cache.get('c', 1200)).toBeUndefined();
  });

  it('only marks configured key match events as important deliveries', () => {
    delete process.env.AI_COMMENTARY_EVENTS;
    expect(isImportantDelivery({ isWicket: true, runsBat: 0, isBoundary: false })).toBe(true);
    expect(isImportantDelivery({ isWicket: false, runsBat: 6, isBoundary: true })).toBe(true);
    expect(isImportantDelivery({ isWicket: false, runsBat: 4, isBoundary: true })).toBe(false);
    expect(isImportantDelivery({ isWicket: false, runsBat: 1, isBoundary: false })).toBe(false);
    expect(isImportantDelivery({ isWicket: false, runsBat: 0, isBoundary: false })).toBe(false);
  });
});

describe('buildDeterministicGroundedAnswer multipart support', () => {
  it('answers multipart questions combining score, run rate, top batter, top bowler, boundaries, and extras', () => {
    const res = buildDeterministicGroundedAnswer(
      'What is the current score, run rate, top batter, top bowler, fours and sixes, and extras?',
      SAMPLE_FACTS,
    );
    expect(res.refused).toBe(false);
    expect(res.answer).toContain('92/3');
    expect(res.answer).toContain('9.20');
    expect(res.answer).toContain('Suryakumar Yadav');
    expect(res.answer).toContain('Mitchell Starc');
    expect(res.answer).toContain('9 fours and 4 sixes');
    expect(res.answer).toContain('Extras: 5');
  });

  it('answers specific over and named player queries and refuses unsupported topics', () => {
    const overRes = buildDeterministicGroundedAnswer(
      'What happened in over 5 and how did Dev Patel bat?',
      SAMPLE_FACTS,
    );
    expect(overRes.refused).toBe(false);
    expect(overRes.answer).toContain('Over 5: 16 runs');
    expect(overRes.answer).toContain('Dev Patel batting: 28 (16)');

    const bad = buildDeterministicGroundedAnswer(
      'What is the weather in Tokyo and stock price today?',
      SAMPLE_FACTS,
    );
    expect(bad.refused).toBe(true);
  });
});
