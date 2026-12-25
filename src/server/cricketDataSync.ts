import { and, asc, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/index.ts';
import {
  cricketApiQuota,
  inningsSummaries,
  matches,
  matchPlayerStats,
  players,
} from '../db/schema.ts';
import type { CricketSyncStatusDTO, MatchStatus } from '../shared/types.ts';
import { calculateRunRate, formatOvers } from './cricketUtils.ts';

export const CRICAPI_PROVIDER = 'cricapi';
const DEFAULT_BASE_URL = 'https://api.cricapi.com/v1';

// Conservative TTLs tuned for CricketData free tier (100 weighted hits/day)
const CURRENT_MATCHES_TTL_MS = 2 * 60_000; // 2 minutes
const SCHEDULE_MATCHES_TTL_MS = 30 * 60_000; // 30 minutes
const SCORECARD_LIVE_TTL_MS = 2 * 60_000; // 2 minutes for active live matches
const SQUAD_TTL_MS = 24 * 60 * 60_000; // 24 hours (cached in DB)

// CricAPI weighted hit accounting:
// List endpoints consume 1 hit; detail endpoints (scorecard/squad) carry ~10+ weighted hits.
export const CRICAPI_ENDPOINT_COSTS = {
  currentMatches: 1,
  matches: 1,
  match_scorecard: 10,
  match_squad: 10,
} as const;

export type CricApiEndpoint = keyof typeof CRICAPI_ENDPOINT_COSTS | string;

export function getEndpointHitCost(endpoint: string): number {
  const clean = endpoint.replace(/^\/+/, '');
  if (clean in CRICAPI_ENDPOINT_COSTS) {
    return CRICAPI_ENDPOINT_COSTS[clean as keyof typeof CRICAPI_ENDPOINT_COSTS];
  }
  return 1;
}

export interface CricApiTeamInfo {
  name?: string;
  shortname?: string;
  img?: string;
}

export interface CricApiScoreEntry {
  r?: number;
  w?: number;
  o?: number;
  inning?: string;
}

export interface CricApiMatchRaw {
  id: string;
  name?: string;
  matchType?: string;
  status?: string;
  venue?: string;
  date?: string;
  dateTimeGMT?: string;
  teams?: string[];
  teamInfo?: CricApiTeamInfo[];
  score?: CricApiScoreEntry[];
  series?: string;
  series_id?: string;
  matchStarted?: boolean;
  matchEnded?: boolean;
  hasSquad?: boolean;
}

export interface CricApiScorecardInningRaw {
  inning?: string;
  batting?: Array<{
    batsman?: { id?: string; name?: string };
    dismissal?: string;
    'dismissal-text'?: string;
    r?: number;
    b?: number;
    '4s'?: number;
    '6s'?: number;
  }>;
  bowling?: Array<{
    bowler?: { id?: string; name?: string };
    o?: number;
    m?: number;
    r?: number;
    w?: number;
    wd?: number;
    nb?: number;
  }>;
}

export interface CricApiSquadTeamRaw {
  teamName?: string;
  shortname?: string;
  img?: string;
  players?: Array<{
    id?: string;
    name?: string;
    role?: string;
    battingStyle?: string;
    bowlingStyle?: string;
    country?: string;
    playerImg?: string;
  }>;
}

interface CricApiEnvelope<T> {
  status?: string;
  reason?: string;
  data?: T;
  info?: {
    hitsToday?: number;
    hitsLimit?: number;
    hitsUsed?: number;
  };
}

export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

let customFetchForTests: FetchLike | null = null;

export function setCricketFetchForTests(fn: FetchLike | null): void {
  customFetchForTests = fn;
}

export interface CricketSyncCallbacks {
  onMatchUpdated?: (matchId: string) => void;
}

let syncCallbacks: CricketSyncCallbacks = {};

export function setCricketSyncCallbacks(next: CricketSyncCallbacks): void {
  syncCallbacks = next;
}

interface SyncState {
  dayKey: string;
  callsToday: number;
  lastSyncedAt: number;
  lastScheduleSyncedAt: number;
  lastSuccessAt: number;
  lastError: string | null;
  cooldownUntil: number;
  inFlightSync: Promise<SyncRunResult> | null;
  inFlightMatchSync: Map<string, Promise<void>>;
  scorecardFetchedAt: Map<string, number>;
  squadFetchedAt: Map<string, number>;
  pendingTestQuotaReset: boolean;
}

function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function nextUtcMidnightMs(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 1, 0, 0);
}

const syncState: SyncState = {
  dayKey: utcDayKey(),
  callsToday: 0,
  lastSyncedAt: 0,
  lastScheduleSyncedAt: 0,
  lastSuccessAt: 0,
  lastError: null,
  cooldownUntil: 0,
  inFlightSync: null,
  inFlightMatchSync: new Map(),
  scorecardFetchedAt: new Map(),
  squadFetchedAt: new Map(),
  pendingTestQuotaReset: false,
};

let quotaMutex: Promise<unknown> = Promise.resolve();

function runQuotaSerialized<T>(task: () => Promise<T>): Promise<T> {
  const next = quotaMutex.then(task, task);
  quotaMutex = next.catch(() => {});
  return next;
}

export function resetCricketSyncStateForTests(): void {
  syncState.dayKey = utcDayKey();
  syncState.callsToday = 0;
  syncState.lastSyncedAt = 0;
  syncState.lastScheduleSyncedAt = 0;
  syncState.lastSuccessAt = 0;
  syncState.lastError = null;
  syncState.cooldownUntil = 0;
  syncState.inFlightSync = null;
  syncState.inFlightMatchSync.clear();
  syncState.scorecardFetchedAt.clear();
  syncState.squadFetchedAt.clear();
  syncState.pendingTestQuotaReset = true;
  syncCallbacks = {};
}

async function flushPendingTestQuotaReset(): Promise<void> {
  if (!syncState.pendingTestQuotaReset) return;
  syncState.pendingTestQuotaReset = false;
  try {
    const db = getDb();
    await db.delete(cricketApiQuota).where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER));
  } catch {
    // Database may not be initialized yet during unit test setup
  }
}

