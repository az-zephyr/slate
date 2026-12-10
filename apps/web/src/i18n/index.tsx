import type { CardColor, CardStatus, Priority } from '@slate/contracts';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LOCALE,
  formatRelativeTime,
  formatShortDateTime,
  formatShortTime,
  interpolate,
  LOCALE_STORAGE_KEY,
  type Locale,
  resolveInitialLocale,
  type TranslationParams,
} from './core';
import { en } from './en';
import { type MessageKey, zhCN } from './zh-CN';

export type { Locale, MessageKey, TranslationParams };
export { formatRelativeTime, formatShortDateTime, formatShortTime, LOCALE_STORAGE_KEY };

const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en,
};

let activeLocale: Locale = DEFAULT_LOCALE;

export function getCurrentLocale(): Locale {
  return activeLocale;
}

export function translate(key: MessageKey, params?: TranslationParams, locale: Locale = activeLocale): string {
  const template = MESSAGES[locale][key] ?? MESSAGES[DEFAULT_LOCALE][key];
  return interpolate(template, params);
}

export type TranslateFn = (key: MessageKey, params?: TranslationParams) => string;

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: TranslateFn;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialBrowserLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    stored = null;
  }
  const navLanguages =
    typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : navigator.language
      : undefined;
  return resolveInitialLocale(stored, navLanguages);
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const initial = readInitialBrowserLocale();
    activeLocale = initial;
    return initial;
  });

  useEffect(() => {
    activeLocale = locale;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
      document.title = translate('app.title', undefined, locale);
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    activeLocale = next;
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(activeLocale === 'zh-CN' ? 'en' : 'zh-CN');
  }, [setLocale]);

  const t = useCallback<TranslateFn>((key, params) => translate(key, params, locale), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, toggleLocale, t }),
    [locale, setLocale, toggleLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}

export function getCardStatusLabel(t: TranslateFn, status: CardStatus): string {
  return t(`status.${status}`);
}

export function getPriorityLabel(t: TranslateFn, priority: Priority): string {
  return t(`priority.${priority}`);
}

export function getCardColorLabel(t: TranslateFn, color: CardColor): string {
  return t(`color.${color}`);
}

export function joinLocaleList(items: readonly string[], locale: Locale): string {
  return items.join(locale === 'en' ? ', ' : '、');
}
