import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { BallDTO } from '../shared/types.ts';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export type AiRequestPriority = 'event' | 'user';

export interface AiBudgetConfig {
  dailyBudget: number;
  reservedForUser: number;
  minIntervalMs: number;
}

export interface AiBudgetStatus {
  dayKey: string;
  usedToday: number;
  dailyBudget: number;
  reservedForUser: number;
  remainingTotal: number;
  remainingForEvents: number;
  cooldownActive: boolean;
  invalidKeyDisabled: boolean;
}

function readIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function getAiBudgetConfig(): AiBudgetConfig {
  const dailyBudget = readIntEnv('GEMINI_DAILY_BUDGET', 18, 0, 10000);
  const reservedForUser = Math.min(
    dailyBudget,
    readIntEnv('GEMINI_RESERVED_FOR_USER', 10, 0, dailyBudget),
  );
  const minIntervalMs = readIntEnv('GEMINI_MIN_INTERVAL_MS', 6000, 0, 300_000);
  return { dailyBudget, reservedForUser, minIntervalMs };
}

function currentUtcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function fingerprintKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

function parseRetryDelayMs(message: string): number {
  // Matches phrases like "Please retry in 23h15m15s" or "retry in 45s"
  const match = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i.exec(message);
  if (match) {
    const hours = Number.parseInt(match[1] ?? '0', 10) || 0;
    const mins = Number.parseInt(match[2] ?? '0', 10) || 0;
    const secs = Number.parseInt(match[3] ?? '0', 10) || 0;
    const totalMs = (hours * 3600 + mins * 60 + secs) * 1000;
    if (totalMs > 0) {
      return Math.min(totalMs, 24 * 60 * 60 * 1000);
    }
  }
  return 60 * 60 * 1000; // Default 1-hour cooldown on 429
}

export class BoundedCache<T> {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly map = new Map<string, { value: T; expiresAt: number }>();

  constructor(maxEntries: number, ttlMs: number) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (now > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: now + this.ttlMs });
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export class AiBudgetController {
  private dayKey = currentUtcDayKey();
  private usedToday = 0;
  private lastCallAt = 0;
  private cooldownUntil = 0;
  private disabledKeyFingerprint: string | null = null;
  private loggedState: string | null = null;

  private rollDayIfNeeded(now: number): void {
    const today = currentUtcDayKey(now);
    if (today !== this.dayKey) {
      this.dayKey = today;
      this.usedToday = 0;
      if (now >= this.cooldownUntil) {
        this.cooldownUntil = 0;
        this.loggedState = null;
      }
    }
  }

  canCall(
    apiKey: string,
    priority: AiRequestPriority,
    config: AiBudgetConfig = getAiBudgetConfig(),
    now = Date.now(),
  ): boolean {
    if (!apiKey) return false;
    this.rollDayIfNeeded(now);

    if (this.disabledKeyFingerprint === fingerprintKey(apiKey)) {
      return false;
    }
    if (now < this.cooldownUntil) {
      return false;
    }
    if (this.usedToday >= config.dailyBudget) {
      return false;
    }

    const remaining = config.dailyBudget - this.usedToday;
    if (priority === 'event' && remaining <= config.reservedForUser) {
      return false;
    }
    if (config.minIntervalMs > 0 && this.lastCallAt > 0 && now - this.lastCallAt < config.minIntervalMs) {
      return false;
    }
    return true;
  }

  consume(now = Date.now()): void {
    this.rollDayIfNeeded(now);
    this.usedToday += 1;
    this.lastCallAt = now;
  }

  recordError(apiKey: string, err: unknown, now = Date.now()): void {
    this.rollDayIfNeeded(now);
    const e = err as { status?: number; statusCode?: number; body?: unknown; message?: string };
    const status = e?.status ?? e?.statusCode ?? 0;
    const bodyText =
      typeof e?.body === 'string'
        ? e.body
        : e?.body
          ? JSON.stringify(e.body)
          : '';
    const combined = `${e?.message ?? ''} ${bodyText}`;

    const isInvalidKey =
      status === 403 ||
      /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(combined);
    if (isInvalidKey) {
      this.disabledKeyFingerprint = fingerprintKey(apiKey);
      if (this.loggedState !== `invalid:${this.disabledKeyFingerprint}`) {
        this.loggedState = `invalid:${this.disabledKeyFingerprint}`;
        console.warn(
          '[ai] Gemini API key rejected (invalid/unauthorized). Pausing Gemini calls until the key is updated; using deterministic fallback.',
        );
      }
      return;
    }

    const isRateLimited =
      status === 429 ||
      /RESOURCE_EXHAUSTED|too_many_requests|Rate limit exceeded/i.test(combined);
    if (isRateLimited) {
      const delayMs = parseRetryDelayMs(combined);
      this.cooldownUntil = Math.max(this.cooldownUntil, now + delayMs);
      const mins = Math.max(1, Math.round(delayMs / 60_000));
      if (this.loggedState !== `429:${this.dayKey}`) {
        this.loggedState = `429:${this.dayKey}`;
        console.warn(
          `[ai] Gemini quota/rate limit reached. Cooling down for ~${mins} min without retrying; using deterministic fallback.`,
        );
      }
      return;
    }

    // Transient error: short 60s backoff so we don't hammer the API
    this.cooldownUntil = Math.max(this.cooldownUntil, now + 60_000);
    console.warn(`[ai] Gemini request failed (${status || 'error'}); cooling down briefly and using fallback.`);
  }

  getStatus(apiKey = '', config: AiBudgetConfig = getAiBudgetConfig(), now = Date.now()): AiBudgetStatus {
    this.rollDayIfNeeded(now);
    const remainingTotal = Math.max(0, config.dailyBudget - this.usedToday);
    const remainingForEvents = Math.max(0, remainingTotal - config.reservedForUser);
    return {
      dayKey: this.dayKey,
      usedToday: this.usedToday,
      dailyBudget: config.dailyBudget,
      reservedForUser: config.reservedForUser,
      remainingTotal,
      remainingForEvents,
      cooldownActive: now < this.cooldownUntil,
      invalidKeyDisabled: Boolean(apiKey) && this.disabledKeyFingerprint === fingerprintKey(apiKey),
    };
  }

  reset(): void {
    this.dayKey = currentUtcDayKey();
    this.usedToday = 0;
    this.lastCallAt = 0;
    this.cooldownUntil = 0;
    this.disabledKeyFingerprint = null;
    this.loggedState = null;
  }
}

