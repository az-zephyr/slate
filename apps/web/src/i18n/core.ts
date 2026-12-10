export type Locale = 'zh-CN' | 'en';

export const SUPPORTED_LOCALES: readonly Locale[] = ['zh-CN', 'en'] as const;
export const DEFAULT_LOCALE: Locale = 'zh-CN';
export const LOCALE_STORAGE_KEY = 'slate.locale';

export type TranslationParams = Record<string, string | number>;

export function normalizeLocale(input: string | null | undefined): Locale | null {
  const raw = input?.trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'zh' || raw.startsWith('zh-') || raw.startsWith('zh_')) return 'zh-CN';
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  return null;
}

export function resolveInitialLocale(
  stored: string | null | undefined,
  navigatorLanguages?: readonly string[] | string | null,
): Locale {
  const fromStorage = normalizeLocale(stored);
  if (fromStorage) return fromStorage;

  if (typeof navigatorLanguages === 'string') {
    return normalizeLocale(navigatorLanguages) ?? DEFAULT_LOCALE;
  }

  if (Array.isArray(navigatorLanguages)) {
    for (const lang of navigatorLanguages) {
      const normalized = normalizeLocale(lang);
      if (normalized) return normalized;
    }
  }

  return DEFAULT_LOCALE;
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const val = params[key];
    return val === undefined ? match : String(val);
  });
}

export function formatShortTime(isoStr: string, locale: Locale): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatShortDateTime(isoStr: string, locale: Locale, now: Date = new Date()): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return time;
  if (locale === 'en') {
    const date = d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
    return `${date} ${time}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function formatRelativeTime(isoStr: string, locale: Locale, now: Date = new Date()): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const diffSec = Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000));
  if (diffSec < 60) return locale === 'en' ? 'just now' : '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === 'en' ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return locale === 'en' ? `${diffHour}h ago` : `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return locale === 'en' ? `${diffDay}d ago` : `${diffDay} 天前`;
  return formatShortDateTime(isoStr, locale, now);
}
