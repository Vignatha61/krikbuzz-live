import { describe, expect, it } from 'vitest';
import {
  applyTheme,
  getInitialTheme,
  getSavedTheme,
  getSystemTheme,
  persistTheme,
  THEME_STORAGE_KEY,
  toggleThemeMode,
} from '../src/lib/theme.ts';

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('Theme preference helpers', () => {
  it('defaults to OS prefers-color-scheme when no saved preference exists', () => {
    const storage = createMemoryStorage();
    expect(
      getInitialTheme({
        storage,
        matchMedia: (q) => ({ matches: q.includes('light') }),
      }),
    ).toBe('light');

    expect(
      getInitialTheme({
        storage,
        matchMedia: () => ({ matches: false }),
      }),
    ).toBe('dark');
  });

  it('prefers saved localStorage theme over OS preference', () => {
    const storage = createMemoryStorage({ [THEME_STORAGE_KEY]: 'dark' });
    expect(getSavedTheme(storage)).toBe('dark');
    expect(
      getInitialTheme({
        storage,
        matchMedia: () => ({ matches: true }),
      }),
    ).toBe('dark');
  });

  it('ignores invalid localStorage values and falls back to OS theme', () => {
    const storage = createMemoryStorage({ [THEME_STORAGE_KEY]: 'solarized' });
    expect(getSavedTheme(storage)).toBeNull();
    expect(
      getInitialTheme({
        storage,
        matchMedia: () => ({ matches: true }),
      }),
    ).toBe('light');
    expect(getSystemTheme(() => ({ matches: false }))).toBe('dark');
  });

  it('persists toggled theme and updates root element class and colorScheme', () => {
    const storage = createMemoryStorage();
    const classes = new Set<string>();
    const mockRoot = {
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
      },
      style: { colorScheme: '' },
    } as unknown as HTMLElement;

    const next = toggleThemeMode('dark');
    expect(next).toBe('light');
    persistTheme(next, storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('light');

    applyTheme('light', mockRoot);
    expect(classes.has('dark')).toBe(false);
    expect(mockRoot.style.colorScheme).toBe('light');

    applyTheme('dark', mockRoot);
    expect(classes.has('dark')).toBe(true);
    expect(mockRoot.style.colorScheme).toBe('dark');
  });
});