export const aiBudgetController = new AiBudgetController();

// Bounded caches to avoid redundant API calls
const commentaryCache = new BoundedCache<string>(200, 24 * 60 * 60 * 1000);
const summaryCache = new BoundedCache<{ summaryText: string; highlights: string[]; source: 'gemini' | 'stats' }>(
  100,
  24 * 60 * 60 * 1000,
);
const askCache = new BoundedCache<{ answer: string; refused: boolean }>(120, 60_000);
const moderationCache = new BoundedCache<ModerationResult>(250, 60 * 60 * 1000);

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getGeminiApiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() ?? '';
}

function getGeminiClient(apiKey: string): GoogleGenAI | null {
  if (!apiKey) return null;
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

export function clearAiCaches(): void {
  commentaryCache.clear();
  summaryCache.clear();
  askCache.clear();
  moderationCache.clear();
}

const LOCAL_ABUSE_PATTERNS: RegExp[] = [
  /\b(fuck|fucker|fucking|shit|bitch|asshole|bastard|dickhead|cunt|whore|slut|retard|nigger|faggot|kys)\b/i,
  /\b(kill yourself|i will kill you|die you|go die|threaten to hurt)\b/i,
  /\b(stupid idiot|worthless loser|piece of trash|shut the hell up|pathetic idiot)\b/i,
];

const UNSAFE_MARKUP_PATTERN =
  /<\s*\/?\s*(script|iframe|object|embed|svg|img|style|link|meta)\b|javascript\s*:|on(error|load|click|mouseover)\s*=/i;

const FLOOD_SPAM_PATTERN = /(.)\1{19,}/;

export async function generateBallAiCommentary(ball: BallDTO): Promise<string | null> {
  const cacheKey = `${ball.chip}:${ball.extraType ?? 'none'}:${ball.isWicket ? ball.wicketType ?? 'out' : 'play'}:${ball.batterName}:${ball.bowlerName}:${ball.innings}:${ball.displayOver}:${ball.scoreAfter}:${ball.wicketsAfter}:${ball.oversAfter}`;
  const cached = commentaryCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const apiKey = getGeminiApiKey();
  if (!aiBudgetController.canCall(apiKey, 'event')) {
    return null;
  }

  const ai = getGeminiClient(apiKey);
  if (!ai) return null;

  aiBudgetController.consume();

  try {
    const prompt = [
      `Write exactly ONE punchy, realistic broadcast cricket commentary sentence (max 20 words) for this delivery.`,
      `Do not invent any player names or extra stats beyond what is given.`,
      `Delivery data:`,
      `- Over: ${ball.displayOver} (Innings ${ball.innings})`,
      `- Batter: ${ball.batterName}`,
      `- Bowler: ${ball.bowlerName}`,
      `- Outcome: ${ball.chip} (batRuns=${ball.runsBat}, extraRuns=${ball.runsExtra}, extraType=${ball.extraType ?? 'none'}, wicket=${ball.isWicket ? ball.wicketType ?? 'out' : 'no'})`,
      `- Score after ball: ${ball.battingTeam} ${ball.scoreAfter}/${ball.wicketsAfter} (${ball.oversAfter} ov)`,
    ].join('\n');

    const interaction = await ai.interactions.create({
      model: getGeminiModel(),
      input: prompt,
      system_instruction:
        'You are a crisp T20 cricket commentator. Output exactly one short plain-text sentence with no quotes, emojis, or invented facts.',
      generation_config: { thinking_level: 'minimal' },
      store: false,
    });

    const text = interaction.output_text?.trim().replace(/\s+/g, ' ');
    if (!text) return null;
    const clipped = text.slice(0, 220);
    commentaryCache.set(cacheKey, clipped);
    return clipped;
  } catch (err) {
    aiBudgetController.recordError(apiKey, err);
    return null;
  }
}

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
}

