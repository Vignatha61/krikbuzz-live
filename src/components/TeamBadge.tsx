import { useEffect, useId, useState } from 'react';
import { resolveCountryFlag, resolveTeamMonogram, type CountryFlagKey } from '../lib/teamAssets.ts';

export interface TeamBadgeProps {
  team: string;
  shortName?: string;
  logoUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  showLabel?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: { w: 20, h: 14, monoClass: 'h-4 min-w-[24px] px-1 text-[9px]', text: 'text-[11px]' },
  sm: { w: 26, h: 18, monoClass: 'h-5 min-w-[28px] px-1.5 text-[10px]', text: 'text-xs' },
  md: { w: 32, h: 22, monoClass: 'h-6 min-w-[34px] px-1.5 text-[11px]', text: 'text-sm' },
  lg: { w: 40, h: 28, monoClass: 'h-7 min-w-[40px] px-2 text-xs', text: 'text-base font-semibold' },
  xl: { w: 50, h: 36, monoClass: 'h-9 min-w-[48px] px-2.5 text-sm', text: 'text-lg font-bold' },
};

export function CountryFlagSvg({
  countryKey,
  label,
  width,
  height,
}: {
  countryKey: CountryFlagKey;
  label: string;
  width: number;
  height: number;
}) {
  const uid = useId().replace(/:/g, '');
  const cantonClipId = `canton-${uid}`;

  switch (countryKey) {
    case 'india':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="200" fill="#FF9933" />
          <rect y="200" width="900" height="200" fill="#FFFFFF" />
          <rect y="400" width="900" height="200" fill="#138808" />
          <circle cx="450" cy="300" r="75" fill="none" stroke="#000080" strokeWidth="8" />
          <circle cx="450" cy="300" r="14" fill="#000080" />
          {Array.from({ length: 24 }).map((_, i) => {
            const angle = (i * 360) / 24;
            return (
              <line
                key={i}
                x1="450"
                y1="300"
                x2={450 + 72 * Math.cos((angle * Math.PI) / 180)}
                y2={300 + 72 * Math.sin((angle * Math.PI) / 180)}
                stroke="#000080"
                strokeWidth="4"
              />
            );
          })}
        </svg>
      );

    case 'australia':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 1200 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <defs>
            <clipPath id={cantonClipId}>
              <rect width="600" height="300" />
            </clipPath>
          </defs>
          <rect width="1200" height="600" fill="#00008B" />
          <g clipPath={`url(#${cantonClipId})`}>
            <rect width="600" height="300" fill="#012169" />
            <line x1="0" y1="0" x2="600" y2="300" stroke="#FFFFFF" strokeWidth="60" />
            <line x1="600" y1="0" x2="0" y2="300" stroke="#FFFFFF" strokeWidth="60" />
            <line x1="0" y1="0" x2="600" y2="300" stroke="#C8102E" strokeWidth="20" />
            <line x1="600" y1="0" x2="0" y2="300" stroke="#C8102E" strokeWidth="20" />
            <line x1="300" y1="0" x2="300" y2="300" stroke="#FFFFFF" strokeWidth="100" />
            <line x1="0" y1="150" x2="600" y2="150" stroke="#FFFFFF" strokeWidth="100" />
            <line x1="300" y1="0" x2="300" y2="300" stroke="#C8102E" strokeWidth="60" />
            <line x1="0" y1="150" x2="600" y2="150" stroke="#C8102E" strokeWidth="60" />
          </g>
          <circle cx="300" cy="450" r="46" fill="#FFFFFF" />
          <circle cx="900" cy="500" r="28" fill="#FFFFFF" />
          <circle cx="750" cy="270" r="26" fill="#FFFFFF" />
          <circle cx="900" cy="120" r="28" fill="#FFFFFF" />
          <circle cx="1020" cy="240" r="26" fill="#FFFFFF" />
          <circle cx="960" cy="330" r="16" fill="#FFFFFF" />
        </svg>
      );

    case 'england':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 540"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="540" fill="#FFFFFF" />
          <rect x="390" width="120" height="540" fill="#CE1124" />
          <rect y="210" width="900" height="120" fill="#CE1124" />
        </svg>
      );

    case 'south_africa':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="600" fill="#007A3D" />
          <polygon points="0,0 900,0 900,200 450,200 0,0" fill="#DE3831" />
          <polygon points="0,600 900,600 900,400 450,400 0,600" fill="#002395" />
          <polygon points="0,0 300,300 0,600" fill="#000000" />
          <polyline points="0,60 240,300 0,540" fill="none" stroke="#FFB612" strokeWidth="24" />
        </svg>
      );

    case 'new_zealand':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 1200 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <defs>
            <clipPath id={cantonClipId}>
              <rect width="600" height="300" />
            </clipPath>
          </defs>
          <rect width="1200" height="600" fill="#012169" />
          <g clipPath={`url(#${cantonClipId})`}>
            <rect width="600" height="300" fill="#012169" />
            <line x1="0" y1="0" x2="600" y2="300" stroke="#FFFFFF" strokeWidth="60" />
            <line x1="600" y1="0" x2="0" y2="300" stroke="#FFFFFF" strokeWidth="60" />
            <line x1="300" y1="0" x2="300" y2="300" stroke="#FFFFFF" strokeWidth="100" />
            <line x1="0" y1="150" x2="600" y2="150" stroke="#FFFFFF" strokeWidth="100" />
            <line x1="300" y1="0" x2="300" y2="300" stroke="#C8102E" strokeWidth="60" />
            <line x1="0" y1="150" x2="600" y2="150" stroke="#C8102E" strokeWidth="60" />
          </g>
          <circle cx="900" cy="480" r="30" fill="#C8102E" stroke="#FFFFFF" strokeWidth="8" />
          <circle cx="780" cy="260" r="26" fill="#C8102E" stroke="#FFFFFF" strokeWidth="8" />
          <circle cx="900" cy="120" r="28" fill="#C8102E" stroke="#FFFFFF" strokeWidth="8" />
          <circle cx="1020" cy="240" r="24" fill="#C8102E" stroke="#FFFFFF" strokeWidth="8" />
        </svg>
      );

    case 'pakistan':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="600" fill="#01411C" />
          <rect width="225" height="600" fill="#FFFFFF" />
          <circle cx="565" cy="300" r="145" fill="#FFFFFF" />
          <circle cx="605" cy="265" r="130" fill="#01411C" />
          <polygon points="625,215 636,245 668,245 642,264 652,294 625,275 598,294 608,264 582,245 614,245" fill="#FFFFFF" />
        </svg>
      );

    case 'sri_lanka':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 450"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="450" fill="#FFBE29" />
          <rect x="40" y="40" width="110" height="370" fill="#00534E" />
          <rect x="150" y="40" width="110" height="370" fill="#EB7400" />
          <rect x="300" y="40" width="560" height="370" fill="#8D153A" />
        </svg>
      );

    case 'bangladesh':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 540"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="540" fill="#006A4E" />
          <circle cx="405" cy="270" r="160" fill="#F42A41" />
        </svg>
      );

    case 'afghanistan':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="300" height="600" fill="#000000" />
          <rect x="300" width="300" height="600" fill="#BF0000" />
          <rect x="600" width="300" height="600" fill="#006600" />
          <circle cx="450" cy="300" r="78" fill="none" stroke="#FFFFFF" strokeWidth="14" />
        </svg>
      );

    case 'ireland':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="300" height="600" fill="#169B62" />
          <rect x="300" width="300" height="600" fill="#FFFFFF" />
          <rect x="600" width="300" height="600" fill="#FF883E" />
        </svg>
      );

    case 'zimbabwe':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 450"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="64" fill="#006400" />
          <rect y="64" width="900" height="64" fill="#FFD200" />
          <rect y="128" width="900" height="64" fill="#D40000" />
          <rect y="192" width="900" height="66" fill="#000000" />
          <rect y="258" width="900" height="64" fill="#D40000" />
          <rect y="322" width="900" height="64" fill="#FFD200" />
          <rect y="386" width="900" height="64" fill="#006400" />
          <polygon points="0,0 260,225 0,450" fill="#FFFFFF" stroke="#000000" strokeWidth="12" />
        </svg>
      );

    case 'netherlands':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 600"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="200" fill="#AE1C28" />
          <rect y="200" width="900" height="200" fill="#FFFFFF" />
          <rect y="400" width="900" height="200" fill="#21468B" />
        </svg>
      );

    case 'scotland':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 540"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="540" fill="#005EB8" />
          <line x1="0" y1="0" x2="900" y2="540" stroke="#FFFFFF" strokeWidth="105" />
          <line x1="900" y1="0" x2="0" y2="540" stroke="#FFFFFF" strokeWidth="105" />
        </svg>
      );

    case 'usa':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 950 500"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="950" height="500" fill="#B22234" />
          {[1, 3, 5, 7, 9, 11].map((idx) => (
            <rect key={idx} y={idx * (500 / 13)} width="950" height={500 / 13} fill="#FFFFFF" />
          ))}
          <rect width="380" height={(500 * 7) / 13} fill="#3C3B6E" />
        </svg>
      );

    case 'nepal':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 600 720"
          className="shrink-0"
          aria-label={`Flag of ${label}`}
        >
          <polygon points="40,40 480,340 200,340 520,680 40,680" fill="#DC143C" stroke="#003893" strokeWidth="36" />
        </svg>
      );

    case 'uae':
      return (
        <svg
          width={width}
          height={height}
          viewBox="0 0 900 450"
          className="rounded-sm shrink-0 border border-black/15"
          aria-label={`Flag of ${label}`}
        >
          <rect width="900" height="150" fill="#00732F" />
          <rect y="150" width="900" height="150" fill="#FFFFFF" />
          <rect y="300" width="900" height="150" fill="#000000" />
          <rect width="225" height="450" fill="#FF0000" />
        </svg>
      );

    case 'west_indies':
      // West Indies competes as a multi-nation cricket board (not a single sovereign flag)
      return (
        <span
          className="inline-flex items-center justify-center rounded-sm bg-[#7B002C] px-1.5 font-mono text-[10px] font-bold tracking-wide text-white border border-black/15 shrink-0"
          style={{ width, height }}
          aria-label="West Indies team monogram"
        >
          WI
        </span>
      );
  }
}

