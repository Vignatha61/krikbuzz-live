export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'krikbuzz_theme';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark';
}

export function getSavedTheme(storage?: Pick<Storage, 'getItem'> | null): ThemeMode | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return null;
    const raw = store.getItem(THEME_STORAGE_KEY);
    return isThemeMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function getSystemTheme(matchMediaFn?: (query: string) => { matches: boolean }): ThemeMode {
  try {
    const mm =
      matchMediaFn ?? (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null);
    if (!mm) return 'dark';
    return mm('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function getInitialTheme(options?: {
  storage?: Pick<Storage, 'getItem'> | null;
  matchMedia?: (query: string) => { matches: boolean };
}): ThemeMode {
  return getSavedTheme(options?.storage) ?? getSystemTheme(options?.matchMedia);
}

export function persistTheme(
  theme: ThemeMode,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    store?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function applyTheme(theme: ThemeMode, root?: HTMLElement | null): void {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;
  if (theme === 'dark') {
    target.classList.add('dark');
  } else {
    target.classList.remove('dark');
  }
  target.style.colorScheme = theme;
}

export function toggleThemeMode(current: ThemeMode): ThemeMode {
  return current === 'dark' ? 'light' : 'dark';
}