export async function moderateChatMessage(text: string): Promise<ModerationResult> {
  if (UNSAFE_MARKUP_PATTERN.test(text)) {
    return {
      allowed: false,
      reason: 'Message rejected: HTML markup and executable links are not allowed.',
    };
  }

  const urlCount = (text.match(/https?:\/\/\S+/gi) ?? []).length;
  if (urlCount >= 2 || FLOOD_SPAM_PATTERN.test(text)) {
    return {
      allowed: false,
      reason: 'Message rejected as spam or repeated character flooding.',
    };
  }

  for (const pattern of LOCAL_ABUSE_PATTERNS) {
    if (pattern.test(text)) {
      return {
        allowed: false,
        reason: 'Message rejected by moderation for abusive or harmful language.',
      };
    }
  }

  const cacheKey = text.trim().toLowerCase().replace(/\s+/g, ' ');
  const cached = moderationCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const apiKey = getGeminiApiKey();
  if (!aiBudgetController.canCall(apiKey, 'user')) {
    return { allowed: true };
  }

  const ai = getGeminiClient(apiKey);
  if (!ai) return { allowed: true };

  aiBudgetController.consume();

  try {
    const interaction = await ai.interactions.create({
      model: getGeminiModel(),
      input: `Evaluate this cricket fan chat message for toxicity, harassment, hate speech, threats, profanity, or severe abuse.\nMessage: """${text}"""`,
      system_instruction:
        'You are a strict sports chat moderator. Allow enthusiastic banter and team cheering. Reject hate speech, harassment, slurs, profanity, threats, doxxing, or personal attacks.',
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            allowed: { type: 'boolean' },
            reason: { type: 'string' },
          },
          required: ['allowed', 'reason'],
        },
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) return { allowed: true };
    const parsed = JSON.parse(raw) as { allowed?: unknown; reason?: unknown };
    const result: ModerationResult =
      parsed.allowed === false
        ? {
            allowed: false,
            reason:
              typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
                ? parsed.reason.trim().slice(0, 180)
                : 'Message rejected by moderation policy.',
          }
        : { allowed: true };

    moderationCache.set(cacheKey, result);
    return result;
  } catch (err) {
    aiBudgetController.recordError(apiKey, err);
    return { allowed: true };
  }
}

