import { Loader2 } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { ApiError, AUTH_REQUIRED_EVENT, getAuthStatus, loginWithAccessToken } from './api';
import { useI18n } from './i18n';

type GateState = 'checking' | 'locked' | 'ready';

function consumeHashAccessToken(): string | null {
  const hash = window.location.hash;
  const prefix = '#access-token=';
  if (!hash.startsWith(prefix)) return null;
  const raw = hash.slice(prefix.length).trim();
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function AuthGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [state, setState] = useState<GateState>('checking');
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const hashToken = consumeHashAccessToken();
    const init = async () => {
      try {
        if (hashToken) {
          try {
            await loginWithAccessToken(hashToken);
            if (!cancelled) setState('ready');
            return;
          } catch {
            if (!cancelled) setError(t('auth.invalidToken'));
          }
        }
        const status = await getAuthStatus();
        if (cancelled) return;
        setState(status.authRequired && !status.authenticated ? 'locked' : 'ready');
      } catch {
        if (!cancelled) setState('ready');
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [t]);

  useEffect(() => {
    const onAuthRequired = () => {
      setError('');
      setState('locked');
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await loginWithAccessToken(trimmed);
      setToken('');
      setState('ready');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError(t('auth.invalidToken'));
      } else {
        setError(err instanceof Error ? err.message : t('auth.loginFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (state === 'ready') return <>{children}</>;
  if (state === 'checking') {
    return (
      <main className="auth-gate">
        <div className="auth-gate-card auth-gate-checking" role="status" aria-live="polite">
          <Loader2 size={18} className="spin" aria-hidden="true" />
          <span className="auth-gate-checking-text">{t('auth.checking')}</span>
        </div>
      </main>
    );
  }

  return (
    <main className="auth-gate">
      <form className="auth-gate-card" onSubmit={handleSubmit}>
        <h1 className="auth-gate-title">{t('auth.title')}</h1>
        <p className="auth-gate-desc">{t('auth.description')}</p>
        <label className="auth-gate-field">
          <span className="auth-gate-label">{t('auth.tokenLabel')}</span>
          <input
            className="auth-gate-input"
            type="password"
            autoComplete="current-password"
            placeholder={t('auth.tokenPlaceholder')}
            value={token}
            onChange={e => setToken(e.target.value)}
            disabled={submitting}
            autoFocus
          />
        </label>
        {error ? (
          <p className="auth-gate-error" role="alert">
            {error}
          </p>
        ) : null}
        <button className="btn primary full auth-gate-submit" type="submit" disabled={submitting || !token.trim()}>
          {submitting ? t('auth.submitting') : t('auth.submit')}
        </button>
      </form>
    </main>
  );
}
