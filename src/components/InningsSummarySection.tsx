import { BarChart3, Sparkles } from 'lucide-react';
import type { InningsSummaryDTO } from '../shared/types.ts';

interface InningsSummarySectionProps {
  summaries: InningsSummaryDTO[];
  loading?: boolean;
  compact?: boolean;
}

export function InningsSummarySection({
  summaries,
  loading = false,
  compact = false,
}: InningsSummarySectionProps) {
  const visibleSummaries = compact ? summaries.slice(0, 1) : summaries;

  return (
    <section
      aria-labelledby="innings-summary-heading"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="innings-summary-heading"
          className="inline-flex items-center gap-2 text-base font-semibold text-[var(--kb-text)]"
        >
          <Sparkles className="h-4 w-4 text-[var(--kb-accent-text)] shrink-0" aria-hidden="true" />
          <span>{compact ? 'Latest Innings Summary' : 'Completed Innings Summaries'}</span>
        </h2>
        {summaries.length > 0 && (
          <span className="text-xs font-medium text-[var(--kb-text-muted)]">
            {summaries.length} {summaries.length === 1 ? 'innings' : 'innings'}
          </span>
        )}
      </div>

      {loading ? (
        <div className="mt-4 space-y-3" aria-busy="true" aria-label="Loading innings summary">
          <div className="h-4 w-2/3 animate-pulse rounded bg-[var(--kb-surface-2)]" />
          <div className="h-3 w-full animate-pulse rounded bg-[var(--kb-surface-2)]" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-[var(--kb-surface-2)]" />
        </div>
      ) : visibleSummaries.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-4 text-sm text-[var(--kb-text-muted)]">
          An innings summary with three verified factual highlights appears automatically once an innings finishes.
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {visibleSummaries.map((summary) => (
            <article
              key={summary.id}
              data-testid={`innings-summary-${summary.innings}`}
              className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-[var(--kb-text)]">
                    {summary.battingTeam} · Innings {summary.innings}
                  </h3>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--kb-text-muted)]">
                    {summary.source === 'gemini' ? (
                      <>
                        <Sparkles className="h-3 w-3 text-[var(--kb-accent-text)]" aria-hidden="true" />
                        <span>AI Summary</span>
                      </>
                    ) : (
                      <>
                        <BarChart3 className="h-3 w-3 text-[var(--kb-turf-text)]" aria-hidden="true" />
                        <span>Stats Summary</span>
                      </>
                    )}
                  </span>
                </div>
                <span className="font-mono text-xs font-medium text-[var(--kb-accent-text)] tabular-nums">
                  {summary.runs}/{summary.wickets} ({summary.overs} ov · RR {summary.runRate})
                </span>
              </div>

              <p className="mt-2 text-sm leading-relaxed text-[var(--kb-text-body)]">
                {summary.summaryText}
              </p>

              <div className="mt-3 border-t border-[var(--kb-border-subtle)] pt-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--kb-text-muted)]">
                  Key Highlights
                </p>
                <ol className="mt-2 space-y-1.5 text-sm text-[var(--kb-text-body)]">
                  {summary.highlights.slice(0, 3).map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--kb-turf-text)] mt-0.5 tabular-nums shrink-0">
                        {idx + 1}.
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