export interface GroundedMatchFacts {
  matchId: string;
  seriesName: string;
  venue: string;
  teams: { teamA: string; teamB: string };
  status: string;
  cycleNumber: number;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  score: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: string;
  target: number | null;
  requiredRunRate: string | null;
  firstInnings: {
    runs: number | null;
    wickets: number | null;
    overs: string | null;
  };
  striker: { name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: string } | null;
  nonStriker: { name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: string } | null;
  currentBowler: { name: string; overs: string; runs: number; wickets: number; economy: string } | null;
  topBatter: { name: string; runs: number; balls: number; strikeRate: string } | null;
  topBowler: { name: string; wickets: number; runs: number; overs: string; economy: string } | null;
  boundaries: { fours: number; sixes: number };
  extras: { total: number; wides: number; noBalls: number; legByes: number };
  battingCard: Array<{ name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: string; isOut: boolean; dismissalText: string | null }>;
  bowlingCard: Array<{ name: string; overs: string; runs: number; wickets: number; economy: string; wides: number; noBalls: number }>;
  overByOver: Array<{ over: number; runs: number; wickets: number; legalBalls: number }>;
  recentBalls: Array<{ seq: number; displayOver: string; batter: string; bowler: string; chip: string; runsTotal: number; commentary: string }>;
  knownPlayerNames: string[];
  leaderboardTop: Array<{ name: string; points: number; predictions: number }>;
}

const UNSUPPORTED_TOPIC_PATTERN =
  /\b(weather|stock|crypto|bitcoin|election|president|recipe|movie|code|python|javascript|world cup 1983|ipl 2011|virat|dhoni|rohit|bumrah|kohli|sachin|messi|ronaldo|lebron)\b/i;

