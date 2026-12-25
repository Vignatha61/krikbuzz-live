import {
  calculateBattingStrikeRate,
  calculateBoundaryPercentage,
  calculateBowlingEconomy,
} from '../shared/matchAnalytics.ts';
import type { MatchDetailDTO } from '../shared/types.ts';
import { InningsSummarySection } from './InningsSummarySection.tsx';
import { TeamBadge } from './TeamBadge.tsx';

interface ScorecardPanelProps {
  match: MatchDetailDTO;
}

export function ScorecardPanel({ match }: ScorecardPanelProps) {
  const battingLogo = match.battingTeam === match.teamA ? match.teamAImg : match.teamBImg;
  const bowlingLogo = match.bowlingTeam === match.teamA ? match.teamAImg : match.teamBImg;
  const squad = match.squad ?? [];
  const teamASquad = squad.filter((p) => p.team === match.teamA);
  const teamBSquad = squad.filter((p) => p.team === match.teamB);

  return (
    <div className="space-y-6">
      <section
        aria-label="Batting scorecard"
        className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
      >
        <div className="flex items-baseline justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--kb-text)]">
            <TeamBadge team={match.battingTeam} logoUrl={battingLogo} size="xs" />
            {match.battingTeam} Batting
          </h2>
          <span className="font-mono text-xs text-[var(--kb-text-muted)] tabular-nums">
            {match.totalRuns}/{match.wickets} ({match.overs} ov)
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--kb-divider)] text-xs text-[var(--kb-text-muted)]">
                <th className="py-2.5 pl-5 pr-3 font-medium">Batter</th>
                <th className="py-2.5 px-3 text-right font-medium">R</th>
                <th className="py-2.5 px-3 text-right font-medium">B</th>
                <th className="py-2.5 px-3 text-right font-medium">4s</th>
                <th className="py-2.5 px-3 text-right font-medium">6s</th>
                <th className="py-2.5 px-3 text-right font-medium">SR</th>
                <th
                  className="py-2.5 pl-3 pr-5 text-right font-medium"
                  title="Percentage of runs scored via fours and sixes"
                >
                  Bdry %
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--kb-border-subtle)]">
              {match.battingCard.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-6 text-center text-sm text-[var(--kb-text-subtle)]"
                  >
                    No batting entries yet for this innings.
                  </td>
                </tr>
              ) : (
                match.battingCard.map((row) => {
                  const safeSr =
                    row.ballsFaced > 0
                      ? calculateBattingStrikeRate(row.runs, row.ballsFaced)
                      : '0.0';
                  const boundaryPct = calculateBoundaryPercentage(row.fours, row.sixes, row.runs);
                  return (
                    <tr
                      key={row.playerId}
                      className={
                        row.isAtCrease
                          ? 'bg-[var(--kb-accent-soft)]'
                          : 'hover:bg-[var(--kb-surface-2)]'
                      }
                    >
                      <td className="py-2.5 pl-5 pr-3">
                        <div className="font-medium text-[var(--kb-text)]">
                          {row.playerName}
                          {row.isOnStrike && (
                            <span className="ml-1 text-[var(--kb-accent-text)]" aria-label="On strike">
                              *
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--kb-text-subtle)]">
                          {row.isOut
                            ? row.dismissalText ?? 'out'
                            : row.isAtCrease
                              ? 'not out'
                              : 'yet to bat'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-[var(--kb-text)] tabular-nums">
                        {row.runs}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-body)] tabular-nums">
                        {row.ballsFaced}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-muted)] tabular-nums">
                        {row.fours}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-muted)] tabular-nums">
                        {row.sixes}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-body)] tabular-nums">
                        {safeSr}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[var(--kb-text-muted)] tabular-nums">
                        {boundaryPct}%
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section
        aria-label="Bowling scorecard"
        className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
      >
        <div className="flex items-baseline justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--kb-text)]">
            <TeamBadge team={match.bowlingTeam} logoUrl={bowlingLogo} size="xs" />
            {match.bowlingTeam} Bowling
          </h2>
          <span className="text-xs text-[var(--kb-text-muted)]">
            Innings {match.currentInnings}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--kb-divider)] text-xs text-[var(--kb-text-muted)]">
                <th className="py-2.5 pl-5 pr-3 font-medium">Bowler</th>
                <th className="py-2.5 px-3 text-right font-medium">O</th>
                <th className="py-2.5 px-3 text-right font-medium">M</th>
                <th className="py-2.5 px-3 text-right font-medium">R</th>
                <th className="py-2.5 px-3 text-right font-medium">W</th>
                <th className="py-2.5 pl-3 pr-5 text-right font-medium">Econ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--kb-border-subtle)]">
              {match.bowlingCard.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-5 py-6 text-center text-sm text-[var(--kb-text-subtle)]"
                  >
                    No bowling figures recorded yet.
                  </td>
                </tr>
              ) : (
                match.bowlingCard.map((row) => {
                  const safeEcon =
                    row.ballsBowled > 0
                      ? calculateBowlingEconomy(row.runsConceded, row.ballsBowled)
                      : '0.00';
                  return (
                    <tr
                      key={row.playerId}
                      className={
                        row.isCurrentBowler
                          ? 'bg-[var(--kb-turf-soft)]'
                          : 'hover:bg-[var(--kb-surface-2)]'
                      }
                    >
                      <td className="py-2.5 pl-5 pr-3">
                        <div className="font-medium text-[var(--kb-text)]">
                          {row.playerName}
                          {row.isCurrentBowler && (
                            <span className="ml-1.5 text-xs font-medium text-[var(--kb-turf-text)]">
                              bowling
                            </span>
                          )}
                        </div>
                        {(row.wides > 0 || row.noBalls > 0) && (
                          <div className="text-xs text-[var(--kb-text-subtle)] tabular-nums">
                            {row.wides} wd · {row.noBalls} nb
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-body)] tabular-nums">
                        {row.overs}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-muted)] tabular-nums">
                        {row.maidens}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--kb-text-body)] tabular-nums">
                        {row.runsConceded}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-[var(--kb-turf-text)] tabular-nums">
                        {row.wicketsTaken}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[var(--kb-text-body)] tabular-nums">
                        {safeEcon}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <InningsSummarySection summaries={match.inningsSummaries} />

      {squad.length > 0 && (
        <section className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5">
          <h2 className="text-base font-semibold text-[var(--kb-text)]">Match Squads</h2>
          <div className="mt-4 grid gap-5 md:grid-cols-2">
            {[
              { team: match.teamA, short: match.teamAShort, img: match.teamAImg, players: teamASquad },
              { team: match.teamB, short: match.teamBShort, img: match.teamBImg, players: teamBSquad },
            ].map((group) => (
              <div key={group.team} className="space-y-2.5">
                <h3 className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--kb-text)]">
                  <TeamBadge team={group.team} shortName={group.short} logoUrl={group.img} size="xs" />
                  {group.team} ({group.players.length})
                </h3>
                <ul className="divide-y divide-[var(--kb-border-subtle)] rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)]">
                  {group.players.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                      <span className="font-medium text-[var(--kb-text)]">{p.name}</span>
                      <span className="text-[var(--kb-text-muted)] capitalize">
                        {p.role}
                        {p.battingStyle ? ` · ${p.battingStyle}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
