import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answerMatchQuestion,
  generateBallAiCommentary,
  generateInningsSummary,
  isAnswerStatisticallyGrounded,
  type GroundedMatchFacts,
  type InningsSummaryInput,
} from '../src/server/aiService.ts';
import { closeDatabase, initDatabase } from '../src/db/index.ts';
import { ensureDemoMatchSeeded, simulateNextBall } from '../src/server/cricketEngine.ts';
import type { BallDTO } from '../src/shared/types.ts';

const SAMPLE_GROUNDED_FACTS: GroundedMatchFacts = {
  matchId: 'demo',
  seriesName: 'India vs Australia T20',
  venue: 'Eden Gardens, Kolkata',
  teams: { teamA: 'India', teamB: 'Australia' },
  status: 'live',
  cycleNumber: 1,
  currentInnings: 1,
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  score: '142/4',
  runs: 142,
  wickets: 4,
  overs: '16.0',
  runRate: '8.88',
  target: null,
  requiredRunRate: null,
  firstInnings: { runs: null, wickets: null, overs: null },
  striker: { name: 'Hardik Pandya', runs: 32, balls: 18, fours: 3, sixes: 2, strikeRate: '177.8' },
  nonStriker: { name: 'Ravindra Jadeja', runs: 12, balls: 8, fours: 1, sixes: 0, strikeRate: '150.0' },
  currentBowler: { name: 'Adam Zampa', overs: '3.0', runs: 28, wickets: 2, economy: '9.33' },
  topBatter: { name: 'Dev Patel', runs: 58, balls: 38, strikeRate: '152.6' },
  topBowler: { name: 'Josh Hazlewood', wickets: 2, runs: 22, overs: '4.0', economy: '5.50' },
  boundaries: { fours: 14, sixes: 6 },
  extras: { total: 8, wides: 5, noBalls: 1, legByes: 2 },
  battingCard: [
    { name: 'Dev Patel', runs: 58, balls: 38, fours: 6, sixes: 2, strikeRate: '152.6', isOut: true, dismissalText: 'b Hazlewood' },
    { name: 'Hardik Pandya', runs: 32, balls: 18, fours: 3, sixes: 2, strikeRate: '177.8', isOut: false, dismissalText: null },
    { name: 'Ravindra Jadeja', runs: 12, balls: 8, fours: 1, sixes: 0, strikeRate: '150.0', isOut: false, dismissalText: null },
  ],
  bowlingCard: [
    { name: 'Josh Hazlewood', overs: '4.0', runs: 22, wickets: 2, economy: '5.50', wides: 1, noBalls: 0 },
    { name: 'Adam Zampa', overs: '3.0', runs: 28, wickets: 2, economy: '9.33', wides: 2, noBalls: 0 },
  ],
  overByOver: [
    { over: 15, runs: 14, wickets: 0, legalBalls: 6 },
    { over: 16, runs: 8, wickets: 1, legalBalls: 6 },
  ],
  recentBalls: [
    { seq: 96, displayOver: '15.6', batter: 'Hardik Pandya', bowler: 'Adam Zampa', chip: '6', runsTotal: 6, commentary: 'SIX! Launched over long-on.' },
  ],
  knownPlayerNames: ['Dev Patel', 'Hardik Pandya', 'Ravindra Jadeja', 'Josh Hazlewood', 'Adam Zampa'],
  leaderboardTop: [{ name: 'CricketFan99', points: 30, predictions: 4 }],
};

