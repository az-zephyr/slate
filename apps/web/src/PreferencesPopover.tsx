import { AlignJustify, Globe, Moon, Settings, StickyNote, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n';
import { useThemePreferences } from './theme';

export function PreferencesPopover() {
  const { locale, setLocale, t } = useI18n();
  const { theme, neatMode, setTheme, setNeatMode } = useThemePreferences();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="status-popover-wrap prefs-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`status-bar-item prefs-trigger ${open ? 'active' : ''}`}
        aria-label={t('prefs.buttonLabel')}
        title={t('prefs.buttonLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <Settings size={14} aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t('prefs.title')}
          className="status-popover-panel prefs-popover-panel"
        >
          <div className="prefs-popover-title">{t('prefs.title')}</div>

          <div className="prefs-group">
            <span className="prefs-group-label">{t('prefs.themeLabel')}</span>
            <div className="prefs-segmented" role="radiogroup" aria-label={t('prefs.themeLabel')}>
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'light'}
                className={`prefs-seg-btn ${theme === 'light' ? 'active' : ''}`}
                onClick={() => setTheme('light')}
              >
                <Sun size={13} aria-hidden="true" />
                <span>{t('prefs.themeLight')}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={theme === 'dark'}
                className={`prefs-seg-btn ${theme === 'dark' ? 'active' : ''}`}
                onClick={() => setTheme('dark')}
              >
                <Moon size={13} aria-hidden="true" />
                <span>{t('prefs.themeDark')}</span>
              </button>
            </div>
          </div>

          <div className="prefs-group">
            <span className="prefs-group-label">{t('prefs.layoutLabel')}</span>
            <div className="prefs-segmented" role="radiogroup" aria-label={t('prefs.layoutLabel')}>
              <button
                type="button"
                role="radio"
                aria-checked={!neatMode}
                className={`prefs-seg-btn ${!neatMode ? 'active' : ''}`}
                onClick={() => setNeatMode(false)}
              >
                <StickyNote size={13} aria-hidden="true" />
                <span>{t('prefs.layoutTilt')}</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={neatMode}
                className={`prefs-seg-btn ${neatMode ? 'active' : ''}`}
                onClick={() => setNeatMode(true)}
              >
                <AlignJustify size={13} aria-hidden="true" />
                <span>{t('prefs.layoutNeat')}</span>
              </button>
            </div>
          </div>

          <div className="prefs-group">
            <span className="prefs-group-label">{t('prefs.languageLabel')}</span>
            <div className="prefs-segmented" role="radiogroup" aria-label={t('prefs.languageLabel')}>
              <button
                type="button"
                role="radio"
                aria-checked={locale === 'zh-CN'}
                className={`prefs-seg-btn ${locale === 'zh-CN' ? 'active' : ''}`}
                onClick={() => setLocale('zh-CN')}
              >
                <Globe size={12} aria-hidden="true" />
                <span>中文</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={locale === 'en'}
                className={`prefs-seg-btn ${locale === 'en' ? 'active' : ''}`}
                onClick={() => setLocale('en')}
              >
                <span>English</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
