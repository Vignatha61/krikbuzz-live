import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, CheckCircle2 } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { computePredictionSummary } from '../shared/matchAnalytics.ts';
import {
  PREDICTION_BUCKETS,
  type MatchDetailDTO,
  type PredictionBucket,
  type PredictionDTO,
  type PublicUser,
} from '../shared/types.ts';

type HistoryFilter = 'all' | 'scored' | 'pending';

interface PredictionPanelProps {
  match: MatchDetailDTO;
  user: PublicUser | null;
  predictions: PredictionDTO[];
  loading?: boolean;
  compact?: boolean;
  onOpenAuth: () => void;
  onPredictionSaved: (prediction: PredictionDTO) => void;
}

const BUCKET_META: Record<PredictionBucket, { label: string; desc: string }> = {
  '0-5': { label: '0–5 runs', desc: 'Quiet over or wicket' },
  '6-10': { label: '6–10 runs', desc: 'Steady T20 scoring' },
  '11+': { label: '11+ runs', desc: 'Big boundary over' },
};

export function PredictionPanel({
  match,
  user,
  predictions,
  loading = false,
  compact = false,
  onOpenAuth,
  onPredictionSaved,
}: PredictionPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const targetOver = match.nextPredictableOver;
  const targetKey = `${match.id}:${match.cycleNumber}:${match.currentInnings}:${targetOver}`;
  const activeTargetKeyRef = useRef(targetKey);
  activeTargetKeyRef.current = targetKey;

  const [feedback, setFeedback] = useState<{
    kind: 'error' | 'success';
    text: string;
    targetKey: string;
  } | null>(null);

  useEffect(() => {
    setFeedback((prev) => (prev && prev.targetKey === targetKey ? prev : null));
  }, [targetKey]);

  const isCompleted = match.status === 'completed';
  const overAvailable = !isCompleted && targetOver <= match.oversPerInnings;
  const existingForTarget = predictions.find(
    (p) =>
      p.cycleNumber === match.cycleNumber &&
      p.innings === match.currentInnings &&
      p.over === targetOver,
  );
  const visibleFeedback = feedback && feedback.targetKey === targetKey ? feedback : null;

  const summary = useMemo(() => computePredictionSummary(predictions), [predictions]);

  const filteredPredictions = useMemo(() => {
    if (historyFilter === 'all') return predictions;
    return predictions.filter((p) => p.status === historyFilter);
  }, [predictions, historyFilter]);

  const handleSubmit = async () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    const submittedMatchId = match.id;
    const submittedCycle = match.cycleNumber;
    const submittedInnings = match.currentInnings;
    const submittedOver = targetOver;
    const submittedTargetKey = `${submittedMatchId}:${submittedCycle}:${submittedInnings}:${submittedOver}`;

    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await api.submitPrediction(submittedMatchId, {
        innings: submittedInnings,
        over: submittedOver,
        bucket: selectedBucket,
      });
      onPredictionSaved(res.prediction);
      const responseTargetKey = `${res.prediction.matchId}:${res.prediction.cycleNumber}:${res.prediction.innings}:${res.prediction.over}`;
      if (
        activeTargetKeyRef.current === submittedTargetKey &&
        responseTargetKey === submittedTargetKey
      ) {
        setFeedback({
          kind: 'success',
          text: `Locked in ${res.prediction.bucket} runs for Innings ${res.prediction.innings}, Over ${res.prediction.over}.`,
          targetKey: responseTargetKey,
        });
      }
    } catch (err) {
      if (activeTargetKeyRef.current === submittedTargetKey) {
        setFeedback({
          kind: 'error',
          text: err instanceof ApiError ? err.message : 'Unable to save prediction.',
          targetKey: submittedTargetKey,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--kb-text)]">Predict the next over</h2>
          <span className="font-mono text-xs font-medium text-[var(--kb-accent-text)] tabular-nums">
            {isCompleted ? 'Match completed' : `Innings ${match.currentInnings} · Over ${targetOver}`}
          </span>
        </div>

        <p className="mt-1.5 text-xs text-[var(--kb-text-muted)]">
          Exact bucket earns 10 pts · Adjacent earns 3 pts · Locks as soon as Over {targetOver} begins.
        </p>

        {!overAvailable ? (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] px-3.5 py-3 text-sm text-[var(--kb-text-body)]">
            <Lock className="h-4 w-4 text-[var(--kb-amber-text)] shrink-0" aria-hidden="true" />
            <span>
              {isCompleted
                ? 'This match has finished. Prediction submissions are closed.'
                : 'Final over of this innings is underway. Next window opens at the start of the next innings.'}
            </span>
          </div>
        ) : existingForTarget ? (
          <div className="mt-4 flex items-center gap-2.5 rounded-lg border border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] px-3.5 py-3 text-sm text-[var(--kb-success-text)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Prediction locked for Over {targetOver}:{' '}
              <strong className="font-mono">{existingForTarget.bucket} runs</strong>.
            </span>
          </div>
        ) : (
          <>
            <div
              className={`mt-4 grid gap-2.5 ${compact ? 'grid-cols-3' : 'grid-cols-1 sm:grid-cols-3'}`}
            >
              {PREDICTION_BUCKETS.map((bucket) => {
                const active = selectedBucket === bucket;
                return (
                  <button
                    key={bucket}
                    type="button"
                    onClick={() => setSelectedBucket(bucket)}
                    aria-pressed={active}
                    className={`min-h-[52px] rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-[var(--kb-accent)] bg-[var(--kb-accent-soft)] text-[var(--kb-text)]'
                        : 'border-[var(--kb-border)] bg-[var(--kb-surface-2)] text-[var(--kb-text-body)] hover:bg-[var(--kb-surface-hover)]'
                    }`}
                  >
                    <div className="font-mono text-sm font-semibold tabular-nums">
                      {BUCKET_META[bucket].label}
                    </div>
                    {!compact && (
                      <div className="mt-0.5 text-xs text-[var(--kb-text-muted)]">
                        {BUCKET_META[bucket].desc}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting}
              className="mt-4 min-h-[44px] w-full rounded-lg bg-[var(--kb-accent)] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[var(--kb-accent-hover)] disabled:opacity-60 transition-colors"
            >
              {!user
                ? 'Sign in to submit prediction'
                : submitting
                  ? 'Saving prediction...'
                  : `Submit ${selectedBucket} for Over ${targetOver}`}
            </button>
          </>
        )}

        {visibleFeedback && (
          <div
            role="status"
            className={`mt-3 rounded-lg border px-3.5 py-2.5 text-sm ${
              visibleFeedback.kind === 'error'
                ? 'border-[var(--kb-error-border)] bg-[var(--kb-error-bg)] text-[var(--kb-error-text)]'
                : 'border-[var(--kb-success-border)] bg-[var(--kb-success-bg)] text-[var(--kb-success-text)]'
            }`}
          >
            {visibleFeedback.text}
          </div>
        )}
      </section>

      {!compact && (
        <section
          aria-labelledby="prediction-history-heading"
          className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
            <div>
              <h2
                id="prediction-history-heading"
                className="text-base font-semibold text-[var(--kb-text)]"
              >
                Your prediction history
              </h2>
              <p className="mt-0.5 text-xs text-[var(--kb-text-muted)] tabular-nums">
                {summary.totalPredictions} total · {summary.scoredCount} scored · {summary.pendingCount} pending
              </p>
            </div>

            {user && predictions.length > 0 && (
              <div
                role="group"
                aria-label="Filter prediction history"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
              >
                {(
                  [
                    { key: 'all', label: `All (${summary.totalPredictions})` },
                    { key: 'scored', label: `Scored (${summary.scoredCount})` },
                    { key: 'pending', label: `Pending (${summary.pendingCount})` },
                  ] as const
                ).map((item) => {
                  const active = historyFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setHistoryFilter(item.key)}
                      aria-pressed={active}
                      className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
            )}
          </div>

          {user && !loading && predictions.length > 0 && (
            <dl
              aria-label="Personal prediction performance summary"
              className="grid grid-cols-2 gap-3 border-b border-[var(--kb-divider)] bg-[var(--kb-surface-2)] px-5 py-4 sm:grid-cols-4"
            >
              <div>
                <dt className="text-[11px] font-medium text-[var(--kb-text-muted)]">Earned Points</dt>
                <dd className="mt-0.5 font-mono text-lg font-semibold text-[var(--kb-turf-text)] tabular-nums">
                  {summary.totalPoints}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-[var(--kb-text-muted)]">Exact Accuracy</dt>
                <dd className="mt-0.5 font-mono text-lg font-semibold text-[var(--kb-text)] tabular-nums">
                  {summary.exactAccuracyPct}%
                </dd>
                <dd className="text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
                  {summary.exactHits} exact (10 pts)
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-[var(--kb-text-muted)]">Scoring Accuracy</dt>
                <dd className="mt-0.5 font-mono text-lg font-semibold text-[var(--kb-accent-text)] tabular-nums">
                  {summary.scoringAccuracyPct}%
                </dd>
                <dd className="text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
                  {summary.adjacentHits} adjacent (3 pts)
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-[var(--kb-text-muted)]">Avg / Scored</dt>
                <dd className="mt-0.5 font-mono text-lg font-semibold text-[var(--kb-text)] tabular-nums">
                  {summary.averagePoints} pts
                </dd>
              </div>
            </dl>
          )}

          {!user ? (
            <div className="px-5 py-8 text-center text-sm text-[var(--kb-text-muted)]">
              Sign in to track your over-by-over picks, exact &amp; adjacent accuracy, and points.
            </div>
          ) : loading ? (
            <div className="space-y-3 p-5" aria-busy="true" aria-label="Loading prediction history">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="h-12 animate-pulse rounded-lg bg-[var(--kb-surface-2)]" />
              ))}
            </div>
          ) : filteredPredictions.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-[var(--kb-text-muted)]">
              {predictions.length === 0
                ? `No predictions submitted yet. Pick a bucket for Over ${targetOver} above.`
                : `No ${historyFilter} predictions recorded for this match yet.`}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--kb-border-subtle)]">
              {filteredPredictions.map((pred) => {
                const outcomeLabel =
                  pred.status === 'pending'
                    ? 'Pending'
                    : pred.points === 10
                      ? 'Exact'
                      : pred.points === 3
                        ? 'Adjacent'
                        : 'Missed';
                return (
                  <li
                    key={pred.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm"
                  >
                    <div>
                      <div className="font-medium text-[var(--kb-text)] tabular-nums">
                        Cycle {pred.cycleNumber} · Innings {pred.innings} · Over {pred.over}
                      </div>
                      <div className="text-xs text-[var(--kb-text-muted)] tabular-nums">
                        Pick:{' '}
                        <span className="font-mono text-[var(--kb-text-body)]">{pred.bucket}</span>
                        {pred.status === 'scored' && pred.actualRuns !== null && (
                          <>
                            {' '}
                            · Actual:{' '}
                            <span className="font-mono text-[var(--kb-text-body)]">
                              {pred.actualRuns} runs
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="text-right font-mono text-sm font-semibold tabular-nums">
                      {pred.status === 'pending' ? (
                        <span className="text-[var(--kb-amber-text)]">Pending</span>
                      ) : (
                        <span
                          className={
                            pred.points === 10
                              ? 'text-[var(--kb-turf-text)]'
                              : pred.points === 3
                                ? 'text-[var(--kb-accent-text)]'
                                : 'text-[var(--kb-text-muted)]'
                          }
                        >
                          {outcomeLabel} · +{pred.points ?? 0} pts
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
