import { useMemo, useState, type KeyboardEvent } from 'react';
import { BarChart2, TrendingUp, Activity } from 'lucide-react';
import { computeMatchCharts, type OverChartPoint } from '../shared/matchAnalytics.ts';
import type { BallDTO, MatchDetailDTO } from '../shared/types.ts';

type ChartKind = 'manhattan' | 'worm' | 'runrate';

interface MatchChartsPanelProps {
  match: MatchDetailDTO;
  balls: BallDTO[];
  loading?: boolean;
}

const CHART_TABS: Array<{ key: ChartKind; label: string; icon: typeof BarChart2 }> = [
  { key: 'manhattan', label: 'Manhattan', icon: BarChart2 },
  { key: 'worm', label: 'Worm', icon: TrendingUp },
  { key: 'runrate', label: 'Run Rate', icon: Activity },
];

export function MatchChartsPanel({ match, balls, loading = false }: MatchChartsPanelProps) {
  const [chartKind, setChartKind] = useState<ChartKind>('manhattan');
  const [selectedInnings, setSelectedInnings] = useState<number>(match.currentInnings);
  const [focusedOver, setFocusedOver] = useState<number | null>(null);

  const charts = useMemo(
    () => computeMatchCharts(balls, match.cycleNumber),
    [balls, match.cycleNumber],
  );

  const isSimulated = match.provider !== 'cricapi';

  const effectiveInnings = charts.availableInnings.includes(selectedInnings)
    ? selectedInnings
    : (charts.availableInnings[charts.availableInnings.length - 1] ?? match.currentInnings);

  const activeSeries: OverChartPoint[] =
    effectiveInnings === 1 ? charts.innings1 : charts.innings2;

  const handleChartTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % CHART_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + CHART_TABS.length) % CHART_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = CHART_TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setChartKind(CHART_TABS[nextIdx]!.key);
      setFocusedOver(null);
    }
  };

  if (loading) {
    return (
      <section
        aria-label="Interactive match charts"
        aria-busy="true"
        className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-5 space-y-4"
      >
        <div className="h-5 w-48 animate-pulse rounded bg-[var(--kb-surface-hover)]" />
        <div className="h-56 w-full animate-pulse rounded-lg bg-[var(--kb-surface-2)]" />
      </section>
    );
  }

  const innings1Team =
    match.firstInningsRuns !== null ? match.bowlingTeam : match.battingTeam;
  const innings2Team =
    match.firstInningsRuns !== null ? match.battingTeam : match.bowlingTeam;

  const inspectedOverNumber =
    focusedOver ?? activeSeries[activeSeries.length - 1]?.overNumber ?? null;
  const inspected1 =
    inspectedOverNumber !== null
      ? charts.innings1.find((p) => p.overNumber === inspectedOverNumber) ?? null
      : null;
  const inspected2 =
    inspectedOverNumber !== null
      ? charts.innings2.find((p) => p.overNumber === inspectedOverNumber) ?? null
      : null;

  return (
    <section
      aria-labelledby="match-charts-heading"
      className="rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kb-divider)] px-5 py-3.5">
        <div>
          <h2 id="match-charts-heading" className="text-base font-semibold text-[var(--kb-text)]">
            Match Charts
          </h2>
          <p className="mt-0.5 text-xs text-[var(--kb-text-muted)]">
            {isSimulated
              ? 'Simulated delivery data · Cycle ' + match.cycleNumber
              : 'Official feed telemetry'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {charts.availableInnings.length > 1 && chartKind === 'manhattan' && (
            <div
              role="group"
              aria-label="Select innings for Manhattan chart"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
            >
              {charts.availableInnings.map((inn) => {
                const active = effectiveInnings === inn;
                return (
                  <button
                    key={inn}
                    type="button"
                    onClick={() => {
                      setSelectedInnings(inn);
                      setFocusedOver(null);
                    }}
                    aria-pressed={active}
                    className={`min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                        : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                    }`}
                  >
                    Inn {inn}
                  </button>
                );
              })}
            </div>
          )}

          <div
            role="tablist"
            aria-label="Chart views"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface-2)] p-1"
          >
            {CHART_TABS.map(({ key, label, icon: Icon }, idx) => {
              const active = chartKind === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setChartKind(key);
                    setFocusedOver(null);
                  }}
                  onKeyDown={(e) => handleChartTabKeyDown(e, idx)}
                  className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[var(--kb-surface)] text-[var(--kb-text)] shadow-sm'
                      : 'text-[var(--kb-text-muted)] hover:text-[var(--kb-text)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {!charts.hasData ? (
        <div className="px-5 py-10 text-center text-sm text-[var(--kb-text-muted)]">
          {match.provider === 'cricapi'
            ? 'Ball-by-ball delivery telemetry is unavailable on this CricketData tier. Over charts are never fabricated from summary totals.'
            : 'No deliveries recorded yet for this cycle. Over charts update automatically as balls are bowled.'}
        </div>
      ) : (
        <div className="p-5 space-y-4">
          {chartKind === 'manhattan' && (
            <ManhattanChart
              series={activeSeries}
              inningsNumber={effectiveInnings}
              teamName={effectiveInnings === 1 ? innings1Team : innings2Team}
              focusedOver={inspectedOverNumber}
              onFocusOver={setFocusedOver}
            />
          )}

          {chartKind === 'worm' && (
            <ComparisonLineChart
              mode="worm"
              innings1={charts.innings1}
              innings2={charts.innings2}
              team1Label={`Innings 1 · ${innings1Team}`}
              team2Label={`Innings 2 · ${innings2Team}`}
              focusedOver={inspectedOverNumber}
              onFocusOver={setFocusedOver}
            />
          )}

          {chartKind === 'runrate' && (
            <ComparisonLineChart
              mode="runrate"
              innings1={charts.innings1}
              innings2={charts.innings2}
              team1Label={`Innings 1 · ${innings1Team}`}
              team2Label={`Innings 2 · ${innings2Team}`}
              focusedOver={inspectedOverNumber}
              onFocusOver={setFocusedOver}
            />
          )}

          {inspectedOverNumber !== null && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--kb-border-subtle)] bg-[var(--kb-surface-2)] px-4 py-2.5 text-xs text-[var(--kb-text-body)] tabular-nums"
            >
              <span className="font-semibold text-[var(--kb-text)]">
                Over {inspectedOverNumber}
                {(chartKind === 'manhattan'
                  ? (effectiveInnings === 1 ? inspected1 : inspected2)?.isPartialOver
                  : inspected1?.isPartialOver || inspected2?.isPartialOver)
                  ? ' (in progress / partial)'
                  : ''}
              </span>

              <div className="flex flex-wrap items-center gap-3">
                {chartKind === 'manhattan' &&
                  (() => {
                    const pt = effectiveInnings === 1 ? inspected1 : inspected2;
                    if (!pt) return null;
                    return (
                      <span>
                        <strong className="font-mono text-[var(--kb-text)]">{pt.runs} runs</strong>
                        {' · '}
                        {pt.wickets} wkt{pt.wickets === 1 ? '' : 's'}
                        {' · '}
                        {pt.fours}x4, {pt.sixes}x6
                        {pt.extras > 0 ? ` · ${pt.extras} ext` : ''}
                        {' · '}
                        {pt.legalBalls}/6 balls
                      </span>
                    );
                  })()}

                {chartKind !== 'manhattan' && (
                  <>
                    {inspected1 && (
                      <span>
                        <span className="font-medium text-[var(--kb-accent-text)]">Inn 1:</span>{' '}
                        {chartKind === 'worm'
                          ? `${inspected1.cumulativeRuns}/${inspected1.cumulativeWickets}`
                          : `${inspected1.runRateAtOver.toFixed(2)} RPO`}
                      </span>
                    )}
                    {inspected2 && (
                      <span>
                        <span className="font-medium text-[var(--kb-turf-text)]">Inn 2:</span>{' '}
                        {chartKind === 'worm'
                          ? `${inspected2.cumulativeRuns}/${inspected2.cumulativeWickets}`
                          : `${inspected2.runRateAtOver.toFixed(2)} RPO`}
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ManhattanChart({
  series,
  inningsNumber,
  teamName,
  focusedOver,
  onFocusOver,
}: {
  series: OverChartPoint[];
  inningsNumber: number;
  teamName: string;
  focusedOver: number | null;
  onFocusOver: (over: number) => void;
}) {
  const maxRuns = Math.max(12, ...series.map((p) => p.runs));
  const width = 640;
  const height = 220;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 20;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / Math.max(1, series.length);
  const barW = Math.min(28, Math.max(10, slotW * 0.64));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--kb-text-muted)]">
        <span>
          Runs per over · Innings {inningsNumber} ({teamName})
        </span>
        <span>Bar height = runs · Top badge = wickets</span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Manhattan bar chart of runs per over for ${teamName} innings ${inningsNumber}`}
          className="h-56 w-full min-w-[360px]"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = Math.round(maxRuns * frac);
            const y = padTop + plotH * (1 - frac);
            return (
              <g key={frac}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke="var(--kb-divider)"
                  strokeDasharray={frac === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--kb-text-muted)"
                  className="font-mono"
                >
                  {val}
                </text>
              </g>
            );
          })}

          {series.map((pt, idx) => {
            const barH = Math.max(2, (pt.runs / maxRuns) * plotH);
            const x = padLeft + idx * slotW + (slotW - barW) / 2;
            const y = padTop + plotH - barH;
            const isSelected = focusedOver === pt.overNumber;
            const fillColor =
              pt.wickets > 0
                ? 'var(--kb-amber-text)'
                : isSelected
                  ? 'var(--kb-accent-hover)'
                  : 'var(--kb-accent)';

            return (
              <g
                key={pt.overNumber}
                tabIndex={0}
                role="button"
                aria-label={`Over ${pt.overNumber}: ${pt.runs} runs, ${pt.wickets} wickets${pt.isPartialOver ? ', incomplete over' : ''}`}
                onMouseEnter={() => onFocusOver(pt.overNumber)}
                onFocus={() => onFocusOver(pt.overNumber)}
                onClick={() => onFocusOver(pt.overNumber)}
                className="cursor-pointer outline-none"
              >
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={3}
                  fill={fillColor}
                  opacity={pt.isPartialOver ? 0.72 : 0.95}
                  stroke={isSelected ? 'var(--kb-text)' : 'none'}
                  strokeWidth={isSelected ? 1.5 : 0}
                />
                {pt.wickets > 0 && (
                  <text
                    x={x + barW / 2}
                    y={Math.max(12, y - 5)}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="var(--kb-error-text)"
                    className="font-mono"
                  >
                    {pt.wickets}W
                  </text>
                )}
                <text
                  x={x + barW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize="10"
                  fill={isSelected ? 'var(--kb-text)' : 'var(--kb-text-muted)'}
                  fontWeight={isSelected ? '700' : '400'}
                  className="font-mono"
                >
                  {pt.overNumber}
                  {pt.isPartialOver ? '*' : ''}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function ComparisonLineChart({
  mode,
  innings1,
  innings2,
  team1Label,
  team2Label,
  focusedOver,
  onFocusOver,
}: {
  mode: 'worm' | 'runrate';
  innings1: OverChartPoint[];
  innings2: OverChartPoint[];
  team1Label: string;
  team2Label: string;
  focusedOver: number | null;
  onFocusOver: (over: number) => void;
}) {
  const maxOver = Math.max(
    1,
    innings1[innings1.length - 1]?.overNumber ?? 0,
    innings2[innings2.length - 1]?.overNumber ?? 0,
  );
  const allVals = [
    ...innings1.map((p) => (mode === 'worm' ? p.cumulativeRuns : p.runRateAtOver)),
    ...innings2.map((p) => (mode === 'worm' ? p.cumulativeRuns : p.runRateAtOver)),
  ];
  const maxY = Math.max(mode === 'worm' ? 20 : 10, ...allVals);

  const width = 640;
  const height = 220;
  const padLeft = 40;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const toX = (overNumber: number) =>
    maxOver === 1
      ? padLeft + plotW / 2
      : padLeft + ((overNumber - 1) / (maxOver - 1)) * plotW;

  const toY = (val: number) => padTop + plotH - (val / maxY) * plotH;

  const buildPath = (pts: OverChartPoint[]) =>
    pts
      .map((pt, i) => {
        const val = mode === 'worm' ? pt.cumulativeRuns : pt.runRateAtOver;
        return `${i === 0 ? 'M' : 'L'} ${toX(pt.overNumber).toFixed(1)} ${toY(val).toFixed(1)}`;
      })
      .join(' ');

  const allOvers = Array.from(
    new Set([...innings1.map((p) => p.overNumber), ...innings2.map((p) => p.overNumber)]),
  ).sort((a, b) => a - b);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--kb-text-muted)]">
        <span>
          {mode === 'worm' ? 'Cumulative runs progression' : 'Run rate progression (RPO)'}
        </span>
        <div className="flex flex-wrap items-center gap-4">
          {innings1.length > 0 && (
            <span className="font-medium text-[var(--kb-accent-text)]">— {team1Label}</span>
          )}
          {innings2.length > 0 && (
            <span className="font-medium text-[var(--kb-turf-text)]">— {team2Label}</span>
          )}
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={
            mode === 'worm'
              ? 'Cumulative runs worm chart across overs'
              : 'Run rate progression chart across overs'
          }
          className="h-56 w-full min-w-[360px]"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = maxY * frac;
            const y = padTop + plotH * (1 - frac);
            return (
              <g key={frac}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke="var(--kb-divider)"
                  strokeDasharray={frac === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--kb-text-muted)"
                  className="font-mono"
                >
                  {mode === 'worm' ? Math.round(val) : val.toFixed(1)}
                </text>
              </g>
            );
          })}

          {innings1.length > 0 && (
            <path
              d={buildPath(innings1)}
              fill="none"
              stroke="var(--kb-accent)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {innings2.length > 0 && (
            <path
              d={buildPath(innings2)}
              fill="none"
              stroke="var(--kb-turf-text)"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {innings1.map((pt) => {
            const val = mode === 'worm' ? pt.cumulativeRuns : pt.runRateAtOver;
            return (
              <circle
                key={`i1-${pt.overNumber}`}
                cx={toX(pt.overNumber)}
                cy={toY(val)}
                r={pt.wickets > 0 ? 4.5 : focusedOver === pt.overNumber ? 4 : 2.5}
                fill={pt.wickets > 0 ? 'var(--kb-error-text)' : 'var(--kb-accent)'}
              />
            );
          })}

          {innings2.map((pt) => {
            const val = mode === 'worm' ? pt.cumulativeRuns : pt.runRateAtOver;
            return (
              <circle
                key={`i2-${pt.overNumber}`}
                cx={toX(pt.overNumber)}
                cy={toY(val)}
                r={pt.wickets > 0 ? 4.5 : focusedOver === pt.overNumber ? 4 : 2.5}
                fill={pt.wickets > 0 ? 'var(--kb-amber-text)' : 'var(--kb-turf-text)'}
              />
            );
          })}

          {allOvers.map((ov) => (
            <g
              key={`ov-${ov}`}
              tabIndex={0}
              role="button"
              aria-label={`Inspect Over ${ov}`}
              onMouseEnter={() => onFocusOver(ov)}
              onFocus={() => onFocusOver(ov)}
              onClick={() => onFocusOver(ov)}
              className="cursor-pointer outline-none"
            >
              <rect
                x={toX(ov) - 10}
                y={padTop}
                width={20}
                height={plotH + 22}
                fill="transparent"
              />
              <text
                x={toX(ov)}
                y={height - 10}
                textAnchor="middle"
                fontSize="10"
                fill={focusedOver === ov ? 'var(--kb-text)' : 'var(--kb-text-muted)'}
                fontWeight={focusedOver === ov ? '700' : '400'}
                className="font-mono"
              >
                {ov}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