export function buildDeterministicGroundedAnswer(
  question: string,
  facts: GroundedMatchFacts,
): { answer: string; refused: boolean } {
  const q = question.toLowerCase();

  const matchingPlayers = facts.knownPlayerNames.filter((name) => {
    const lower = name.toLowerCase();
    const first = lower.split(' ')[0] ?? '';
    return q.includes(lower) || (first.length >= 4 && new RegExp(`\\b${first}\\b`, 'i').test(q));
  });

  if (UNSUPPORTED_TOPIC_PATTERN.test(q) && matchingPlayers.length === 0) {
    return {
      answer:
        'I can only answer questions using stored data from this live Krikbuzz match. I do not have external or unrelated records for that question.',
      refused: true,
    };
  }

  const parts: string[] = [];

  // Score / status / target
  const asksScore = /\b(score|status|total|current score|how many runs|target|chase)\b/.test(q);
  const asksRunRate = /\b(run rate|rpo|rrr|required rate)\b/.test(q);
  if (asksScore) {
    const chase =
      facts.target !== null
        ? ` Target is ${facts.target}${facts.requiredRunRate ? ` (RRR ${facts.requiredRunRate})` : ''}.`
        : '';
    parts.push(
      `${facts.battingTeam} are ${facts.score} in ${facts.overs} overs (RR ${facts.runRate}) in innings ${facts.currentInnings}.${chase}`,
    );
  } else if (asksRunRate) {
    const rrr = facts.requiredRunRate ? ` Required run rate is ${facts.requiredRunRate}.` : '';
    parts.push(
      `Current run rate is ${facts.runRate} (${facts.runs} runs in ${facts.overs} overs).${rrr}`,
    );
  }

  // Top batter
  if (
    /\b(top|best|leading|highest).*(bat|scor|run)\b/.test(q) ||
    /\b(top batter|leading scorer|most runs|highest score)\b/.test(q)
  ) {
    if (facts.topBatter) {
      parts.push(
        `Top batter: ${facts.topBatter.name} with ${facts.topBatter.runs} off ${facts.topBatter.balls} balls (SR ${facts.topBatter.strikeRate}).`,
      );
    } else {
      parts.push('No batter has recorded runs in the current innings yet.');
    }
  }

  // Top bowler / wickets
  if (
    /\b(top|best|leading|most).*(bowl|wicket)\b/.test(q) ||
    /\b(leading wicket|best bowler|top bowler|most wickets)\b/.test(q)
  ) {
    if (facts.topBowler) {
      parts.push(
        `Top bowler: ${facts.topBowler.name} with ${facts.topBowler.wickets}/${facts.topBowler.runs} in ${facts.topBowler.overs} overs (econ ${facts.topBowler.economy}).`,
      );
    } else {
      parts.push('No bowling figures have been recorded in the current innings yet.');
    }
  }

  // Current crease / active bowler
  if (/\b(crease|batting now|striker|non.?striker|currently batting|who is batting)\b/.test(q)) {
    const crease: string[] = [];
    if (facts.striker) {
      crease.push(`${facts.striker.name}* ${facts.striker.runs} (${facts.striker.balls})`);
    }
    if (facts.nonStriker) {
      crease.push(`${facts.nonStriker.name} ${facts.nonStriker.runs} (${facts.nonStriker.balls})`);
    }
    if (crease.length > 0) {
      parts.push(`At the crease: ${crease.join(' and ')}.`);
    }
  }

  if (/\b(who is bowling|current bowler|bowling now)\b/.test(q) && facts.currentBowler) {
    parts.push(
      `Current bowler: ${facts.currentBowler.name} (${facts.currentBowler.wickets}/${facts.currentBowler.runs} in ${facts.currentBowler.overs} ov, econ ${facts.currentBowler.economy}).`,
    );
  }

  // Boundaries
  if (/\b(boundar|four|fours|six|sixes)\b/.test(q)) {
    parts.push(
      `Boundaries: ${facts.boundaries.fours} fours and ${facts.boundaries.sixes} sixes in innings ${facts.currentInnings}.`,
    );
  }

  // Extras
  if (/\b(extra|extras|wide|wides|no.?ball|bye|leg bye)\b/.test(q)) {
    parts.push(
      `Extras: ${facts.extras.total} (wides ${facts.extras.wides}, no-balls ${facts.extras.noBalls}, leg byes ${facts.extras.legByes}).`,
    );
  }

  // Specific over lookup or highest over
  const overMatch = /\bover\s+(\d{1,2})\b/.exec(q);
  if (overMatch) {
    const overNum = Number.parseInt(overMatch[1]!, 10);
    const overRow = facts.overByOver.find((o) => o.over === overNum);
    if (overRow) {
      parts.push(
        `Over ${overNum}: ${overRow.runs} run${overRow.runs === 1 ? '' : 's'} and ${overRow.wickets} wicket${overRow.wickets === 1 ? '' : 's'} (${overRow.legalBalls} legal balls).`,
      );
    } else {
      parts.push(`Over ${overNum} has not been recorded in the current innings yet.`);
    }
  } else if (/\b(highest|biggest|best)\s+over\b/.test(q) && facts.overByOver.length > 0) {
    const bestOver = [...facts.overByOver].sort((a, b) => b.runs - a.runs)[0]!;
    parts.push(
      `Highest-scoring over: Over ${bestOver.over} produced ${bestOver.runs} runs (${bestOver.wickets} wicket${bestOver.wickets === 1 ? '' : 's'}).`,
    );
  }

  // Recent delivery
  if (/\b(last ball|last delivery|recent|previous ball)\b/.test(q) && facts.recentBalls.length > 0) {
    const latest = facts.recentBalls[0]!;
    parts.push(
      `Latest delivery (${latest.displayOver}): ${latest.bowler} to ${latest.batter} — ${latest.chip}. ${latest.commentary}`,
    );
  }

  // Leaderboard
  if (/\b(leaderboard|points|rank|standings)\b/.test(q)) {
    if (facts.leaderboardTop.length === 0) {
      parts.push('No scored prediction leaderboard entries exist for this match yet.');
    } else {
      const leader = facts.leaderboardTop[0]!;
      parts.push(
        `Leaderboard leader: ${leader.name} with ${leader.points} points across ${leader.predictions} scored predictions.`,
      );
    }
  }

  // Named player stats
  for (const playerName of matchingPlayers.slice(0, 2)) {
    const lower = playerName.toLowerCase();
    const bat = facts.battingCard.find((p) => p.name.toLowerCase() === lower);
    const bowl = facts.bowlingCard.find((p) => p.name.toLowerCase() === lower);
    if (bat) {
      parts.push(
        `${bat.name} batting: ${bat.runs} (${bat.balls}), ${bat.fours} fours, ${bat.sixes} sixes (SR ${bat.strikeRate})${bat.isOut ? `, ${bat.dismissalText ?? 'out'}` : ', not out'}.`,
      );
    }
    if (bowl) {
      parts.push(
        `${bowl.name} bowling: ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs (econ ${bowl.economy}).`,
      );
    }
  }

  if (parts.length > 0) {
    return {
      answer: parts.join(' '),
      refused: false,
    };
  }

  return {
    answer: `Current stored state: ${facts.battingTeam} ${facts.score} in ${facts.overs} overs (RR ${facts.runRate}). Ask about score, run rate, top batter, top bowler, batters at the crease, boundaries, extras, a specific over, recent balls, or a player in this match.`,
    refused: false,
  };
}