describe('AI Grounding, Refusal of Unsupported Topics, and Failure Tolerance', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.GEMINI_API_KEY;
    await initDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', autoMigrate: true });
    await ensureDemoMatchSeeded();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('refuses questions outside stored match data without hallucinating', async () => {
    const unsupportedQueries = [
      'What will the weather be tomorrow in London?',
      'What is the stock price of Apple?',
      'How much is bitcoin trading for today?',
      'Can you write a python script for me?',
      'Who won the president election?',
      'How did Virat Kohli play in 1983 world cup?',
      'Tell me a chocolate cake recipe',
    ];

    for (const query of unsupportedQueries) {
      const res = await answerMatchQuestion(query, SAMPLE_GROUNDED_FACTS);
      expect(res.refused).toBe(true);
      expect(res.answer).toContain('I can only answer questions using stored data from this');
    }
  });

  it('strictly answers supported match statistics verbatim from verified stored facts', async () => {
    const scoreRes = await answerMatchQuestion('What is the current score and run rate?', SAMPLE_GROUNDED_FACTS);
    expect(scoreRes.refused).toBe(false);
    expect(scoreRes.answer).toContain('142/4');
    expect(scoreRes.answer).toContain('8.88');

    const topBatterRes = await answerMatchQuestion('Who is the top batter?', SAMPLE_GROUNDED_FACTS);
    expect(topBatterRes.refused).toBe(false);
    expect(topBatterRes.answer).toContain('Dev Patel');
    expect(topBatterRes.answer).toContain('58');

    const topBowlerRes = await answerMatchQuestion('Who is the best bowler?', SAMPLE_GROUNDED_FACTS);
    expect(topBowlerRes.refused).toBe(false);
    expect(topBowlerRes.answer).toContain('Josh Hazlewood');
    expect(topBowlerRes.answer).toContain('2/22');

    const boundariesRes = await answerMatchQuestion('How many fours and sixes have been hit?', SAMPLE_GROUNDED_FACTS);
    expect(boundariesRes.refused).toBe(false);
    expect(boundariesRes.answer).toContain('14 fours and 6 sixes');

    const extrasRes = await answerMatchQuestion('What are the extras breakdown?', SAMPLE_GROUNDED_FACTS);
    expect(extrasRes.refused).toBe(false);
    expect(extrasRes.answer).toContain('Extras: 8 (wides 5, no-balls 1, leg byes 2)');

    const overRes = await answerMatchQuestion('What happened in over 16?', SAMPLE_GROUNDED_FACTS);
    expect(overRes.refused).toBe(false);
    expect(overRes.answer).toContain('Over 16: 8 runs and 1 wicket');
  });

  it('falls back to deterministic factual highlights when AI response is malformed or unavailable', async () => {
    const summaryInput: InningsSummaryInput = {
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      innings: 1,
      runs: 185,
      wickets: 5,
      overs: '20.0',
      runRate: '9.25',
      topBatter: { name: 'Hardik Pandya', runs: 76, balls: 48 },
      topBowler: { name: 'Josh Hazlewood', wickets: 3, runs: 28, overs: '4.0' },
      fours: 18,
      sixes: 8,
      extras: 6,
    };

    const summary = await generateInningsSummary(summaryInput);
    expect(summary.source).toBe('stats');
    expect(summary.summaryText).toContain('India');
    expect(summary.summaryText).toContain('185/5');
    expect(summary.highlights).toHaveLength(3);
    expect(summary.highlights[0]).toContain('185/5');
    expect(summary.highlights[1]).toContain('Hardik Pandya scored 76 off 48 balls');
    expect(summary.highlights[2]).toContain('Josh Hazlewood finished with 3/28');
  });

  it('ensures AI failure or unconfigured API keys never blocks ball simulation, scoring, or persistence', async () => {
    const ball: BallDTO = {
      id: 'ball-1',
      matchId: 'demo',
      seq: 10,
      cycleNumber: 1,
      innings: 1,
      over: 2,
      overNumber: 2,
      ballInOver: 4,
      displayOver: '1.4',
      legalBallNumber: 10,
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      batterId: 'p1',
      batterName: 'Hardik Pandya',
      nonStrikerName: 'Ravindra Jadeja',
      bowlerId: 'b1',
      bowlerName: 'Adam Zampa',
      runsBat: 6,
      runsExtra: 0,
      runsTotal: 6,
      extraType: null,
      isLegal: true,
      isWicket: false,
      wicketType: null,
      isBoundary: true,
      chip: '6',
      scoreAfter: 30,
      wicketsAfter: 1,
      oversAfter: '1.4',
      commentary: 'SIX! Over long on.',
      aiCommentary: null,
      createdAt: new Date().toISOString(),
    };

    // When API key is not configured, generateBallAiCommentary safely returns null without throwing
    const commentary = await generateBallAiCommentary(ball);
    expect(commentary).toBeNull();

    // simulateNextBall with AI commentary enabled in environment; must complete cleanly and return result
    process.env.AI_COMMENTARY_ENABLED = 'true';
    const nextBall = await simulateNextBall('demo');
    expect(nextBall).toBeTruthy();
    expect(nextBall.ball.seq).toBeGreaterThan(0);
    expect(nextBall.match.currentSeq).toBe(nextBall.ball.seq);
  });

  it('detects and rejects fabricated statistics in AI responses via isAnswerStatisticallyGrounded', () => {
    // Factual match score
    expect(isAnswerStatisticallyGrounded('India are currently 142/4 in 16 overs.', SAMPLE_GROUNDED_FACTS)).toBe(true);
    // Fabricated match score
    expect(isAnswerStatisticallyGrounded('India are currently 280/2 in 16 overs.', SAMPLE_GROUNDED_FACTS)).toBe(false);

    // Factual batter runs
    expect(isAnswerStatisticallyGrounded('Hardik Pandya scored 32 runs off 18 balls.', SAMPLE_GROUNDED_FACTS)).toBe(true);
    // Fabricated batter runs
    expect(isAnswerStatisticallyGrounded('Hardik Pandya scored 89 runs off 18 balls.', SAMPLE_GROUNDED_FACTS)).toBe(false);
  });
});
