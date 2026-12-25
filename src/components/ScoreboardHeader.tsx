import { Radio, Play, Calendar, CheckCircle2, WifiOff, AlertTriangle } from 'lucide-react';
import type { MatchDetailDTO, PublicUser } from '../shared/types.ts';
import { formatConnectionStatusLabel, type ConnectionState } from '../lib/realtime.ts';
import { DeliveryChip } from './DeliveryChip.tsx';
import { TeamBadge } from './TeamBadge.tsx';

interface ScoreboardHeaderProps {
  match: MatchDetailDTO | null;
  loading?: boolean;
  connectionState: ConnectionState;
  user: PublicUser | null;
  simulating: boolean;
  onSimulate: () => void;
  offlineBanner?: { offline: boolean; cachedAt: string | null };
  lastUpdatedAt?: string | null;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return 'Start time TBA';
  try {
    return new Date(iso).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Start time TBA';
  }
}

export function ScoreboardHeader({
  match,
  loading = false,
  connectionState,
  user,
  simulating,
  onSimulate,
  offlineBanner,
  lastUpdatedAt,
}: ScoreboardHeaderProps) {
  if (!match) {
    if (!loading) {
      return null;
    }
    return (
      <section className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 md:p-6 animate-pulse">
        <div className="mb-4 h-4 w-56 rounded bg-[var(--kb-surface-hover)]" />
        <div className="mb-3 h-12 w-72 rounded bg-[var(--kb-surface-hover)]" />
        <div className="grid gap-3 md:grid-cols-3">
          <div className="h-12 rounded bg-[var(--kb-surface-2)]" />
          <div className="h-12 rounded bg-[var(--kb-surface-2)]" />
          <div className="h-12 rounded bg-[var(--kb-surface-2)]" />
        </div>
      </section>
    );
  }

  const battingIsA = match.battingTeam === match.teamA;
  const battingShort = battingIsA ? match.teamAShort : match.teamBShort;
  const bowlingShort = battingIsA ? match.teamBShort : match.teamAShort;
  const battingLogo = battingIsA ? match.teamAImg : match.teamBImg;
  const bowlingLogo = battingIsA ? match.teamBImg : match.teamAImg;

  const isUpcoming = match.status === 'upcoming';
  const isCompleted = match.status === 'completed';

  const isOfflineCached = Boolean(offlineBanner?.offline);
  const isUnavailable = !isOfflineCached && connectionState === 'unavailable';
  const isReconnecting =
    !isOfflineCached &&
    (connectionState === 'reconnecting' ||
      connectionState === 'connecting' ||
      connectionState === 'polling');
  const effectiveUpdatedAt = isOfflineCached
    ? (offlineBanner?.cachedAt ?? lastUpdatedAt ?? match.updatedAt)
    : (lastUpdatedAt ?? match.updatedAt);

  const statusLabel = isOfflineCached
    ? formatConnectionStatusLabel(connectionState, true)
    : isUpcoming
      ? 'Upcoming Fixture'
      : isCompleted
        ? 'Match Completed'
        : match.status === 'innings_break'
          ? 'Innings Break'
          : formatConnectionStatusLabel(connectionState, false);

  const statusColor = isOfflineCached || isUnavailable
    ? 'text-[var(--kb-amber-text)]'
    : isUpcoming
      ? 'text-[var(--kb-accent-text)]'
      : isCompleted
        ? 'text-[var(--kb-text-body)]'
        : connectionState === 'live'
          ? 'text-[var(--kb-turf-text)]'
          : 'text-[var(--kb-amber-text)]';

  const showSimulatorControls =
    user?.role === 'admin' && match.provider !== 'cricapi' && !isOfflineCached;

  return (
    <section
      aria-label="Match scoreboard"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 md:p-6"
    >
      {isOfflineCached && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--kb-amber-border)] bg-[var(--kb-amber-bg)] px-3.5 py-2 text-xs font-medium text-[var(--kb-amber-text)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Offline — showing last updated score.</span>
          </span>
          {effectiveUpdatedAt && (
            <span className="font-mono tabular-nums">
              Last updated {formatDateTime(effectiveUpdatedAt)}
            </span>
          )}
        </div>
      )}

      {isUnavailable && !isUpcoming && !isCompleted && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--kb-amber-border)] bg-[var(--kb-amber-bg)] px-3.5 py-2 text-xs font-medium text-[var(--kb-amber-text)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Temporarily unavailable — retrying automatically with backoff.</span>
          </span>
          {effectiveUpdatedAt && (
            <span className="font-mono tabular-nums">
              Last updated {formatDateTime(effectiveUpdatedAt)}
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kb-divider)] pb-3.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--kb-text-muted)]">
          <span className={`inline-flex items-center gap-1.5 font-semibold ${statusColor}`}>
            {isOfflineCached ? (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : isUnavailable ? (
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            ) : isUpcoming ? (
              <Calendar className="h-3.5 w-3.5" />
            ) : isCompleted ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <Radio className="h-3.5 w-3.5" />
            )}
            {statusLabel}
          </span>
          {(isReconnecting || connectionState === 'live') && !isOfflineCached && !isUnavailable && effectiveUpdatedAt && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Last updated {formatDateTime(effectiveUpdatedAt)}
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="text-[var(--kb-text-body)] font-medium">{match.seriesName}</span>
          {match.matchType && (
            <>
              <span aria-hidden="true">·</span>
              <span>{match.matchType.toUpperCase()}</span>
            </>
          )}
          {match.gender === 'women' && (
            <>
              <span aria-hidden="true">·</span>
              <span>Women</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{match.venue}</span>
          {!isUpcoming && (
            <>
              <span aria-hidden="true">·</span>
              <span>Innings {match.currentInnings}</span>
            </>
          )}
        </div>

        {showSimulatorControls && (
          <button
            type="button"
            onClick={onSimulate}
            disabled={simulating}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#16c784] px-3.5 py-1.5 text-xs font-semibold text-[#052318] hover:bg-[#22dc94] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" />
            {simulating ? 'Bowling...' : 'Bowl next ball'}
          </button>
        )}
      </div>

      {isUpcoming ? (
        <div className="mt-5 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3 text-lg md:text-2xl font-bold text-[var(--kb-text)]">
              <span className="inline-flex items-center gap-2.5">
                <TeamBadge
                  team={match.teamA}
                  shortName={match.teamAShort}
                  logoUrl={match.teamAImg}
                  size="md"
                />
                {match.teamA}
              </span>
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-text-subtle)]">
                vs
              </span>
              <span className="inline-flex items-center gap-2.5">
                <TeamBadge
                  team={match.teamB}
                  shortName={match.teamBShort}
                  logoUrl={match.teamBImg}
                  size="md"
                />
                {match.teamB}
              </span>
            </div>
            <p className="text-sm text-[var(--kb-text-muted)]">
              {match.resultText || 'Official live score and Playing XI updates begin once play starts.'}
            </p>
          </div>

          <div className="rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] px-4 py-3 text-right shrink-0">
            <div className="text-xs text-[var(--kb-text-muted)]">Scheduled Start</div>
            <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--kb-text)] tabular-nums">
              {formatDateTime(match.scheduledAt)}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-5 grid gap-5 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-7">
              <div className="flex flex-wrap items-center gap-2.5 text-sm font-medium text-[var(--kb-text-muted)]">
                <span className="inline-flex items-center gap-2 text-base font-semibold text-[var(--kb-text)]">
                  <TeamBadge
                    team={match.battingTeam}
                    shortName={battingShort}
                    logoUrl={battingLogo}
                    size="sm"
                  />
                  {match.battingTeam}
                </span>
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--kb-text-subtle)]">
                  vs
                </span>
                <span className="inline-flex items-center gap-1.5 text-sm text-[var(--kb-text-body)]">
                  <TeamBadge
                    team={match.bowlingTeam}
                    shortName={bowlingShort}
                    logoUrl={bowlingLogo}
                    size="xs"
                  />
                  {match.bowlingTeam}
                </span>
              </div>

              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <div className="font-scoreboard text-5xl md:text-6xl font-bold leading-none tracking-tight text-[var(--kb-text)] tabular-nums">
                  {battingShort} {match.totalRuns}/{match.wickets}
                </div>
                <div className="font-mono text-lg md:text-xl font-medium text-[var(--kb-accent-text)] tabular-nums">
                  ({match.overs} ov)
                </div>
                <div className="text-sm text-[var(--kb-text-muted)] tabular-nums">
                  Run Rate{' '}
                  <span className="font-mono font-semibold text-[var(--kb-text)]">
                    {match.runRate}
                  </span>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--kb-text-muted)]">
                {match.firstInningsRuns !== null && (
                  <span className="tabular-nums">
                    {bowlingShort}: {match.firstInningsRuns}/{match.firstInningsWickets} (
                    {match.firstInningsOvers} ov)
                  </span>
                )}
                {match.target !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Target{' '}
                      <span className="font-mono font-semibold text-[var(--kb-text)]">
                        {match.target}
                      </span>
                    </span>
                  </>
                )}
                {match.requiredRunRate !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      RRR{' '}
                      <span className="font-mono font-semibold text-[var(--kb-turf-text)]">
                        {match.requiredRunRate}
                      </span>
                    </span>
                  </>
                )}
                {match.resultText && (
                  <span className="font-medium text-[var(--kb-turf-text)]">
                    {match.resultText}
                  </span>
                )}
              </div>
            </div>

            {(match.striker || match.nonStriker || match.currentBowler) && (
              <div className="lg:col-span-5 grid gap-2.5 sm:grid-cols-3 lg:grid-cols-1 border-t border-[var(--kb-divider)] pt-4 lg:border-t-0 lg:pt-0 lg:border-l lg:pl-5 text-sm">
                {match.striker && (
                  <div className="flex items-center justify-between gap-3">
                    <div className="truncate font-medium text-[var(--kb-text)]">
                      {match.striker.playerName}
                      <span className="ml-1 text-[var(--kb-accent-text)]" aria-label="On strike">
                        *
                      </span>
                    </div>
                    <div className="font-mono text-xs text-[var(--kb-text-body)] tabular-nums whitespace-nowrap shrink-0">
                      <span className="font-semibold text-[var(--kb-text)]">
                        {match.striker.runs}
                      </span>{' '}
                      ({match.striker.ballsFaced}) · SR {match.striker.strikeRate}
                    </div>
                  </div>
                )}
                {match.nonStriker && (
                  <div className="flex items-center justify-between gap-3">
                    <div className="truncate text-[var(--kb-text-body)]">
                      {match.nonStriker.playerName}
                    </div>
                    <div className="font-mono text-xs text-[var(--kb-text-muted)] tabular-nums whitespace-nowrap shrink-0">
                      <span className="font-semibold text-[var(--kb-text-body)]">
                        {match.nonStriker.runs}
                      </span>{' '}
                      ({match.nonStriker.ballsFaced}) · SR {match.nonStriker.strikeRate}
                    </div>
                  </div>
                )}
                {match.currentBowler && (
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--kb-divider)] pt-2">
                    <div className="truncate text-[var(--kb-text-body)]">
                      Bowling: {match.currentBowler.playerName}
                    </div>
                    <div className="font-mono text-xs font-medium text-[var(--kb-turf-text)] tabular-nums whitespace-nowrap shrink-0">
                      {match.currentBowler.wicketsTaken}/{match.currentBowler.runsConceded} (
                      {match.currentBowler.overs})
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex items-center gap-3 overflow-x-auto border-t border-[var(--kb-divider)] pt-3.5 pb-0.5">
            <span className="text-xs font-medium text-[var(--kb-text-muted)] whitespace-nowrap shrink-0">
              Recent balls
            </span>
            <div className="flex items-center gap-1.5" aria-label="Recent deliveries">
              {match.recentChips.length === 0 ? (
                <span className="text-xs text-[var(--kb-text-subtle)]">
                  {match.provider === 'cricapi'
                    ? 'Live ball-by-ball chips are unavailable on this CricketData tier; check Scorecard for full player statistics.'
                    : 'Waiting for first delivery...'}
                </span>
              ) : (
                match.recentChips.map((chip, idx) => (
                  <DeliveryChip key={`${match.currentSeq}-${idx}-${chip}`} chip={chip} size="sm" />
                ))
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
