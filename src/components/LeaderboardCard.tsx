import type { LeaderboardEntryDTO } from '../shared/types.ts';

interface LeaderboardCardProps {
  entries: LeaderboardEntryDTO[];
  currentUserId?: string;
}

export function LeaderboardCard({ entries, currentUserId }: LeaderboardCardProps) {
  return (
    <section
      aria-label="Prediction leaderboard"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
        <h2 className="text-base font-semibold text-[var(--kb-text)]">Leaderboard</h2>
        <span className="text-xs text-[var(--kb-text-muted)]">Live points</span>
      </div>

      {entries.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-[var(--kb-text-muted)]">
          Leaderboard populates once fans submit predictions.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--kb-divider)] text-xs text-[var(--kb-text-muted)]">
                <th className="py-2 pl-5 pr-2 font-medium">#</th>
                <th className="py-2 px-2 font-medium">Fan</th>
                <th className="py-2 px-2 text-right font-medium">Picks</th>
                <th className="py-2 pl-2 pr-5 text-right font-medium">Pts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--kb-border-subtle)]">
              {entries.slice(0, 10).map((entry) => {
                const isMe = entry.userId === currentUserId;
                return (
                  <tr
                    key={entry.userId}
                    className={
                      isMe ? 'bg-[var(--kb-accent-soft)]' : 'hover:bg-[var(--kb-surface-2)]'
                    }
                  >
                    <td className="py-2.5 pl-5 pr-2 font-mono text-xs text-[var(--kb-text-muted)] tabular-nums">
                      {entry.rank}
                    </td>
                    <td className="py-2.5 px-2">
                      <div className="truncate font-medium text-[var(--kb-text)]">
                        {entry.userName}
                        {isMe && (
                          <span className="ml-1.5 text-xs text-[var(--kb-accent-text)]">(you)</span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--kb-text-subtle)] tabular-nums">
                        {entry.exactHits} exact · {entry.adjacentHits} close
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-[var(--kb-text-body)] tabular-nums">
                      {entry.predictionsCount}
                    </td>
                    <td className="py-2.5 pl-2 pr-5 text-right font-mono font-semibold text-[var(--kb-turf-text)] tabular-nums">
                      {entry.totalPoints}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
