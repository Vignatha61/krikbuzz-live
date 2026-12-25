import { useMemo, useState } from 'react';
import { RefreshCw, Calendar, Radio } from 'lucide-react';
import type { CricketSyncStatusDTO, MatchSummaryDTO } from '../shared/types.ts';
import { TeamBadge } from './TeamBadge.tsx';

type StatusFilter = 'all' | 'live' | 'upcoming' | 'completed';

interface MatchListStripProps {
  matches: MatchSummaryDTO[];
  selectedMatchId: string | null;
  cricketStatus: CricketSyncStatusDTO | null;
  loading: boolean;
  syncing: boolean;
  onSelectMatch: (matchId: string) => void;
  onSync: () => void;
}

function formatScheduledShort(iso?: string | null): string {
  if (!iso) return 'Time TBA';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Time TBA';
  }
}

function formatCategoryLabel(category?: string | null, matchType?: string | null, gender?: string | null): string {
  const parts: string[] = [];
  if (category) {
    parts.push(
      category === 'ipl'
        ? 'IPL'
        : category === 'bbl'
          ? 'BBL'
          : category === 'international'
            ? 'International'
            : 'Domestic',
    );
  }
  if (matchType) {
    parts.push(matchType.toUpperCase());
  }
  if (gender === 'women') {
    parts.push('Women');
  }
  return parts.join(' · ');
}

