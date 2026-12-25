import type { BallDTO } from '../shared/types.ts';
import { DeliveryChip } from './DeliveryChip.tsx';

interface CommentaryFeedProps {
  balls: BallDTO[];
  loading: boolean;
}

export function CommentaryFeed({ balls, loading }: CommentaryFeedProps) {
  if (loading) {
    return (
      <section className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 space-y-4">
        <div className="h-5 w-44 rounded bg-[var(--kb-surface-hover)] animate-pulse" />
        {[0, 1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="flex items-start gap-3 border-t border-[var(--kb-divider)] pt-4 animate-pulse"
          >
            <div className="h-8 w-9 rounded-md bg-[var(--kb-surface-hover)] shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-4 w-48 rounded bg-[var(--kb-surface-hover)]" />
              <div className="h-3.5 w-full rounded bg-[var(--kb-surface-2)]" />
            </div>
          </div>
        ))}
      </section>
    );
  }

  return (
    <section
      aria-label="Ball by ball commentary"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
        <h2 className="text-base font-semibold text-[var(--kb-text)]">Ball-by-ball commentary</h2>
        <span className="font-mono text-xs text-[var(--kb-text-muted)] tabular-nums">
          {balls.length} deliveries
        </span>
      </div>

      {balls.length === 0 ? (
        <div className="px-5 py-12 text-center text-sm text-[var(--kb-text-muted)]">
          Waiting for the next delivery to be bowled.
        </div>
      ) : (
        <ul className="divide-y divide-[var(--kb-border-subtle)]">
          {balls.map((ball) => (
            <li
              key={ball.seq}
              className="flex items-start gap-3.5 px-5 py-4 hover:bg-[var(--kb-surface-2)] transition-colors"
            >
              <div className="flex w-12 shrink-0 flex-col items-center gap-1.5">
                <span className="font-mono text-xs font-medium text-[var(--kb-text-muted)] tabular-nums">
                  {ball.displayOver}
                </span>
                <DeliveryChip chip={ball.chip} size="sm" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-semibold text-[var(--kb-text)]">
                    {ball.bowlerName} to {ball.batterName}
                  </span>
                  <span className="text-xs text-[var(--kb-text-subtle)] tabular-nums">
                    {ball.runsTotal} run{ball.runsTotal === 1 ? '' : 's'}
                    {ball.extraType ? ` · ${ball.extraType}` : ''}
                    {' · '}
                    {ball.scoreAfter}/{ball.wicketsAfter}
                  </span>
                </div>
                <p className="mt-1 text-sm leading-relaxed text-[var(--kb-text-body)]">
                  {ball.aiCommentary ?? ball.commentary}
                </p>
                {ball.aiCommentary && (
                  <p className="mt-1 text-xs text-[var(--kb-text-subtle)]">
                    Live commentary · Ball #{ball.seq}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
