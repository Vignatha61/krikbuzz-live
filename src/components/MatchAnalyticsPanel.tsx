import { useMemo } from 'react';
import {
  calculatePartnership,
  calculateProjectedScore,
  formatCurrentRunRate,
  formatOversFromBalls,
  formatRequiredRunRate,
} from '../shared/matchAnalytics.ts';
import type { BallDTO, MatchDetailDTO } from '../shared/types.ts';

interface MatchAnalyticsPanelProps {
  match: MatchDetailDTO | null;
  balls: BallDTO[];
  loading?: boolean;
}

export function MatchAnalyticsPanel({
  match,
  balls,
  loading = false,
}: MatchAnalyticsPanelProps) {
  const analytics = useMemo(() => {
    if (!match) return null;
    const isSimulated = match.provider !== 'cricapi';
    const currentRunRate = formatCurrentRunRate(match.totalRuns, match.legalBalls);
    const requiredRunRate = formatRequiredRunRate(
      match.target,
      match.totalRuns,
      match.legalBalls,
      match.oversPerInnings,
    );
    const projectedScore = calculateProjectedScore({
      runs: match.totalRuns,
      legalBalls: match.legalBalls,
      oversPerInnings: match.oversPerInnings,
      status: match.status,
      currentInnings: match.currentInnings,
      target: match.target,
    });
    const hasBallFeed = balls.some(
      (b) => b.cycleNumber === match.cycleNumber && b.innings === match.currentInnings,
    );
    const partnership = hasBallFeed
      ? calculatePartnership(balls, {
          cycleNumber: match.cycleNumber,
          currentInnings: match.currentInnings,
        })
      : null;

    const remainingBalls = Math.max(0, match.oversPerInnings * 6 - match.legalBalls);
    const runsNeeded = match.target !== null ? Math.max(0, match.target - match.totalRuns) : null;

    return {
      isSimulated,
      currentRunRate,
      requiredRunRate,
      projectedScore,
      partnership,
      remainingBalls,
      runsNeeded,
      oversDisplay: formatOversFromBalls(match.legalBalls),
    };
  }, [match, balls]);

  if (loading && !match) {
    return (
      <section
        aria-label="Live match analytics"
        aria-busy="true"
        className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-4 sm:p-5"
      >
        <div className="h-4 w-40 animate-pulse rounded bg-[var(--kb-surface-hover)]" />
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-16 animate-pulse rounded-lg bg-[var(--kb-surface-2)]"
            />
          ))}
        </div>
      </section>
    );
  }

  if (!match || !analytics) {
    return null;
  }

  const isUpcoming = match.status === 'upcoming';
  const isCompleted = match.status === 'completed';

  return (
    <section
      aria-labelledby="live-analytics-heading"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--kb-divider)] pb-3">
        <h2
          id="live-analytics-heading"
          className="text-base font-semibold text-[var(--kb-text)]"
        >
          Live Match Analytics
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--kb-text-muted)]">
          <span>{analytics.isSimulated ? 'Simulated match data' : 'Official match feed'}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            Innings {match.currentInnings} · {analytics.oversDisplay}/{match.oversPerInnings} ov
          </span>
        </div>
      </div>

      {isUpcoming ? (
        <div className="mt-3 rounded-lg border border-dashed border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] px-4 py-4 text-sm text-[var(--kb-text-muted)]">
          Live run rates, projected total, and partnership analytics begin once the first delivery is bowled.
        </div>
      ) : (
        <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-3.5">
            <dt className="text-xs font-medium text-[var(--kb-text-muted)]">Current Run Rate</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-[var(--kb-text)] tabular-nums">
              {analytics.currentRunRate}
            </dd>
            <dd className="mt-0.5 text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
              {match.totalRuns} runs in {analytics.oversDisplay} ov
            </dd>
          </div>

          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-3.5">
            <dt className="text-xs font-medium text-[var(--kb-text-muted)]">Required Run Rate</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-[var(--kb-turf-text)] tabular-nums">
              {analytics.requiredRunRate !== null ? analytics.requiredRunRate : '—'}
            </dd>
            <dd className="mt-0.5 text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
              {match.target === null
                ? '1st innings · setting target'
                : analytics.runsNeeded === 0
                  ? 'Target reached'
                  : analytics.remainingBalls === 0
                    ? `Ended ${analytics.runsNeeded} short`
                    : `Need ${analytics.runsNeeded} off ${analytics.remainingBalls} balls`}
            </dd>
          </div>

          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-3.5">
            <dt className="text-xs font-medium text-[var(--kb-text-muted)]">Projected Score</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-[var(--kb-accent-text)] tabular-nums">
              {isCompleted
                ? `${match.totalRuns}/${match.wickets}`
                : analytics.projectedScore !== null
                  ? analytics.projectedScore
                  : '—'}
            </dd>
            <dd className="mt-0.5 text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
              {isCompleted
                ? 'Final innings total'
                : analytics.projectedScore !== null
                  ? `At ${analytics.currentRunRate} RPO (${match.oversPerInnings} ov)`
                  : match.currentInnings === 2 && analytics.runsNeeded === 0
                    ? 'Chase completed'
                    : 'Awaiting first legal ball'}
            </dd>
          </div>

          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] p-3.5">
            <dt className="text-xs font-medium text-[var(--kb-text-muted)]">Partnership</dt>
            <dd className="mt-1 font-mono text-xl font-semibold text-[var(--kb-text)] tabular-nums">
              {analytics.partnership
                ? `${analytics.partnership.runs} (${analytics.partnership.balls})`
                : '—'}
            </dd>
            <dd className="mt-0.5 truncate text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
              {analytics.partnership
                ? analytics.partnership.batters.length > 0
                  ? `${analytics.partnership.batters
                      .slice(0, 2)
                      .map((b) => `${b.batterName.split(' ').slice(-1)[0]} ${b.runs}(${b.balls})`)
                      .join(' · ')}`
                  : `RR ${analytics.partnership.runRate} · unbroken`
                : match.provider === 'cricapi'
                  ? 'Ball feed unavailable on tier'
                  : 'Awaiting deliveries'}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