export function isAnswerStatisticallyGrounded(answer: string, facts: GroundedMatchFacts): boolean {
  // 1. If score pattern "runs/wickets" (e.g. 240/6) appears, it must match verified match scores or bowler figures
  const scoreMatches = Array.from(answer.matchAll(/\b(\d{1,3})\/(\d{1,2})\b/g));
  for (const m of scoreMatches) {
    const runs = Number.parseInt(m[1]!, 10);
    const wickets = Number.parseInt(m[2]!, 10);
    const matchesCurrent = runs === facts.runs && wickets === facts.wickets;
    const matchesFirstInnings =
      facts.firstInnings.runs !== null &&
      facts.firstInnings.wickets !== null &&
      runs === facts.firstInnings.runs &&
      wickets === facts.firstInnings.wickets;
    const matchesBowlerFigures = facts.bowlingCard.some(
      (b) => b.wickets === runs && b.runs === wickets,
    );
    if (!matchesCurrent && !matchesFirstInnings && !matchesBowlerFigures) {
      return false;
    }
  }

  // 2. If a known player is mentioned with a run total, verify against the factual scorecard
  for (const batter of facts.battingCard) {
    const lastName = batter.name.split(' ').slice(-1)[0] ?? batter.name;
    if (lastName.length >= 3) {
      const playerPattern = new RegExp(
        `\\b${lastName}\\b.*?\\b(?:scored|made|hit|has|on)?\\s*(\\d{1,3})\\s*(?:runs|off|balls|\\()`,
        'i',
      );
      const match = playerPattern.exec(answer);
      if (match) {
        const claimedRuns = Number.parseInt(match[1]!, 10);
        if (claimedRuns !== batter.runs && claimedRuns !== batter.balls) {
          return false;
        }
      }
    }
  }

  return true;
}

export async function answerMatchQuestion(
  question: string,
  facts: GroundedMatchFacts,
): Promise<{ answer: string; refused: boolean }> {
  const qLower = question.toLowerCase();
  const mentionsKnown = facts.knownPlayerNames.some((n) => qLower.includes(n.toLowerCase()));
  if (UNSUPPORTED_TOPIC_PATTERN.test(qLower) && !mentionsKnown) {
    return {
      answer:
        'I can only answer questions using stored data from this Krikbuzz match. That question asks about information outside the match database.',
      refused: true,
    };
  }

  const cacheKey = `${facts.matchId}:${facts.cycleNumber}:${facts.currentInnings}:${facts.score}:${facts.overs}:${qLower.trim().replace(/\s+/g, ' ')}`;
  const cached = askCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const apiKey = getGeminiApiKey();
  if (!aiBudgetController.canCall(apiKey, 'user')) {
    return buildDeterministicGroundedAnswer(question, facts);
  }

  const ai = getGeminiClient(apiKey);
  if (!ai) {
    return buildDeterministicGroundedAnswer(question, facts);
  }

  aiBudgetController.consume();

  try {
    const interaction = await ai.interactions.create({
      model: getGeminiModel(),
      input: [
        'Use ONLY the verified JSON match facts below to answer the user question.',
        'If the question asks about anything NOT present in the JSON (other matches, real-world players not listed, predictions of the future, weather, trivia, personal advice, etc.), set refused=true and explain clearly that you only answer from stored match data.',
        'NEVER invent player names, venues, or numbers. Copy every statistic verbatim from the JSON.',
        '',
        `MATCH_FACTS_JSON:\n${JSON.stringify(facts)}`,
        '',
        `USER_QUESTION: ${question}`,
      ].join('\n'),
      system_instruction:
        'You are "Ask the Match", a strictly grounded cricket statistics assistant. Reply in 1-3 crisp sentences using only the provided JSON statistics. Return structured JSON with keys answer (string) and refused (boolean).',
      generation_config: { thinking_level: 'low' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            answer: { type: 'string' },
            refused: { type: 'boolean' },
          },
          required: ['answer', 'refused'],
        },
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) return buildDeterministicGroundedAnswer(question, facts);
    const parsed = JSON.parse(raw) as { answer?: unknown; refused?: unknown };
    if (typeof parsed.answer === 'string' && parsed.answer.trim().length > 0) {
      const answerText = parsed.answer.trim().slice(0, 700);
      const isRefused = Boolean(parsed.refused);

      // Verify that the answer does not contain hallucinated scores or statistics
      if (!isRefused && !isAnswerStatisticallyGrounded(answerText, facts)) {
        console.warn(
          '[ai] AI answer contained ungrounded or fabricated statistics; replacing with verified factual response.',
        );
        return buildDeterministicGroundedAnswer(question, facts);
      }

      const result = {
        answer: answerText,
        refused: isRefused,
      };
      askCache.set(cacheKey, result);
      return result;
    }
    return buildDeterministicGroundedAnswer(question, facts);
  } catch (err) {
    aiBudgetController.recordError(apiKey, err);
    return buildDeterministicGroundedAnswer(question, facts);
  }
}

