export function isSensitiveRequest(
  url: URL,
  headers?: { get(name: string): string | null },
): boolean {
  if (headers?.get('authorization')) {
    return true;
  }
  const path = url.pathname;
  if (path.startsWith('/api/auth/')) return true;
  if (path.startsWith('/api/push/')) return true;
  if (path.startsWith('/ws')) return true;
  if (/^\/api\/matches\/[^/]+\/(chat|predictions|simulate|ask)(\/|$)/.test(path)) {
    return true;
  }
  return false;
}

export function isPublicScorecardCacheable(url: URL, method = 'GET'): boolean {
  if (method.toUpperCase() !== 'GET') return false;
  if (isSensitiveRequest(url)) return false;
  const path = url.pathname;
  if (path === '/api/matches' || path === '/api/cricket/status') {
    return true;
  }
  if (/^\/api\/matches\/[a-zA-Z0-9_-]+$/.test(path)) {
    return true;
  }
  if (/^\/api\/matches\/[a-zA-Z0-9_-]+\/leaderboard$/.test(path)) {
    return true;
  }
  return false;
}