export function getDailyLimit(): number {
  const raw = Number.parseInt(process.env.CRICAPI_DAILY_LIMIT ?? '100', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 100;
}

function getSafetyCap(dailyLimit: number): number {
  // Keep a small 2-hit safety margin on 100-hit free tier accounts so slight provider rounding never overflows
  return dailyLimit >= 50 ? Math.max(1, dailyLimit - 2) : dailyLimit;
}

function getPriorityReserve(endpoint: string, matchEnded: boolean, dailyLimit: number): number {
  if (dailyLimit < 50) return 0;
  const clean = endpoint.replace(/^\/+/, '');
  if (clean === 'currentMatches') return 0; // Top priority: live score updates
  if (clean === 'matches') return 15; // Reserve final 15 hits for live matches
  if (clean === 'match_scorecard') {
    return matchEnded ? 25 : 15; // Completed scorecard requires higher remaining headroom
  }
  if (clean === 'match_squad') return 30; // Squad requests yield to live matches & scorecards
  return 10;
}

async function ensureQuotaRow(now = Date.now()): Promise<typeof cricketApiQuota.$inferSelect> {
  await flushPendingTestQuotaReset();
  const db = getDb();
  const today = utcDayKey(now);
  const dailyLimit = getDailyLimit();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(cricketApiQuota)
      .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
      .for('update')
      .limit(1);

    if (!existing) {
      const [inserted] = await tx
        .insert(cricketApiQuota)
        .values({
          provider: CRICAPI_PROVIDER,
          dayKey: today,
          hitsUsed: syncState.callsToday,
          dailyLimit,
          cooldownUntil: syncState.cooldownUntil > now ? new Date(syncState.cooldownUntil) : null,
          lastSyncedAt: syncState.lastSyncedAt > 0 ? new Date(syncState.lastSyncedAt) : null,
          lastScheduleSyncedAt:
            syncState.lastScheduleSyncedAt > 0 ? new Date(syncState.lastScheduleSyncedAt) : null,
          lastSuccessAt: syncState.lastSuccessAt > 0 ? new Date(syncState.lastSuccessAt) : null,
          lastError: syncState.lastError,
          updatedAt: new Date(now),
        })
        .onConflictDoNothing({ target: cricketApiQuota.provider })
        .returning();

      if (inserted) {
        return inserted;
      }

      const [raced] = await tx
        .select()
        .from(cricketApiQuota)
        .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
        .for('update')
        .limit(1);
      return raced!;
    }

    if (existing.dayKey !== today || existing.dailyLimit !== dailyLimit) {
      const rolledDay = existing.dayKey !== today;
      const [updated] = await tx
        .update(cricketApiQuota)
        .set({
          dayKey: today,
          hitsUsed: rolledDay ? 0 : existing.hitsUsed,
          dailyLimit,
          cooldownUntil: rolledDay ? null : existing.cooldownUntil,
          lastError: rolledDay ? null : existing.lastError,
          updatedAt: new Date(now),
        })
        .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
        .returning();

      if (rolledDay) {
        syncState.dayKey = today;
        syncState.callsToday = 0;
        syncState.cooldownUntil = 0;
        syncState.lastError = null;
      }
      return updated!;
    }

    return existing;
  });
}

function mirrorQuotaRowToMemory(row: typeof cricketApiQuota.$inferSelect): void {
  syncState.dayKey = row.dayKey;
  syncState.callsToday = row.hitsUsed;
  syncState.cooldownUntil = row.cooldownUntil ? row.cooldownUntil.getTime() : 0;
  if (row.lastSyncedAt) syncState.lastSyncedAt = Math.max(syncState.lastSyncedAt, row.lastSyncedAt.getTime());
  if (row.lastScheduleSyncedAt) {
    syncState.lastScheduleSyncedAt = Math.max(
      syncState.lastScheduleSyncedAt,
      row.lastScheduleSyncedAt.getTime(),
    );
  }
  if (row.lastSuccessAt) syncState.lastSuccessAt = Math.max(syncState.lastSuccessAt, row.lastSuccessAt.getTime());
  syncState.lastError = row.lastError ?? null;
}

async function reserveQuota(
  endpoint: string,
  options?: { matchEnded?: boolean; now?: number },
): Promise<{ ok: true; cost: number; hitsUsed: number; dailyLimit: number } | { ok: false; reason: string }> {
  const now = options?.now ?? Date.now();
  const cost = getEndpointHitCost(endpoint);
  const dailyLimit = getDailyLimit();
  const safetyCap = getSafetyCap(dailyLimit);
  const reserveFloor = getPriorityReserve(endpoint, Boolean(options?.matchEnded), dailyLimit);

  return runQuotaSerialized(async () => {
    await ensureQuotaRow(now);
    const db = getDb();

    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(cricketApiQuota)
        .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
        .for('update')
        .limit(1);

      if (!row) {
        return { ok: false as const, reason: 'CricketData quota store unavailable.' };
      }

      const cooldownMs = row.cooldownUntil ? row.cooldownUntil.getTime() : 0;
      if (cooldownMs > now) {
        mirrorQuotaRowToMemory(row);
        return {
          ok: false as const,
          reason: row.lastError || 'CricketData sync is cooling down after a provider rate limit.',
        };
      }

      const effectiveUsed = Math.max(row.hitsUsed, syncState.callsToday);
      if (effectiveUsed >= dailyLimit || effectiveUsed + cost > safetyCap) {
        const msg = `Daily CricketData limit reached (${effectiveUsed}/${dailyLimit}).`;
        syncState.callsToday = effectiveUsed;
        syncState.lastError = msg;
        await tx
          .update(cricketApiQuota)
          .set({ lastError: msg, updatedAt: new Date(now) })
          .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER));
        return { ok: false as const, reason: msg };
      }

      if (dailyLimit - (effectiveUsed + cost) < reserveFloor) {
        const msg = `Preserving remaining CricketData quota (${dailyLimit - effectiveUsed}/${dailyLimit} left) for live score updates.`;
        return { ok: false as const, reason: msg };
      }

      const nextHits = effectiveUsed + cost;
      const [updated] = await tx
        .update(cricketApiQuota)
        .set({
          hitsUsed: nextHits,
          updatedAt: new Date(now),
        })
        .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
        .returning();

      if (updated) mirrorQuotaRowToMemory(updated);
      return { ok: true as const, cost, hitsUsed: nextHits, dailyLimit };
    });
  });
}

async function updateQuotaAfterProviderResponse(patch: {
  hitsToday?: number;
  cooldownUntilMs?: number;
  lastError?: string | null;
  markSynced?: boolean;
  markScheduleSynced?: boolean;
  markSuccess?: boolean;
}): Promise<void> {
  const now = Date.now();
  await runQuotaSerialized(async () => {
    const existing = await ensureQuotaRow(now);
    const db = getDb();

    const nextHits =
      typeof patch.hitsToday === 'number' && Number.isFinite(patch.hitsToday)
        ? Math.max(existing.hitsUsed, Math.trunc(patch.hitsToday))
        : existing.hitsUsed;

    const existingCooldown = existing.cooldownUntil ? existing.cooldownUntil.getTime() : 0;
    const nextCooldown =
      typeof patch.cooldownUntilMs === 'number'
        ? Math.max(existingCooldown, patch.cooldownUntilMs)
        : existingCooldown;

    const [updated] = await db
      .update(cricketApiQuota)
      .set({
        hitsUsed: nextHits,
        cooldownUntil: nextCooldown > 0 ? new Date(nextCooldown) : null,
        lastError: patch.lastError === undefined ? existing.lastError : patch.lastError,
        lastSyncedAt: patch.markSynced ? new Date(now) : existing.lastSyncedAt,
        lastScheduleSyncedAt: patch.markScheduleSynced ? new Date(now) : existing.lastScheduleSyncedAt,
        lastSuccessAt: patch.markSuccess ? new Date(now) : existing.lastSuccessAt,
        updatedAt: new Date(now),
      })
      .where(eq(cricketApiQuota.provider, CRICAPI_PROVIDER))
      .returning();

    if (updated) mirrorQuotaRowToMemory(updated);
  });
}