export interface InningsSummaryInput {
  battingTeam: string;
  bowlingTeam: string;
  innings: number;
  runs: number;
  wickets: number;
  overs: string;
  runRate: string;
  topBatter: { name: string; runs: number; balls: number } | null;
  topBowler: { name: string; wickets: number; runs: number; overs: string } | null;
  fours: number;
  sixes: number;
  extras: number;
}

export function isInningsSummaryStatisticallyGrounded(
  summaryText: string,
  highlights: string[],
  input: InningsSummaryInput,
): boolean {
  if (!summaryText || !Array.isArray(highlights) || highlights.length !== 3) {
    return false;
  }

  const combined = `${summaryText} ${highlights.join(' ')}`;

  // 1. Team relevance check: must reference batting team or bowling team
  const batTeamNorm = input.battingTeam.toLowerCase();
  const bowlTeamNorm = input.bowlingTeam.toLowerCase();
  const combinedNorm = combined.toLowerCase();
  const mentionsTeam =
    combinedNorm.includes(batTeamNorm) ||
    combinedNorm.includes(bowlTeamNorm) ||
    batTeamNorm.split(' ').some((word) => word.length >= 4 && combinedNorm.includes(word));
  if (!mentionsTeam) {
    return false;
  }

  // 2. Score format check (e.g. 154/6 or 3/24)
  const scoreSlashRegex = /\b(\d{1,3})\/(\d{1,2})\b/g;
  let slashMatch: RegExpExecArray | null;
  while ((slashMatch = scoreSlashRegex.exec(combined)) !== null) {
    const num1 = Number.parseInt(slashMatch[1]!, 10);
    const num2 = Number.parseInt(slashMatch[2]!, 10);
    const isTeamScore =
      (num1 === input.runs && num2 === input.wickets) ||
      (num2 === input.runs && num1 === input.wickets);
    const isBowlerFigures =
      input.topBowler &&
      ((num1 === input.topBowler.wickets && num2 === input.topBowler.runs) ||
        (num2 === input.topBowler.wickets && num1 === input.topBowler.runs));
    if (!isTeamScore && !isBowlerFigures) {
      return false; // Fabricated team score or bowler figure
    }
  }

  // 3. Known valid integer numbers in input facts
  const validNumbers = new Set<number>([
    input.runs,
    input.wickets,
    input.innings,
    input.fours,
    input.sixes,
    input.extras,
    Math.floor(Number.parseFloat(input.overs) || 0),
    Math.round(Number.parseFloat(input.runRate) || 0),
    1, 2, 3, 4, 5, 6, // common ball/over/boundary indices
  ]);

  if (input.topBatter) {
    validNumbers.add(input.topBatter.runs);
    validNumbers.add(input.topBatter.balls);
    const sr = Math.round((input.topBatter.runs / Math.max(1, input.topBatter.balls)) * 100);
    validNumbers.add(sr);
  }
  if (input.topBowler) {
    validNumbers.add(input.topBowler.wickets);
    validNumbers.add(input.topBowler.runs);
    validNumbers.add(Math.floor(Number.parseFloat(input.topBowler.overs) || 0));
  }

  // 4. Number extraction: match whole numbers and decimals without splitting decimals like 8.70 into 8 and 70
  const validDecimals = new Set<number>([
    Number.parseFloat(input.overs) || 0,
    Number.parseFloat(input.runRate) || 0,
  ]);
  if (input.topBowler) {
    validDecimals.add(Number.parseFloat(input.topBowler.overs) || 0);
  }
  if (input.topBatter) {
    validDecimals.add(
      Math.round((input.topBatter.runs / Math.max(1, input.topBatter.balls)) * 10000) / 100,
    );
  }

  const numberTokens = combined.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const token of numberTokens) {
    const val = Number.parseFloat(token);
    if (!Number.isFinite(val)) continue;
    if (token.includes('.')) {
      const matchesDecimal = Array.from(validDecimals).some((d) => Math.abs(d - val) <= 0.2);
      if (!matchesDecimal && val >= 15) {
        return false;
      }
      continue;
    }
    const intVal = Number.parseInt(token, 10);
    if (intVal >= 15 && !validNumbers.has(intVal)) {
      if (intVal >= 2020 && intVal <= 2030) continue;
      let matchedNear = false;
      for (const valid of validNumbers) {
        if (Math.abs(valid - intVal) <= 1) {
          matchedNear = true;
          break;
        }
      }
      if (!matchedNear) {
        return false; // Ungrounded statistic detected
      }
    }
  }

  return true;
}

