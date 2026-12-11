import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'slate.theme';
const NEAT_STORAGE_KEY = 'slate.neatMode';

function readStoredTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'light';
}

function readStoredNeatMode(): boolean {
  try {
    return window.localStorage.getItem(NEAT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function applyThemePreferences(theme: ThemeMode, neatMode: boolean): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.neat = neatMode ? 'true' : 'false';
}

export function initThemePreferences(): void {
  applyThemePreferences(readStoredTheme(), readStoredNeatMode());
}

export function useThemePreferences() {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);
  const [neatMode, setNeatMode] = useState<boolean>(readStoredNeatMode);

  useEffect(() => {
    applyThemePreferences(theme, neatMode);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      window.localStorage.setItem(NEAT_STORAGE_KEY, neatMode ? '1' : '0');
    } catch {
      // Ignore storage write errors
    }
  }, [theme, neatMode]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const toggleNeatMode = useCallback(() => {
    setNeatMode(prev => !prev);
  }, []);

  return { theme, neatMode, setTheme, setNeatMode, toggleTheme, toggleNeatMode };
}

/** Deterministic tilt variant (1..4) so sticky notes keep a stable subtle angle across renders. */
export function getCardTiltVariant(cardId: string): 1 | 2 | 3 | 4 {
  let hash = 0;
  for (let i = 0; i < cardId.length; i += 1) {
    hash = (hash * 31 + cardId.charCodeAt(i)) | 0;
  }
  return ((Math.abs(hash) % 4) + 1) as 1 | 2 | 3 | 4;
}
