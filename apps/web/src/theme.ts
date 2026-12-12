import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'slate.theme';

function readStoredTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'light';
}

export function applyThemePreferences(theme: ThemeMode): void {
  document.documentElement.dataset.theme = theme;
}

export function initThemePreferences(): void {
  applyThemePreferences(readStoredTheme());
}

export function useThemePreferences() {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);

  useEffect(() => {
    applyThemePreferences(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, setTheme, toggleTheme };
}

/** Deterministic tilt variant (1..4) so sticky notes keep a stable subtle angle across renders. */
export function getCardTiltVariant(cardId: string): 1 | 2 | 3 | 4 {
  let hash = 0;
  for (let i = 0; i < cardId.length; i += 1) {
    hash = (hash * 31 + cardId.charCodeAt(i)) | 0;
  }
  return ((Math.abs(hash) % 4) + 1) as 1 | 2 | 3 | 4;
}
