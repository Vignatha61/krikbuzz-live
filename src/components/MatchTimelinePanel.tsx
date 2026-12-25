import { useMemo, useState } from 'react';
import {
  buildMatchTimeline,
  type MatchTimelineEventKind,
} from '../shared/matchAnalytics.ts';
import type { BallDTO, MatchDetailDTO } from '../shared/types.ts';

type EventFilter = 'all' | 'wicket' | 'boundary' | 'milestone' | 'over_complete';

interface MatchTimelinePanelProps {
  match: MatchDetailDTO;
  balls: BallDTO[];
  loading?: boolean;
}

const KIND_LABELS: Record<MatchTimelineEventKind, { label: string; colorClass: string }> = {
  wicket: { label: 'Wicket', colorClass: 'text-[var(--kb-error-text)]' },
  six: { label: 'Six', colorClass: 'text-[var(--kb-turf-text)]' },
  four: { label: 'Four', colorClass: 'text-[var(--kb-accent-text)]' },
  milestone: { label: 'Milestone', colorClass: 'text-[var(--kb-amber-text)]' },
  over_complete: { label: 'Over Complete', colorClass: 'text-[var(--kb-text-muted)]' },
};

export function MatchTimelinePanel({
  match,
  balls,
  loading = false,
}: MatchTimelinePanelProps) {
  const [filter, setFilter] = useState<EventFilter>('all');
  const [inningsFilter, setInningsFilter] = useState<number | 'all'>('all');

  const allEvents = useMemo(
    () => buildMatchTimeline(balls, match.cycleNumber, inningsFilter),
    [balls, match.cycleNumber, inningsFilter],
  );

  const visibleEvents = useMemo(() => {
    if (filter === 'all') return allEvents;
    if (filter === 'boundary') {
      return allEvents.filter((ev) => ev.kind === 'four' || ev.kind === 'six');
    }
    return allEvents.filter((ev) => ev.kind === filter);
  }, [allEvents, filter]);

  const availableInnings = useMemo(() => {
    const set = new Set<number>();
    for (const b of balls) {
      if (b.cycleNumber === match.cycleNumber) set.add(b.innings);
    }
    return [...set].sort((a, b) => a - b);
  }, [balls, match.cycleNumber]);

  const isSimulated = match.provider !== 'cricapi';

  if (loading) {
    return (
      <section
        aria-label="Match event timeline"
        aria-busy="true"
        className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 space-y-3"
      >
        <div className="h-5 w-44 animate-pulse rounded bg-[var(--kb-surface-hover)]" />
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="h-14 animate-pulse rounded-lg bg-[var(--kb-surface-2)]" />
        ))}
      </section>
    );
  }

  return (
    <section
      aria-labelledby="match-timeline-heading"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
        <div>
          <h2 id="match-timeline-heading" className="text-base font-semibold text-[var(--kb-text)]">
            Match Event Timeline
          </h2>
          <p className="mt-0.5 text-xs text-[var(--kb-text-muted)]">
            {isSimulated ? 'Simulated match deliveries' : 'Official feed'} · Chronological order ·{' '}
            <span className="font-mono tabular-nums">{visibleEvents.length}</span> events
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {availableInnings.length > 1 && (
            <div
              role="group"
              aria-label="Filter timeline by innings"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
            >
              <button
                type="button"
                onClick={() => setInningsFilter('all')}
                aria-pressed={inningsFilter === 'all'}
                className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  inningsFilter === 'all'
                    ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                    : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                }`}
              >
                All Inn
              </button>
              {availableInnings.map((inn) => (
                <button
                  key={inn}
                  type="button"
                  onClick={() => setInningsFilter(inn)}
                  aria-pressed={inningsFilter === inn}
                  className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    inningsFilter === inn
                      ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                      : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  Inn {inn}
                </button>
              ))}
            </div>
          )}

          <div
            role="group"
            aria-label="Filter timeline events"
            className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
          >
            {(
              [
                { key: 'all', label: 'All' },
                { key: 'wicket', label: 'Wickets' },
                { key: 'boundary', label: '4s & 6s' },
                { key: 'milestone', label: 'Milestones' },
                { key: 'over_complete', label: 'Overs' },
              ] as const
            ).map((opt) => {
              const active = filter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setFilter(opt.key)}
                  aria-pressed={active}
                  className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                      : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {visibleEvents.length === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-[var(--kb-text-muted)]">
          {balls.length === 0
            ? match.provider === 'cricapi'
              ? 'Ball-by-ball timeline events are unavailable on this CricketData tier.'
              : 'Waiting for key match events (wickets, boundaries, milestones, and completed overs).'
            : 'No timeline events match this filter yet.'}
        </div>
      ) : (
        <ol className="divide-y divide-[var(--kb-border-subtle)]" aria-label="Chronological match events">
          {visibleEvents.map((ev) => {
            const meta = KIND_LABELS[ev.kind];
            return (
              <li
                key={ev.id}
                className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5 text-sm hover:bg-[var(--kb-surface-2)] transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-[var(--kb-text-muted)] tabular-nums">
                      Inn {ev.innings} · {ev.displayOver}
                    </span>
                    <span aria-hidden="true" className="text-[var(--kb-text-subtle)]">
                      ·
                    </span>
                    <span className={`font-semibold uppercase tracking-wide ${meta.colorClass}`}>
                      {meta.label}
                    </span>
                  </div>
                  <div className="font-medium text-[var(--kb-text)]">{ev.title}</div>
                  <div className="text-xs text-[var(--kb-text-muted)]">{ev.detail}</div>
                </div>
                <div className="font-mono text-xs font-medium text-[var(--kb-text-body)] tabular-nums whitespace-nowrap shrink-0">
                  {ev.scoreSnapshot}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