export async function generateInningsSummary(input: InningsSummaryInput): Promise<{
  summaryText: string;
  highlights: string[];
  source: 'gemini' | 'stats';
}> {
  const fallbackHighlights = [
    `${input.battingTeam} posted ${input.runs}/${input.wickets} in ${input.overs} overs at ${input.runRate} RPO.`,
    input.topBatter
      ? `Top batter: ${input.topBatter.name} scored ${input.topBatter.runs} off ${input.topBatter.balls} balls.`
      : `Boundary count reached ${input.fours} fours and ${input.sixes} sixes.`,
    input.topBowler
      ? `Top bowler: ${input.topBowler.name} finished with ${input.topBowler.wickets}/${input.topBowler.runs} in ${input.topBowler.overs} overs.`
      : `Extras contributed ${input.extras} runs during the innings.`,
  ];
  const fallbackSummary = `${input.battingTeam} finished innings ${input.innings} on ${input.runs}/${input.wickets} (${input.overs} ov, RR ${input.runRate}) with ${input.fours} fours and ${input.sixes} sixes.`;

  const cacheKey = `${input.battingTeam}:${input.innings}:${input.runs}/${input.wickets}:${input.overs}:${input.topBatter?.name ?? 'none'}:${input.topBowler?.name ?? 'none'}`;
  const cached = summaryCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const apiKey = getGeminiApiKey();
  if (!aiBudgetController.canCall(apiKey, 'event')) {
    return {
      summaryText: fallbackSummary,
      highlights: fallbackHighlights,
      source: 'stats',
    };
  }

  const ai = getGeminiClient(apiKey);
  if (!ai) {
    return {
      summaryText: fallbackSummary,
      highlights: fallbackHighlights,
      source: 'stats',
    };
  }

  aiBudgetController.consume();

  try {
    const interaction = await ai.interactions.create({
      model: getGeminiModel(),
      input: [
        'Write a brief innings summary (1 sentence) and EXACTLY 3 concise factual highlights from the data below.',
        'Do not invent any player names or numbers.',
        JSON.stringify(input),
      ].join('\n'),
      system_instruction:
        'You are a cricket analyst summarizing a completed innings strictly from verified backend statistics. Always return exactly 3 highlights.',
      generation_config: { thinking_level: 'minimal' },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summaryText: { type: 'string' },
            highlights: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['summaryText', 'highlights'],
        },
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      return { summaryText: fallbackSummary, highlights: fallbackHighlights, source: 'stats' };
    }
    const parsed = JSON.parse(raw) as { summaryText?: unknown; highlights?: unknown };
    const highlights = Array.isArray(parsed.highlights)
      ? parsed.highlights.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).slice(0, 3)
      : [];
    while (highlights.length < 3) {
      highlights.push(fallbackHighlights[highlights.length] ?? fallbackSummary);
    }
    const summaryCandidate =
      typeof parsed.summaryText === 'string' && parsed.summaryText.trim().length > 0
        ? parsed.summaryText.trim().slice(0, 300)
        : fallbackSummary;

    // Verify statistical grounding: reject any hallucinated scores or numbers
    if (!isInningsSummaryStatisticallyGrounded(summaryCandidate, highlights, input)) {
      console.warn(
        '[ai] AI innings summary contained ungrounded or fabricated statistics; using verified deterministic fallback.',
      );
      return { summaryText: fallbackSummary, highlights: fallbackHighlights, source: 'stats' };
    }

    const result = {
      summaryText: summaryCandidate,
      highlights,
      source: 'gemini' as const,
    };
    summaryCache.set(cacheKey, result);
    return result;
  } catch (err) {
    aiBudgetController.recordError(apiKey, err);
    return {
      summaryText: fallbackSummary,
      highlights: fallbackHighlights,
      source: 'stats',
    };
  }
}
