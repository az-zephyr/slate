import { Globe, Moon, Settings, Sun } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from './i18n';
import { useThemePreferences } from './theme';

export function PreferencesPopover() {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggleTheme } = useThemePreferences();
  const isDarkMode = theme === 'dark';
  const cloudGradientId = useId();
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
          <div className="prefs-popover-header">{t('prefs.title')}</div>

          <div className="prefs-popover-body">
            <div className="prefs-row">
              <span className="prefs-row-label">
                {isDarkMode ? <Moon size={13} aria-hidden="true" /> : <Sun size={13} aria-hidden="true" />}
                <span>{t('prefs.themeLabel')}</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={isDarkMode}
                aria-label={isDarkMode ? t('theme.switchToLight') : t('theme.switchToDark')}
                title={isDarkMode ? t('theme.switchToLight') : t('theme.switchToDark')}
                className={`theme-toggle-container ${isDarkMode ? 'dark' : 'light'}`}
                onClick={toggleTheme}
              >
                {/* Background Stars (Dark mode only) */}
                <span
                  className="star"
                  aria-hidden="true"
                  style={{ width: '2px', height: '2px', top: '5px', left: '9px' }}
                />
                <span
                  className="star"
                  aria-hidden="true"
                  style={{ width: '1.5px', height: '1.5px', top: '15px', left: '13px' }}
                />
                <span
                  className="star"
                  aria-hidden="true"
                  style={{ width: '2px', height: '2px', top: '5px', left: '21px' }}
                />
                <span
                  className="star"
                  aria-hidden="true"
                  style={{ width: '1px', height: '1px', top: '19px', left: '8px' }}
                />
                <span
                  className="star"
                  aria-hidden="true"
                  style={{ width: '1.5px', height: '1.5px', top: '9px', left: '40px' }}
                />

                <svg className="theme-toggle-sky" viewBox="0 0 54 26" aria-hidden="true">
                  <defs>
                    <linearGradient id={cloudGradientId} x2="0" y2="1">
                      <stop offset="0%" stopColor="#fff" />
                      <stop offset="100%" stopColor="#dcecff" />
                    </linearGradient>
                  </defs>
                  <path
                    fill="#f5fbff"
                    opacity="0.5"
                    d="M0 25 Q8 21 18 22 Q23 18 26 19 C29 13 35 12 38 14 Q41 11 45 12 Q49 6 55 7 L58 7.5 V27 H0Z"
                  />
                  <path
                    fill={`url(#${cloudGradientId})`}
                    d="M6 27 C16 24 21 26 28 22 Q31 20 35 20 Q36 17 40 17 C43 12 49 12 52 14 Q54 12 55 12 H58 V27Z"
                  />
                </svg>

                {/* Main Handle (Sun / Moon) */}
                <span className="theme-toggle-handle" aria-hidden="true">
                  <span
                    className="moon-crater"
                    style={{ width: '3.5px', height: '3.5px', top: '3.5px', left: '6px' }}
                  />
                  <span
                    className="moon-crater"
                    style={{ width: '4.5px', height: '4.5px', top: '10px', left: '3.5px' }}
                  />
                  <span
                    className="moon-crater"
                    style={{ width: '2.5px', height: '2.5px', top: '12px', left: '11.5px' }}
                  />
                </span>
              </button>
            </div>

            <div className="prefs-row">
              <span className="prefs-row-label">
                <Globe size={13} aria-hidden="true" />
                <span>{t('prefs.languageLabel')}</span>
              </span>
              <div className="prefs-segmented" role="radiogroup" aria-label={t('prefs.languageLabel')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={locale === 'zh-CN'}
                  className={`prefs-seg-btn ${locale === 'zh-CN' ? 'active' : ''}`}
                  onClick={() => setLocale('zh-CN')}
                >
                  <span>中文</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={locale === 'en'}
                  className={`prefs-seg-btn ${locale === 'en' ? 'active' : ''}`}
                  onClick={() => setLocale('en')}
                >
                  <span>EN</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
