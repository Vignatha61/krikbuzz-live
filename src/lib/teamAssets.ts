export type CountryFlagKey =
  | 'india'
  | 'australia'
  | 'england'
  | 'south_africa'
  | 'new_zealand'
  | 'pakistan'
  | 'sri_lanka'
  | 'bangladesh'
  | 'afghanistan'
  | 'west_indies'
  | 'ireland'
  | 'zimbabwe'
  | 'netherlands'
  | 'scotland'
  | 'usa'
  | 'nepal'
  | 'uae';

export interface CountryFlagMeta {
  key: CountryFlagKey;
  label: string;
}

const COUNTRY_MATCHERS: Array<{ key: CountryFlagKey; label: string; patterns: string[] }> = [
  { key: 'india', label: 'India', patterns: ['india', 'ind', 'ind-w', 'india women'] },
  { key: 'australia', label: 'Australia', patterns: ['australia', 'aus', 'aus-w', 'australia women'] },
  { key: 'england', label: 'England', patterns: ['england', 'eng', 'eng-w', 'england women'] },
  { key: 'south_africa', label: 'South Africa', patterns: ['south africa', 'rsa', 'sa', 'sa-w', 'proteas'] },
  { key: 'new_zealand', label: 'New Zealand', patterns: ['new zealand', 'nz', 'nz-w', 'black caps'] },
  { key: 'pakistan', label: 'Pakistan', patterns: ['pakistan', 'pak', 'pak-w'] },
  { key: 'sri_lanka', label: 'Sri Lanka', patterns: ['sri lanka', 'sl', 'sl-w'] },
  { key: 'bangladesh', label: 'Bangladesh', patterns: ['bangladesh', 'ban', 'ban-w'] },
  { key: 'afghanistan', label: 'Afghanistan', patterns: ['afghanistan', 'afg', 'afg-w'] },
  { key: 'west_indies', label: 'West Indies', patterns: ['west indies', 'wi', 'wi-w', 'windies'] },
  { key: 'ireland', label: 'Ireland', patterns: ['ireland', 'ire', 'ire-w'] },
  { key: 'zimbabwe', label: 'Zimbabwe', patterns: ['zimbabwe', 'zim', 'zim-w'] },
  { key: 'netherlands', label: 'Netherlands', patterns: ['netherlands', 'ned', 'ned-w'] },
  { key: 'scotland', label: 'Scotland', patterns: ['scotland', 'sco', 'sco-w'] },
  { key: 'usa', label: 'United States', patterns: ['usa', 'united states', 'usa women'] },
  { key: 'nepal', label: 'Nepal', patterns: ['nepal', 'nep'] },
  { key: 'uae', label: 'United Arab Emirates', patterns: ['uae', 'united arab emirates'] },
];

export function resolveCountryFlag(team: string, shortName?: string): CountryFlagMeta | null {
  const cleanTeam = team
    .toLowerCase()
    .replace(/\b(women|men|under-19|u19|a|xi)\b/g, '')
    .trim();
  const cleanShort = (shortName ?? '')
    .toLowerCase()
    .replace(/-w$/i, '')
    .trim();

  for (const entry of COUNTRY_MATCHERS) {
    if (
      entry.patterns.includes(team.toLowerCase().trim()) ||
      entry.patterns.includes(cleanTeam) ||
      (cleanShort && entry.patterns.includes(cleanShort))
    ) {
      return { key: entry.key, label: entry.label };
    }
  }
  return null;
}

export function resolveTeamMonogram(team: string, shortName?: string): string {
  const cleanShort = shortName?.trim();
  if (cleanShort && cleanShort.length >= 2 && cleanShort.length <= 5) {
    return cleanShort.toUpperCase();
  }
  const words = team
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['of', 'and', 'the'].includes(w.toLowerCase()));
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  }
  return team.trim().slice(0, 3).toUpperCase() || 'XI';
}

export type ResolvedTeamVisual =
  | { kind: 'logo'; logoUrl: string; monogram: string }
  | { kind: 'flag'; country: CountryFlagMeta; monogram: string }
  | { kind: 'monogram'; monogram: string };

export function resolveTeamVisual(
  team: string,
  shortName?: string,
  logoUrl?: string | null,
): ResolvedTeamVisual {
  const monogram = resolveTeamMonogram(team, shortName);
  const trimmedUrl = logoUrl?.trim();
  if (trimmedUrl && /^https?:\/\//i.test(trimmedUrl) && !/\/icon512\.png$/i.test(trimmedUrl)) {
    return { kind: 'logo', logoUrl: trimmedUrl, monogram };
  }
  const flag = resolveCountryFlag(team, shortName);
  if (flag) {
    return { kind: 'flag', country: flag, monogram };
  }
  return { kind: 'monogram', monogram };
}