export function TeamBadge({
  team,
  shortName,
  logoUrl,
  size = 'sm',
  showLabel = false,
  className = '',
}: TeamBadgeProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl]);

  const config = SIZE_MAP[size];
  const validLogo =
    !imgFailed &&
    typeof logoUrl === 'string' &&
    /^https?:\/\//i.test(logoUrl.trim()) &&
    !/\/icon512\.png$/i.test(logoUrl.trim())
      ? logoUrl.trim()
      : null;

  const country = !validLogo ? resolveCountryFlag(team, shortName) : null;
  const monogram = resolveTeamMonogram(team, shortName);

  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      {validLogo ? (
        <img
          src={validLogo}
          alt={`${team} logo`}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          width={config.w}
          height={config.h}
          className="rounded-sm object-contain shrink-0 bg-[var(--kb-surface-2)]"
        />
      ) : country ? (
        <CountryFlagSvg
          countryKey={country.key}
          label={country.label}
          width={config.w}
          height={config.h}
        />
      ) : (
        <span
          className={`inline-flex items-center justify-center rounded-sm border border-[var(--kb-border)] bg-[var(--kb-surface-2)] font-mono font-bold tracking-tight text-[var(--kb-text)] shrink-0 ${config.monoClass}`}
          aria-label={`${team} monogram`}
        >
          {monogram}
        </span>
      )}

      {showLabel && (
        <span className={`${config.text} text-[var(--kb-text)] font-semibold whitespace-nowrap`}>
          {team} {shortName ? `(${shortName})` : ''}
        </span>
      )}
    </span>
  );
}