export function MatchListStrip({
  matches,
  selectedMatchId,
  cricketStatus,
  loading,
  syncing,
  onSelectMatch,
  onSync,
}: MatchListStripProps) {
  const [filter, setFilter] = useState<StatusFilter>('all');

  const counts = useMemo(() => {
    let live = 0;
    let upcoming = 0;
    let completed = 0;
    for (const m of matches) {
      if (m.status === 'live' || m.status === 'innings_break') live += 1;
      else if (m.status === 'upcoming') upcoming += 1;
      else completed += 1;
    }
    return { all: matches.length, live, upcoming, completed };
  }, [matches]);

  const filteredMatches = useMemo(() => {
    if (filter === 'all') return matches;
    if (filter === 'live') {
      return matches.filter((m) => m.status === 'live' || m.status === 'innings_break');
    }
    return matches.filter((m) => m.status === filter);
  }, [matches, filter]);

  return (
    <section
      aria-label="Cricket matches directory"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-4 md:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter matches by status"
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
        >
          {(
            [
              { key: 'all', label: `All (${counts.all})` },
              { key: 'live', label: `Live (${counts.live})` },
              { key: 'upcoming', label: `Upcoming (${counts.upcoming})` },
              { key: 'completed', label: `Completed (${counts.completed})` },
            ] as const
          ).map((item) => {
            const active = filter === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilter(item.key)}
                aria-pressed={active}
                className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                    : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--kb-text-muted)]">
          {cricketStatus?.lastSuccessAt && (
            <span className="tabular-nums">
              Synced {formatScheduledShort(cricketStatus.lastSuccessAt)}
            </span>
          )}
          <button
            type="button"
            onClick={onSync}
            disabled={syncing || loading}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-3 py-1 text-xs font-medium text-[var(--kb-text-body)] hover:bg-[var(--kb-surface-hover)] hover:text-[var(--kb-text)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing...' : 'Sync matches'}
          </button>
        </div>
      </div>

      {loading && matches.length === 0 ? (
        <div className="grid gap-3 md:grid-cols-3">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="h-28 rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] animate-pulse"
            />
          ))}
        </div>
      ) : matches.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-5 py-7 text-center">
          <h2 className="text-sm font-semibold text-[var(--kb-text)]">
            {cricketStatus?.configured
              ? 'No active or scheduled matches returned right now'
              : 'Real-world cricket feed not connected yet'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-xl text-xs leading-relaxed text-[var(--kb-text-muted)]">
            {cricketStatus?.configured
              ? cricketStatus.lastError
                ? `Latest sync message: ${cricketStatus.lastError}`
                : 'No fictional fixtures are generated in production. Click Sync matches to check CricketData for current live, upcoming, and recent fixtures.'
              : 'Fictional teams, players, and simulated matches have been removed for public beta. Add a free CRICAPI_KEY on the server and restart or click Sync matches to load verified international, IPL, BBL, and domestic cricket fixtures.'}
          </p>
        </div>
      ) : filteredMatches.length === 0 ? (
        <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] px-4 py-6 text-center text-xs text-[var(--kb-text-muted)]">
          No {filter} matches in the current feed. Switch filters above or sync for updates.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filteredMatches.map((m) => {
            const isSelected = m.id === selectedMatchId;
            const isLive = m.status === 'live' || m.status === 'innings_break';
            const metaLine = formatCategoryLabel(m.category, m.matchType, m.gender);
            const battingIsA = m.battingTeam === m.teamA;
            const teamAScore =
              m.status === 'upcoming'
                ? 'Upcoming'
                : battingIsA
                  ? `${m.totalRuns}/${m.wickets} (${m.overs})`
                  : m.firstInningsRuns !== null
                    ? `${m.firstInningsRuns}/${m.firstInningsWickets} (${m.firstInningsOvers})`
                    : '—';
            const teamBScore =
              m.status === 'upcoming'
                ? ''
                : !battingIsA
                  ? `${m.totalRuns}/${m.wickets} (${m.overs})`
                  : m.firstInningsRuns !== null
                    ? `${m.firstInningsRuns}/${m.firstInningsWickets} (${m.firstInningsOvers})`
                    : '—';

            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectMatch(m.id)}
                className={`flex flex-col justify-between gap-2.5 rounded-lg border p-3.5 text-left transition-colors ${
                  isSelected
                    ? 'border-[var(--kb-accent)] bg-[var(--kb-accent-soft)]'
                    : 'border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] hover:bg-[var(--kb-surface-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--kb-text-muted)]">
                  <span className="truncate font-medium">
                    <span
                      className={
                        isLive
                          ? 'font-semibold text-[var(--kb-turf-text)]'
                          : m.status === 'upcoming'
                            ? 'font-semibold text-[var(--kb-accent-text)]'
                            : 'font-semibold text-[var(--kb-text-body)]'
                      }
                    >
                      {isLive ? (
                        <span className="inline-flex items-center gap-1">
                          <Radio className="h-3 w-3" />
                          {m.status === 'innings_break' ? 'Break' : 'Live'}
                        </span>
                      ) : m.status === 'upcoming' ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          Upcoming
                        </span>
                      ) : (
                        'Result'
                      )}
                    </span>
                    {metaLine ? ` · ${metaLine}` : ''}
                  </span>
                  <span className="truncate max-w-[45%] text-right text-[var(--kb-text-subtle)]">
                    {m.seriesName}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--kb-text)]">
                      <TeamBadge team={m.teamA} shortName={m.teamAShort} logoUrl={m.teamAImg} size="xs" />
                      <span className="truncate">{m.teamA}</span>
                    </span>
                    <span className="font-mono text-xs font-semibold text-[var(--kb-text)] tabular-nums whitespace-nowrap shrink-0">
                      {teamAScore}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-[var(--kb-text)]">
                      <TeamBadge team={m.teamB} shortName={m.teamBShort} logoUrl={m.teamBImg} size="xs" />
                      <span className="truncate">{m.teamB}</span>
                    </span>
                    <span className="font-mono text-xs font-semibold text-[var(--kb-text-body)] tabular-nums whitespace-nowrap shrink-0">
                      {m.status === 'upcoming' ? formatScheduledShort(m.scheduledAt) : teamBScore}
                    </span>
                  </div>
                </div>

                <div className="truncate text-[11px] text-[var(--kb-text-muted)]">
                  {m.resultText || m.venue}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