export async function hydrateSyncStateFromDb(): Promise<number> {
  const db = getDb();
  const now = Date.now();

  try {
    const quotaRow = await ensureQuotaRow(now);
    mirrorQuotaRowToMemory(quotaRow);
  } catch (err) {
    console.warn('[cricket] Failed to hydrate quota state:', sanitizeErrorMessage(err));
  }

  const rows = await db
    .select()
    .from(matches)
    .where(and(eq(matches.provider, CRICAPI_PROVIDER), eq(matches.isArchived, false)));

  let latestTs = 0;

  for (const m of rows) {
    const syncTs = m.lastSyncedAt ? new Date(m.lastSyncedAt).getTime() : 0;
    if (Number.isFinite(syncTs) && syncTs > latestTs) {
      latestTs = syncTs;
    }
    if (m.scorecardSyncedAt) {
      syncState.scorecardFetchedAt.set(m.id, new Date(m.scorecardSyncedAt).getTime());
    }
    if (m.squadSyncedAt) {
      syncState.squadFetchedAt.set(m.id, new Date(m.squadSyncedAt).getTime());
    }

    const nextImgA = cleanTeamImageUrl(m.teamAImg);
    const nextImgB = cleanTeamImageUrl(m.teamBImg);
    const rederived = deriveMatchStatus(
      {
        id: m.providerMatchId ?? m.id,
        teams: [m.teamA, m.teamB],
        dateTimeGMT: m.scheduledAt ? m.scheduledAt.toISOString() : undefined,
        status: m.resultText ?? undefined,
        matchStarted: m.matchStarted,
        matchEnded: m.matchEnded,
        score:
          m.totalRuns > 0 || m.wickets > 0 || m.legalBalls > 0
            ? [{ r: m.totalRuns, w: m.wickets, o: Number(formatOvers(m.legalBalls)) }]
            : [],
      },
      now,
    );

    if (
      nextImgA !== m.teamAImg ||
      nextImgB !== m.teamBImg ||
      rederived.status !== m.status ||
      rederived.matchStarted !== m.matchStarted ||
      rederived.matchEnded !== m.matchEnded
    ) {
      await db
        .update(matches)
        .set({
          teamAImg: nextImgA,
          teamBImg: nextImgB,
          status: rederived.status,
          matchStarted: rederived.matchStarted,
          matchEnded: rederived.matchEnded,
        })
        .where(eq(matches.id, m.id));
    }
  }

  if (rows.length > 0 && latestTs > syncState.lastSyncedAt) {
    syncState.lastSyncedAt = latestTs;
    syncState.lastSuccessAt = Math.max(syncState.lastSuccessAt, latestTs);
  }
  return rows.length;
}

function getApiKey(): string {
  return process.env.CRICAPI_KEY?.trim() ?? '';
}

function getBaseUrl(): string {
  return (process.env.CRICAPI_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function rollDayIfNeeded(now = Date.now()): void {
  const today = utcDayKey(now);
  if (syncState.dayKey !== today) {
    syncState.dayKey = today;
    syncState.callsToday = 0;
    syncState.cooldownUntil = 0;
    syncState.lastError = null;
  }
}

function sanitizeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/apikey=[^&\s]+/gi, 'apikey=[REDACTED]').slice(0, 240);
}

export function sanitizeProviderId(rawId: string, prefix = 'cd_'): string {
  const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const maxBodyLen = Math.max(8, 60 - prefix.length);
  return `${prefix}${cleaned.slice(0, maxBodyLen)}`;
}

export function deriveShortCode(name: string): string {
  const known: Record<string, string> = {
    india: 'IND',
    'india women': 'IND-W',
    australia: 'AUS',
    'australia women': 'AUS-W',
    england: 'ENG',
    'england women': 'ENG-W',
    'south africa': 'SA',
    'south africa women': 'SA-W',
    'new zealand': 'NZ',
    'new zealand women': 'NZ-W',
    pakistan: 'PAK',
    'pakistan women': 'PAK-W',
    'sri lanka': 'SL',
    'sri lanka women': 'SL-W',
    bangladesh: 'BAN',
    'bangladesh women': 'BAN-W',
    afghanistan: 'AFG',
    'west indies': 'WI',
    'west indies women': 'WI-W',
    ireland: 'IRE',
    zimbabwe: 'ZIM',
    netherlands: 'NED',
    scotland: 'SCO',
    'united states': 'USA',
    usa: 'USA',
    nepal: 'NEP',
    oman: 'OMA',
    namibia: 'NAM',
    'united arab emirates': 'UAE',
    uae: 'UAE',
    'mumbai indians': 'MI',
    'royal challengers bengaluru': 'RCB',
    'royal challengers bangalore': 'RCB',
    'chennai super kings': 'CSK',
    'kolkata knight riders': 'KKR',
    'sunrisers hyderabad': 'SRH',
    'rajasthan royals': 'RR',
    'delhi capitals': 'DC',
    'punjab kings': 'PBKS',
    'gujarat titans': 'GT',
    'lucknow super giants': 'LSG',
    'sydney sixers': 'SIX',
    'sydney thunder': 'THU',
    'melbourne stars': 'STA',
    'melbourne renegades': 'REN',
    'perth scorchers': 'SCO',
    'brisbane heat': 'HEA',
    'adelaide strikers': 'STR',
    'hobart hurricanes': 'HUR',
  };
  const key = name.trim().toLowerCase();
  if (known[key]) return known[key]!;

  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['of', 'and', 'the'].includes(w.toLowerCase()));
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  }
  return name.trim().slice(0, 4).toUpperCase() || 'TBC';
}

const INTERNATIONAL_TEAMS = new Set([
  'india',
  'australia',
  'england',
  'south africa',
  'new zealand',
  'pakistan',
  'sri lanka',
  'bangladesh',
  'afghanistan',
  'west indies',
  'ireland',
  'zimbabwe',
  'netherlands',
  'scotland',
  'usa',
  'united states',
  'nepal',
  'uae',
  'united arab emirates',
  'namibia',
  'oman',
  'canada',
  'uganda',
  'papua new guinea',
  'hong kong',
]);

function stripWomenSuffix(teamName: string): string {
  return teamName
    .toLowerCase()
    .replace(/\b(women|w|a|xi)\b/g, '')
    .trim();
}

export function classifyMatchMetadata(raw: CricApiMatchRaw, teamA: string, teamB: string) {
  const series = raw.series?.trim() || extractSeriesFromName(raw.name || '');
  const haystack = `${series} ${raw.name ?? ''} ${teamA} ${teamB}`.toLowerCase();

  const isWomen =
    /\bwomen'?s?\b|\bwpl\b|\bwbbl\b|\b(ind|aus|eng|sa|nz|pak|sl|ban|wi)-w\b/i.test(haystack) ||
    /\bwomen\b/i.test(teamA) ||
    /\bwomen\b/i.test(teamB);

  let category = 'domestic';
  if (/\bipl\b|indian premier league|\bwpl\b|women's premier league/i.test(haystack)) {
    category = 'ipl';
  } else if (/\bbbl\b|big bash league|\bwbbl\b/i.test(haystack)) {
    category = 'bbl';
  } else if (
    /\bicc\b|world cup|champions trophy|asia cup|\bt20i\b|\bodi\b|\btest\b|ashes|tour of|tri-series/i.test(
      haystack,
    ) ||
    (INTERNATIONAL_TEAMS.has(stripWomenSuffix(teamA)) &&
      INTERNATIONAL_TEAMS.has(stripWomenSuffix(teamB)))
  ) {
    category = 'international';
  }

  return {
    seriesName: series || (raw.name ? raw.name : `${teamA} vs ${teamB}`),
    gender: isWomen ? 'women' : 'men',
    category,
    matchType: (raw.matchType ?? 't20').toLowerCase(),
  };
}

function extractSeriesFromName(matchName: string): string {
  const parts = matchName.split(',');
  if (parts.length >= 2) {
    return parts.slice(1).join(',').trim();
  }
  return '';
}

export function inferOversPerInnings(matchType?: string | null): number {
  const t = (matchType ?? '').toLowerCase();
  if (t.includes('odi')) return 50;
  if (t.includes('test') || t.includes('fc')) return 90;
  if (t.includes('t10')) return 10;
  if (t.includes('100')) return 17;
  return 20;
}

