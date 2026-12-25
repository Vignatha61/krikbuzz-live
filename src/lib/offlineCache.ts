import type { MatchDetailDTO, MatchSummaryDTO } from '../shared/types.ts';

const MATCHES_CACHE_KEY = 'krikbuzz_offline_matches_v1';
const MATCH_DETAIL_PREFIX = 'krikbuzz_offline_detail_v1:';

export interface CachedMatchesPayload {
  matches: MatchSummaryDTO[];
  cachedAt: string;
}

export interface CachedMatchDetailPayload {
  match: MatchDetailDTO;
  cachedAt: string;
}

export function saveOfflineMatchesList(matches: MatchSummaryDTO[]): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  const cachedAt = new Date().toISOString();
  try {
    const payload: CachedMatchesPayload = { matches, cachedAt };
    window.localStorage.setItem(MATCHES_CACHE_KEY, JSON.stringify(payload));
    return cachedAt;
  } catch {
    return null;
  }
}

export function loadOfflineMatchesList(): CachedMatchesPayload | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(MATCHES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedMatchesPayload>;
    if (!Array.isArray(parsed.matches) || typeof parsed.cachedAt !== 'string') {
      return null;
    }
    return {
      matches: parsed.matches,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}

export function saveOfflineMatchDetail(match: MatchDetailDTO): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  const cachedAt = new Date().toISOString();
  try {
    const sanitizedDetail: MatchDetailDTO = {
      ...match,
      recentBalls: match.recentBalls.slice(-36),
    };
    const payload: CachedMatchDetailPayload = { match: sanitizedDetail, cachedAt };
    window.localStorage.setItem(
      `${MATCH_DETAIL_PREFIX}${encodeURIComponent(match.id)}`,
      JSON.stringify(payload),
    );
    return cachedAt;
  } catch {
    return null;
  }
}

export function loadOfflineMatchDetail(matchId: string): CachedMatchDetailPayload | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(
      `${MATCH_DETAIL_PREFIX}${encodeURIComponent(matchId)}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedMatchDetailPayload>;
    if (!parsed.match || typeof parsed.cachedAt !== 'string') {
      return null;
    }
    return {
      match: parsed.match,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}