export function oversNumberToLegalBalls(oversVal?: number | null): number {
  if (typeof oversVal !== 'number' || !Number.isFinite(oversVal) || oversVal < 0) return 0;
  const completed = Math.floor(oversVal);
  const frac = Math.round((oversVal - completed) * 10);
  const ballsInOver = Math.max(0, Math.min(5, frac));
  return completed * 6 + ballsInOver;
}

export function parseScheduledTimestamp(raw: CricApiMatchRaw): Date | null {
  const gmt = raw.dateTimeGMT?.trim();
  if (gmt) {
    const iso = gmt.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(gmt) ? gmt : `${gmt}Z`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const dateOnly = raw.date?.trim();
  if (dateOnly) {
    const parsed = new Date(`${dateOnly}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

function cleanTeamImageUrl(url?: string | null): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  if (/\/icon512\.png$/i.test(trimmed)) return null;
  return trimmed;
}

export function deriveMatchStatus(
  raw: CricApiMatchRaw,
  now = Date.now(),
): { status: MatchStatus; matchStarted: boolean; matchEnded: boolean } {
  const statusText = (raw.status ?? '').toLowerCase();
  const hasEndedText =
    /\bwon by\b|\bmatch tied\b|\bno result\b|\babandoned\b|\bmatch drawn\b|\bmatch ended\b|\bbeat\b/.test(
      statusText,
    );

  if (raw.matchEnded === true || hasEndedText) {
    return { status: 'completed', matchStarted: true, matchEnded: true };
  }

  const scheduled = parseScheduledTimestamp(raw);
  const hasScores = Array.isArray(raw.score) && raw.score.length > 0;
  const teams = Array.isArray(raw.teams) ? raw.teams.filter(Boolean) : [];
  const bothTbc =
    teams.length >= 2 &&
    /^(tbc|tba)$/i.test(teams[0]!.trim()) &&
    /^(tbc|tba)$/i.test(teams[1]!.trim());

  if (!hasScores && /^match (starts at|not started|yet to start)/i.test(statusText)) {
    const isStalePlaceholder =
      bothTbc || (scheduled !== null && now - scheduled.getTime() > 12 * 60 * 60 * 1000);
    if (isStalePlaceholder) {
      return { status: 'completed', matchStarted: false, matchEnded: true };
    }
    return { status: 'upcoming', matchStarted: false, matchEnded: false };
  }

  const startedFlag = raw.matchStarted === true || hasScores;

  if (startedFlag && scheduled && now - scheduled.getTime() > 7 * 24 * 60 * 60 * 1000) {
    return { status: 'completed', matchStarted: true, matchEnded: true };
  }

  if (!startedFlag) {
    return { status: 'upcoming', matchStarted: false, matchEnded: false };
  }

  if (
    /\binnings break\b|\btea break\b|\blunch break\b|\bstumps\b|\brain delay\b|\brain stopped\b|\bplay suspended\b|\bwet outfield\b|\bdelayed due to rain\b/.test(
      statusText,
    )
  ) {
    return { status: 'innings_break', matchStarted: true, matchEnded: false };
  }

  return { status: 'live', matchStarted: true, matchEnded: false };
}

function normalizeTeamCompare(name: string): string {
  return name.toLowerCase().replace(/&/g, ' and ').replace(/\s+/g, ' ').trim();
}

export function matchInningOwner(inningLabel: string | undefined, teamA: string, teamB: string): string {
  const rawLabel = normalizeTeamCompare(inningLabel ?? '');
  if (!rawLabel) return teamA;
  const strippedInning = rawLabel.replace(/\s+inning.*$/i, '').trim();
  const focus = strippedInning.includes(',')
    ? strippedInning.split(',').pop()!.trim()
    : strippedInning;

  const aNorm = normalizeTeamCompare(teamA);
  const bNorm = normalizeTeamCompare(teamB);
  const aMatch = Boolean(aNorm && (focus === aNorm || focus.includes(aNorm)));
  const bMatch = Boolean(bNorm && (focus === bNorm || focus.includes(bNorm)));
  if (aMatch && !bMatch) return teamA;
  if (bMatch && !aMatch) return teamB;
  if (rawLabel.includes(bNorm) && !rawLabel.includes(aNorm)) return teamB;
  if (rawLabel.includes(aNorm) && !rawLabel.includes(bNorm)) return teamA;
  return teamA;
}

function parseScoresSnapshot(
  raw: CricApiMatchRaw,
  teamA: string,
  teamB: string,
  oversPerInnings: number,
  matchEnded: boolean,
) {
  const scores = Array.isArray(raw.score) ? raw.score : [];
  if (scores.length === 0) {
    return {
      currentInnings: 1,
      battingTeam: teamA,
      bowlingTeam: teamB,
      totalRuns: 0,
      wickets: 0,
      legalBalls: 0,
      target: null as number | null,
      firstInningsRuns: null as number | null,
      firstInningsWickets: null as number | null,
      firstInningsOvers: null as string | null,
    };
  }

  if (scores.length === 1) {
    const first = scores[0]!;
    const battingTeam = matchInningOwner(first.inning, teamA, teamB);
    const bowlingTeam = battingTeam === teamA ? teamB : teamA;
    return {
      currentInnings: 1,
      battingTeam,
      bowlingTeam,
      totalRuns: Math.max(0, Math.trunc(first.r ?? 0)),
      wickets: Math.max(0, Math.min(10, Math.trunc(first.w ?? 0))),
      legalBalls: oversNumberToLegalBalls(first.o),
      target: null as number | null,
      firstInningsRuns: null as number | null,
      firstInningsWickets: null as number | null,
      firstInningsOvers: null as string | null,
    };
  }

  const first = scores[scores.length - 2]!;
  const latest = scores[scores.length - 1]!;
  const firstOwner = matchInningOwner(first.inning, teamA, teamB);
  let battingTeam = matchInningOwner(latest.inning, teamA, teamB);
  if (battingTeam === firstOwner && oversPerInnings <= 50) {
    battingTeam = firstOwner === teamA ? teamB : teamA;
  }
  const bowlingTeam = battingTeam === teamA ? teamB : teamA;
  const firstRuns = Math.max(0, Math.trunc(first.r ?? 0));
  const firstWickets = Math.max(0, Math.min(10, Math.trunc(first.w ?? 0)));
  const firstOvers = formatOvers(oversNumberToLegalBalls(first.o));
  const target = !matchEnded && oversPerInnings <= 50 ? firstRuns + 1 : null;

  return {
    currentInnings: Math.min(2, scores.length),
    battingTeam,
    bowlingTeam,
    totalRuns: Math.max(0, Math.trunc(latest.r ?? 0)),
    wickets: Math.max(0, Math.min(10, Math.trunc(latest.w ?? 0))),
    legalBalls: oversNumberToLegalBalls(latest.o),
    target,
    firstInningsRuns: firstRuns,
    firstInningsWickets: firstWickets,
    firstInningsOvers: firstOvers,
  };
}

async function callCricApi<T>(
  endpoint: string,
  params: Record<string, string | number> = {},
  options?: { matchEnded?: boolean },
): Promise<T> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error('CRICAPI_KEY is not configured.');
  }

  const reservation = await reserveQuota(endpoint, { matchEnded: options?.matchEnded });
  if (!reservation.ok) {
    throw new Error(reservation.reason);
  }

  const url = new URL(`${getBaseUrl()}/${endpoint.replace(/^\/+/, '')}`);
  url.searchParams.set('apikey', apiKey);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, String(v));
  }

  const fetchImpl: FetchLike = customFetchForTests ?? (globalThis.fetch as unknown as FetchLike);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetchImpl(url.toString(), { signal: controller.signal });
    if (!res.ok) {
      const cooldownUntilMs = res.status === 429 ? Date.now() + 30 * 60_000 : Date.now() + 2 * 60_000;
      const errMsg = `CricketData HTTP ${res.status}`;
      await updateQuotaAfterProviderResponse({ cooldownUntilMs, lastError: errMsg });
      throw new Error(errMsg);
    }

    const body = (await res.json()) as CricApiEnvelope<T>;
    const reportedHits =
      typeof body.info?.hitsToday === 'number' ? body.info.hitsToday : undefined;

    if (body.status && body.status !== 'success') {
      const reason = sanitizeErrorMessage(body.reason || 'CricketData API returned failure status.');
      const isDailyQuotaError = /limit|exceeded|blocked|quota|hits today/i.test(reason);
      await updateQuotaAfterProviderResponse({
        hitsToday: isDailyQuotaError
          ? Math.max(reportedHits ?? 0, reservation.dailyLimit)
          : reportedHits,
        cooldownUntilMs: isDailyQuotaError
          ? nextUtcMidnightMs()
          : Date.now() + 5 * 60_000,
        lastError: reason,
      });
      throw new Error(reason);
    }

    if (body.data === undefined) {
      await updateQuotaAfterProviderResponse({
        hitsToday: reportedHits,
        lastError: 'CricketData response missing data payload.',
      });
      throw new Error('CricketData response missing data payload.');
    }

    await updateQuotaAfterProviderResponse({
      hitsToday: reportedHits,
      lastError: null,
    });

    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

export async function upsertRealMatches(rawMatches: CricApiMatchRaw[]): Promise<number> {
  if (rawMatches.length === 0) return 0;
  const db = getDb();
  const now = new Date();
  let count = 0;

  for (const raw of rawMatches) {
    if (!raw?.id) continue;
    const teams = Array.isArray(raw.teams) ? raw.teams.filter(Boolean) : [];
    const teamA = teams[0]?.trim() || raw.teamInfo?.[0]?.name?.trim() || 'TBA';
    const teamB = teams[1]?.trim() || raw.teamInfo?.[1]?.name?.trim() || 'TBA';
    const infoA =
      raw.teamInfo?.find((t) => t.name?.toLowerCase() === teamA.toLowerCase()) ?? raw.teamInfo?.[0];
    const infoB =
      raw.teamInfo?.find((t) => t.name?.toLowerCase() === teamB.toLowerCase()) ?? raw.teamInfo?.[1];

    const teamAShort = infoA?.shortname?.trim() || deriveShortCode(teamA);
    const teamBShort = infoB?.shortname?.trim() || deriveShortCode(teamB);
    const teamAImg = cleanTeamImageUrl(infoA?.img);
    const teamBImg = cleanTeamImageUrl(infoB?.img);

    const meta = classifyMatchMetadata(raw, teamA, teamB);
    const oversPerInnings = inferOversPerInnings(meta.matchType);
    const statusInfo = deriveMatchStatus(raw, now.getTime());
    const scoreInfo = parseScoresSnapshot(raw, teamA, teamB, oversPerInnings, statusInfo.matchEnded);
    const scheduledAt = parseScheduledTimestamp(raw);
    const matchId = sanitizeProviderId(raw.id, 'cd_');

    let changedLiveMatch = false;

    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);

      if (!existing) {
        await tx
          .insert(matches)
          .values({
            id: matchId,
            seriesName: meta.seriesName,
            teamA,
            teamB,
            teamAShort,
            teamBShort,
            venue: raw.venue?.trim() || 'Venue TBA',
            oversPerInnings,
            status: statusInfo.status,
            cycleNumber: 1,
            currentInnings: scoreInfo.currentInnings,
            battingTeam: scoreInfo.battingTeam,
            bowlingTeam: scoreInfo.bowlingTeam,
            target: scoreInfo.target,
            firstInningsRuns: scoreInfo.firstInningsRuns,
            firstInningsWickets: scoreInfo.firstInningsWickets,
            firstInningsOvers: scoreInfo.firstInningsOvers,
            resultText: raw.status?.trim() || null,
            currentSeq: 0,
            totalRuns: scoreInfo.totalRuns,
            wickets: scoreInfo.wickets,
            legalBalls: scoreInfo.legalBalls,
            matchType: meta.matchType,
            gender: meta.gender,
            category: meta.category,
            teamAImg,
            teamBImg,
            scheduledAt,
            matchStarted: statusInfo.matchStarted,
            matchEnded: statusInfo.matchEnded,
            provider: CRICAPI_PROVIDER,
            providerMatchId: raw.id,
            lastSyncedAt: now,
            isArchived: false,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: matches.id });
      } else {
        changedLiveMatch =
          existing.totalRuns !== scoreInfo.totalRuns ||
          existing.wickets !== scoreInfo.wickets ||
          existing.legalBalls !== scoreInfo.legalBalls ||
          existing.status !== statusInfo.status ||
          existing.currentInnings !== scoreInfo.currentInnings ||
          existing.resultText !== (raw.status?.trim() || existing.resultText);

        await tx
          .update(matches)
          .set({
            seriesName: meta.seriesName,
            teamA,
            teamB,
            teamAShort,
            teamBShort,
            venue: raw.venue?.trim() || existing.venue,
            oversPerInnings,
            status: statusInfo.status,
            currentInnings: scoreInfo.currentInnings,
            battingTeam: scoreInfo.battingTeam,
            bowlingTeam: scoreInfo.bowlingTeam,
            target: scoreInfo.target,
            firstInningsRuns: scoreInfo.firstInningsRuns,
            firstInningsWickets: scoreInfo.firstInningsWickets,
            firstInningsOvers: scoreInfo.firstInningsOvers,
            resultText: raw.status?.trim() || existing.resultText,
            totalRuns: scoreInfo.totalRuns,
            wickets: scoreInfo.wickets,
            legalBalls: scoreInfo.legalBalls,
            matchType: meta.matchType,
            gender: meta.gender,
            category: meta.category,
            teamAImg:
              teamAImg ?? (/\/icon512\.png$/i.test(existing.teamAImg ?? '') ? null : existing.teamAImg),
            teamBImg:
              teamBImg ?? (/\/icon512\.png$/i.test(existing.teamBImg ?? '') ? null : existing.teamBImg),
            scheduledAt: scheduledAt ?? existing.scheduledAt,
            matchStarted: statusInfo.matchStarted,
            matchEnded: statusInfo.matchEnded,
            provider: CRICAPI_PROVIDER,
            providerMatchId: raw.id,
            lastSyncedAt: now,
            isArchived: false,
            updatedAt: now,
          })
          .where(eq(matches.id, matchId));
      }
    });

    if (
      changedLiveMatch &&
      (statusInfo.status === 'live' || statusInfo.status === 'innings_break' || statusInfo.status === 'completed')
    ) {
      syncCallbacks.onMatchUpdated?.(matchId);
    }

    count += 1;
  }

  return count;
}

export async function syncMatchScorecardAndSquad(matchId: string): Promise<void> {
  const existingFlight = syncState.inFlightMatchSync.get(matchId);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async () => {
    const apiKey = getApiKey();
    if (!apiKey) return;

    const db = getDb();
    const [matchRow] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId))
      .limit(1);

    if (!matchRow || matchRow.provider !== CRICAPI_PROVIDER || !matchRow.providerMatchId) {
      return;
    }

    const now = Date.now();
    const isTbcMatch =
      /^(tbc|tba)$/i.test(matchRow.teamA.trim()) && /^(tbc|tba)$/i.test(matchRow.teamB.trim());
    if (isTbcMatch) {
      return;
    }

    // 1. Live scorecards have highest detail priority.
    // Completed matches are permanently cached once scorecard stats exist in DB.
    const existingStatsCountRows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(matchPlayerStats)
      .where(
        and(
          eq(matchPlayerStats.matchId, matchId),
          eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
        ),
      );
    const hasCachedScorecard = Number(existingStatsCountRows[0]?.count ?? 0) > 0;
    const dbScorecardTs = matchRow.scorecardSyncedAt ? matchRow.scorecardSyncedAt.getTime() : 0;
    const lastScorecardAt = Math.max(syncState.scorecardFetchedAt.get(matchId) ?? 0, dbScorecardTs);

    if (matchRow.matchEnded && hasCachedScorecard && dbScorecardTs === 0) {
      await db
        .update(matches)
        .set({ scorecardSyncedAt: new Date(now) })
        .where(eq(matches.id, matchId));
      syncState.scorecardFetchedAt.set(matchId, now);
    }

    const shouldFetchScorecard =
      matchRow.matchStarted &&
      (!matchRow.matchEnded
        ? now - lastScorecardAt > SCORECARD_LIVE_TTL_MS
        : !hasCachedScorecard && lastScorecardAt === 0);

    if (shouldFetchScorecard) {
      try {
        const scorecardPayload = await callCricApi<{ scorecard?: CricApiScorecardInningRaw[] }>(
          'match_scorecard',
          { id: matchRow.providerMatchId },
          { matchEnded: matchRow.matchEnded },
        );
        syncState.scorecardFetchedAt.set(matchId, now);
        await db
          .update(matches)
          .set({ scorecardSyncedAt: new Date(now) })
          .where(eq(matches.id, matchId));

        const inningsList = Array.isArray(scorecardPayload?.scorecard)
          ? scorecardPayload.scorecard
          : [];

        let firstInningTeam: string | null = null;
        for (let idx = 0; idx < inningsList.length; idx++) {
          const inn = inningsList[idx]!;
          let battingTeam = matchInningOwner(inn.inning, matchRow.teamA, matchRow.teamB);
          if (idx === 0) {
            firstInningTeam = battingTeam;
          } else if (
            idx === 1 &&
            firstInningTeam &&
            battingTeam === firstInningTeam &&
            matchRow.oversPerInnings <= 50
          ) {
            battingTeam = firstInningTeam === matchRow.teamA ? matchRow.teamB : matchRow.teamA;
          }
          const inningNumber =
            inningsList.length === 1 &&
            matchRow.currentInnings === 2 &&
            battingTeam === matchRow.battingTeam
              ? 2
              : idx + 1;
          const bowlingTeam = battingTeam === matchRow.teamA ? matchRow.teamB : matchRow.teamA;
          const battingShort =
            battingTeam === matchRow.teamA ? matchRow.teamAShort : matchRow.teamBShort;
          const bowlingShort =
            bowlingTeam === matchRow.teamA ? matchRow.teamAShort : matchRow.teamBShort;

          const batters = Array.isArray(inn.batting) ? inn.batting : [];
          for (let bIdx = 0; bIdx < batters.length; bIdx++) {
            const b = batters[bIdx]!;
            const pName = b.batsman?.name?.trim();
            if (!pName) continue;
            const rawPid = b.batsman?.id?.trim() || `${battingShort}_${pName}`;
            const playerId = sanitizeProviderId(rawPid, 'cdp_');

            await db
              .insert(players)
              .values({
                id: playerId,
                name: pName,
                team: battingTeam,
                teamShort: battingShort,
                role: 'batter',
                battingOrder: bIdx + 1,
                provider: CRICAPI_PROVIDER,
                providerPlayerId: b.batsman?.id?.trim() || null,
              })
              .onConflictDoNothing({ target: players.id });

            const dismissal = b['dismissal-text']?.trim() || b.dismissal?.trim() || null;
            const isNotOutText = !dismissal || /^(not out|batting)$/i.test(dismissal);
            const isOut = !isNotOutText;

            await db
              .insert(matchPlayerStats)
              .values({
                matchId,
                cycleNumber: matchRow.cycleNumber,
                innings: inningNumber,
                playerId,
                playerName: pName,
                team: battingTeam,
                battingPosition: bIdx + 1,
                runs: Math.max(0, Math.trunc(b.r ?? 0)),
                ballsFaced: Math.max(0, Math.trunc(b.b ?? 0)),
                fours: Math.max(0, Math.trunc(b['4s'] ?? 0)),
                sixes: Math.max(0, Math.trunc(b['6s'] ?? 0)),
                isOut,
                dismissalText: isOut ? dismissal : 'not out',
                hasBatted: true,
                isOnStrike: false,
                isAtCrease: !isOut,
                ballsBowled: 0,
                runsConceded: 0,
                wicketsTaken: 0,
                wides: 0,
                noBalls: 0,
                maidens: 0,
              })
              .onConflictDoUpdate({
                target: [
                  matchPlayerStats.matchId,
                  matchPlayerStats.cycleNumber,
                  matchPlayerStats.innings,
                  matchPlayerStats.playerId,
                ],
                set: {
                  playerName: pName,
                  battingPosition: bIdx + 1,
                  runs: Math.max(0, Math.trunc(b.r ?? 0)),
                  ballsFaced: Math.max(0, Math.trunc(b.b ?? 0)),
                  fours: Math.max(0, Math.trunc(b['4s'] ?? 0)),
                  sixes: Math.max(0, Math.trunc(b['6s'] ?? 0)),
                  isOut,
                  dismissalText: isOut ? dismissal : 'not out',
                  hasBatted: true,
                  isAtCrease: !isOut,
                },
              });
          }

          const bowlers = Array.isArray(inn.bowling) ? inn.bowling : [];
          let currentInningsBowlerId: string | null = null;
          let partialBowlerId: string | null = null;
          for (let bwIdx = 0; bwIdx < bowlers.length; bwIdx++) {
            const bw = bowlers[bwIdx]!;
            const pName = bw.bowler?.name?.trim();
            if (!pName) continue;
            const rawPid = bw.bowler?.id?.trim() || `${bowlingShort}_${pName}`;
            const playerId = sanitizeProviderId(rawPid, 'cdp_');

            await db
              .insert(players)
              .values({
                id: playerId,
                name: pName,
                team: bowlingTeam,
                teamShort: bowlingShort,
                role: 'bowler',
                battingOrder: bwIdx + 8,
                provider: CRICAPI_PROVIDER,
                providerPlayerId: bw.bowler?.id?.trim() || null,
              })
              .onConflictDoNothing({ target: players.id });

            const ballsBowled = oversNumberToLegalBalls(bw.o);
            if (ballsBowled % 6 !== 0) {
              partialBowlerId = playerId;
            }
            currentInningsBowlerId = playerId;

            await db
              .insert(matchPlayerStats)
              .values({
                matchId,
                cycleNumber: matchRow.cycleNumber,
                innings: inningNumber,
                playerId,
                playerName: pName,
                team: bowlingTeam,
                battingPosition: bwIdx + 8,
                runs: 0,
                ballsFaced: 0,
                fours: 0,
                sixes: 0,
                isOut: false,
                hasBatted: false,
                isOnStrike: false,
                isAtCrease: false,
                ballsBowled,
                runsConceded: Math.max(0, Math.trunc(bw.r ?? 0)),
                wicketsTaken: Math.max(0, Math.trunc(bw.w ?? 0)),
                wides: Math.max(0, Math.trunc(bw.wd ?? 0)),
                noBalls: Math.max(0, Math.trunc(bw.nb ?? 0)),
                maidens: Math.max(0, Math.trunc(bw.m ?? 0)),
              })
              .onConflictDoUpdate({
                target: [
                  matchPlayerStats.matchId,
                  matchPlayerStats.cycleNumber,
                  matchPlayerStats.innings,
                  matchPlayerStats.playerId,
                ],
                set: {
                  playerName: pName,
                  ballsBowled,
                  runsConceded: Math.max(0, Math.trunc(bw.r ?? 0)),
                  wicketsTaken: Math.max(0, Math.trunc(bw.w ?? 0)),
                  wides: Math.max(0, Math.trunc(bw.wd ?? 0)),
                  noBalls: Math.max(0, Math.trunc(bw.nb ?? 0)),
                  maidens: Math.max(0, Math.trunc(bw.m ?? 0)),
                },
              });
          }

          if (inningNumber === matchRow.currentInnings) {
            const activeBatters = batters.filter((b) => {
              const pName = b.batsman?.name?.trim();
              if (!pName) return false;
              const dismissalText = b['dismissal-text']?.trim() || b.dismissal?.trim() || null;
              return !dismissalText || /^(not out|batting)$/i.test(dismissalText);
            });
            const strikerPid = activeBatters[0]?.batsman?.name?.trim()
              ? sanitizeProviderId(
                  activeBatters[0].batsman?.id?.trim() ||
                    `${battingShort}_${activeBatters[0].batsman.name.trim()}`,
                  'cdp_',
                )
              : null;
            const nonStrikerPid = activeBatters[1]?.batsman?.name?.trim()
              ? sanitizeProviderId(
                  activeBatters[1].batsman?.id?.trim() ||
                    `${battingShort}_${activeBatters[1].batsman.name.trim()}`,
                  'cdp_',
                )
              : null;
            const activeBowlerPid = partialBowlerId ?? currentInningsBowlerId;

            if (strikerPid) {
              await db
                .update(matchPlayerStats)
                .set({ isOnStrike: false })
                .where(
                  and(
                    eq(matchPlayerStats.matchId, matchId),
                    eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                    eq(matchPlayerStats.innings, inningNumber),
                  ),
                );
              await db
                .update(matchPlayerStats)
                .set({ isOnStrike: true })
                .where(
                  and(
                    eq(matchPlayerStats.matchId, matchId),
                    eq(matchPlayerStats.cycleNumber, matchRow.cycleNumber),
                    eq(matchPlayerStats.innings, inningNumber),
                    eq(matchPlayerStats.playerId, strikerPid),
                  ),
                );
            }

            await db
              .update(matches)
              .set({
                strikerPlayerId: strikerPid,
                nonStrikerPlayerId: nonStrikerPid,
                currentBowlerId: activeBowlerPid,
              })
              .where(eq(matches.id, matchId));
          }

          if (inningNumber < matchRow.currentInnings || matchRow.matchEnded) {
            const innOvers =
              inningNumber === 1 && matchRow.firstInningsOvers
                ? matchRow.firstInningsOvers
                : formatOvers(
                    bowlers.reduce((sum, bw) => sum + oversNumberToLegalBalls(bw.o), 0),
                  );
            const innRuns =
              inningNumber === 1 && matchRow.firstInningsRuns !== null
                ? matchRow.firstInningsRuns
                : batters.reduce((sum, b) => sum + Math.max(0, Math.trunc(b.r ?? 0)), 0);
            const innWickets =
              inningNumber === 1 && matchRow.firstInningsWickets !== null
                ? matchRow.firstInningsWickets
                : batters.filter((b) => {
                    const d = b['dismissal-text']?.trim() || b.dismissal?.trim() || null;
                    return Boolean(d && !/^(not out|batting)$/i.test(d));
                  }).length;

            const existingSummary = await db
              .select({ id: inningsSummaries.id })
              .from(inningsSummaries)
              .where(
                and(
                  eq(inningsSummaries.matchId, matchId),
                  eq(inningsSummaries.cycleNumber, matchRow.cycleNumber),
                  eq(inningsSummaries.innings, inningNumber),
                ),
              )
              .limit(1);

            if (existingSummary.length === 0 && (innRuns > 0 || innWickets > 0)) {
              const innBalls = oversNumberToLegalBalls(Number.parseFloat(innOvers));
              await db
                .insert(inningsSummaries)
                .values({
                  matchId,
                  cycleNumber: matchRow.cycleNumber,
                  innings: inningNumber,
                  battingTeam,
                  runs: innRuns,
                  wickets: Math.min(10, innWickets),
                  overs: innOvers,
                  runRate: calculateRunRate(innRuns, innBalls),
                  highlights: [],
                  summaryText: `${battingTeam} posted ${innRuns}/${Math.min(10, innWickets)} in ${innOvers} overs.`,
                  source: 'stats',
                })
                .onConflictDoNothing({
                  target: [
                    inningsSummaries.matchId,
                    inningsSummaries.cycleNumber,
                    inningsSummaries.innings,
                  ],
                });
            }
          }
        }

        if (inningsList.length > 0 && !matchRow.matchEnded) {
          syncCallbacks.onMatchUpdated?.(matchId);
        }
      } catch (err) {
        syncState.lastError = sanitizeErrorMessage(err);
      }
    }

    // 2. Squads: lower priority; skip for completed matches or if DB already has squad data or synced recently
    const dbSquadTs = matchRow.squadSyncedAt ? matchRow.squadSyncedAt.getTime() : 0;
    const lastSquadAt = Math.max(syncState.squadFetchedAt.get(matchId) ?? 0, dbSquadTs);
    if (!matchRow.matchEnded && now - lastSquadAt > SQUAD_TTL_MS) {
      const cachedSquad = await getTeamSquadPlayers(matchRow.teamA, matchRow.teamB, true);
      const teamACached = cachedSquad.filter((p) => p.team === matchRow.teamA).length;
      const teamBCached = cachedSquad.filter((p) => p.team === matchRow.teamB).length;
      if (teamACached >= 6 && teamBCached >= 6) {
        syncState.squadFetchedAt.set(matchId, now);
        await db
          .update(matches)
          .set({ squadSyncedAt: new Date(now) })
          .where(eq(matches.id, matchId));
        return;
      }

      try {
        const squadData = await callCricApi<CricApiSquadTeamRaw[]>('match_squad', {
          id: matchRow.providerMatchId,
        });
        syncState.squadFetchedAt.set(matchId, now);
        await db
          .update(matches)
          .set({ squadSyncedAt: new Date(now) })
          .where(eq(matches.id, matchId));

        if (Array.isArray(squadData)) {
          for (const teamBlock of squadData) {
            const teamName = teamBlock.teamName?.trim() || matchRow.teamA;
            const teamShort = teamBlock.shortname?.trim() || deriveShortCode(teamName);
            const list = Array.isArray(teamBlock.players) ? teamBlock.players : [];
            for (let idx = 0; idx < list.length; idx++) {
              const p = list[idx]!;
              if (!p.id || !p.name) continue;
              const playerId = sanitizeProviderId(p.id, 'cdp_');
              await db
                .insert(players)
                .values({
                  id: playerId,
                  name: p.name.trim(),
                  team: teamName,
                  teamShort,
                  role: (p.role ?? 'player').toLowerCase(),
                  battingOrder: idx + 1,
                  country: p.country?.trim() || null,
                  playerImg: p.playerImg?.trim() || null,
                  provider: CRICAPI_PROVIDER,
                  providerPlayerId: p.id,
                  battingStyle: p.battingStyle?.trim() || null,
                  bowlingStyle: p.bowlingStyle?.trim() || null,
                })
                .onConflictDoUpdate({
                  target: players.id,
                  set: {
                    name: p.name.trim(),
                    team: teamName,
                    teamShort,
                    role: (p.role ?? 'player').toLowerCase(),
                    country: p.country?.trim() || null,
                    playerImg: p.playerImg?.trim() || null,
                    battingStyle: p.battingStyle?.trim() || null,
                    bowlingStyle: p.bowlingStyle?.trim() || null,
                  },
                });
            }
          }
        }
      } catch {
        // Squad endpoint is optional or skipped to preserve live quota; non-fatal
      }
    }
  })().finally(() => {
    syncState.inFlightMatchSync.delete(matchId);
  });

  syncState.inFlightMatchSync.set(matchId, run);
  return run;
}

export interface SyncRunResult {
  synced: number;
  skipped: boolean;
  reason?: string;
}

export async function syncMatchesFromProvider(options?: {
  force?: boolean;
  includeSchedule?: boolean;
}): Promise<SyncRunResult> {
  const apiKey = getApiKey();
  if (!apiKey) {
    return {
      synced: 0,
      skipped: true,
      reason: 'CRICAPI_KEY is not configured. Configure CRICAPI_KEY to enable real match updates.',
    };
  }

  if (syncState.inFlightSync) {
    return syncState.inFlightSync;
  }

  const run = (async (): Promise<SyncRunResult> => {
    try {
      const now = Date.now();
      const quotaRow = await ensureQuotaRow(now);
      mirrorQuotaRowToMemory(quotaRow);

      const dbLastSynced = quotaRow.lastSyncedAt ? quotaRow.lastSyncedAt.getTime() : 0;
      const effectiveLastSynced = Math.max(syncState.lastSyncedAt, dbLastSynced);
      if (!options?.force && effectiveLastSynced > 0 && now - effectiveLastSynced < CURRENT_MATCHES_TTL_MS) {
        return {
          synced: 0,
          skipped: true,
          reason: 'Using cached CricketData feed within refresh window.',
        };
      }

      const dailyLimit = getDailyLimit();
      const safetyCap = getSafetyCap(dailyLimit);
      const cooldownMs = quotaRow.cooldownUntil ? quotaRow.cooldownUntil.getTime() : 0;
      if (cooldownMs > now) {
        return {
          synced: 0,
          skipped: true,
          reason: quotaRow.lastError || 'CricketData sync temporarily cooling down.',
        };
      }

      if (quotaRow.hitsUsed >= dailyLimit || quotaRow.hitsUsed >= safetyCap) {
        const msg = `Daily CricketData limit reached (${quotaRow.hitsUsed}/${dailyLimit}).`;
        syncState.lastError = msg;
        return {
          synced: 0,
          skipped: true,
          reason: msg,
        };
      }

      const combined = new Map<string, CricApiMatchRaw>();
      const currentData = await callCricApi<CricApiMatchRaw[]>('currentMatches', { offset: 0 });
      if (Array.isArray(currentData)) {
        for (const item of currentData) {
          if (item?.id) combined.set(item.id, item);
        }
      }

      const dbLastSchedule = quotaRow.lastScheduleSyncedAt ? quotaRow.lastScheduleSyncedAt.getTime() : 0;
      const effectiveLastSchedule = Math.max(syncState.lastScheduleSyncedAt, dbLastSchedule);
      const needSchedule =
        options?.includeSchedule !== false &&
        (options?.force ||
          effectiveLastSchedule === 0 ||
          Date.now() - effectiveLastSchedule >= SCHEDULE_MATCHES_TTL_MS);

      let scheduleFetched = false;
      if (needSchedule) {
        try {
          const scheduleData = await callCricApi<CricApiMatchRaw[]>('matches', { offset: 0 });
          scheduleFetched = true;
          if (Array.isArray(scheduleData)) {
            for (const item of scheduleData) {
              if (item?.id && !combined.has(item.id)) {
                combined.set(item.id, item);
              }
            }
          }
        } catch {
          // Live matches succeeded; do not fail entire sync if schedule is deferred to save quota
        }
      }

      const synced = await upsertRealMatches(Array.from(combined.values()));
      await updateQuotaAfterProviderResponse({
        markSynced: true,
        markScheduleSynced: scheduleFetched,
        markSuccess: true,
        lastError: null,
      });
      return { synced, skipped: false };
    } catch (err) {
      const safeMsg = sanitizeErrorMessage(err);
      await updateQuotaAfterProviderResponse({ lastError: safeMsg }).catch(() => {});
      return { synced: 0, skipped: false, reason: safeMsg };
    } finally {
      syncState.inFlightSync = null;
    }
  })();

  syncState.inFlightSync = run;
  return run;
}

export async function getCricketSyncStatus(): Promise<CricketSyncStatusDTO> {
  const now = Date.now();
  rollDayIfNeeded(now);

  try {
    const quotaRow = await ensureQuotaRow(now);
    mirrorQuotaRowToMemory(quotaRow);
  } catch {
    // Non-fatal fallback to memory state
  }

  const db = getDb();
  const [matchRows, playerCountRow] = await Promise.all([
    db
      .select({ status: matches.status })
      .from(matches)
      .where(eq(matches.isArchived, false)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(players)
      .where(eq(players.provider, CRICAPI_PROVIDER)),
  ]);

  let liveMatches = 0;
  let upcomingMatches = 0;
  let completedMatches = 0;

  for (const row of matchRows) {
    if (row.status === 'live' || row.status === 'innings_break') liveMatches += 1;
    else if (row.status === 'upcoming') upcomingMatches += 1;
    else if (row.status === 'completed') completedMatches += 1;
  }

  const dailyLimit = getDailyLimit();
  const callsToday = syncState.callsToday;
  const remainingToday = Math.max(0, dailyLimit - callsToday);

  return {
    provider: CRICAPI_PROVIDER,
    configured: Boolean(getApiKey()),
    dailyLimit,
    callsToday,
    remainingToday,
    lastSyncedAt: syncState.lastSyncedAt > 0 ? new Date(syncState.lastSyncedAt).toISOString() : null,
    lastSuccessAt: syncState.lastSuccessAt > 0 ? new Date(syncState.lastSuccessAt).toISOString() : null,
    lastError: syncState.lastError,
    counts: {
      totalMatches: matchRows.length,
      liveMatches,
      upcomingMatches,
      completedMatches,
      players: Number(playerCountRow[0]?.count ?? 0),
    },
  };
}

export async function getTeamSquadPlayers(
  teamA: string,
  teamB: string,
  providerOnly = false,
) {
  const db = getDb();
  const baseQuery = db.select().from(players);
  const rows = providerOnly
    ? await baseQuery
        .where(eq(players.provider, CRICAPI_PROVIDER))
        .orderBy(asc(players.team), asc(players.battingOrder))
    : await baseQuery.orderBy(asc(players.team), asc(players.battingOrder));
  return rows
    .filter((p) => p.team === teamA || p.team === teamB)
    .map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      teamShort: p.teamShort,
      role: p.role,
      country: p.country,
      playerImg: p.playerImg,
      battingStyle: p.battingStyle,
      bowlingStyle: p.bowlingStyle,
    }));
}
