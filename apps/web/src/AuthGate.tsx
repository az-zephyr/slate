import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { ApiError, getAuthStatus, loginWithAccessToken } from './api';
import { useI18n } from './i18n';

type GateState = 'checking' | 'locked' | 'ready';

export function AuthGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [state, setState] = useState<GateState>('checking');
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void getAuthStatus()
      .then(status => {
        if (cancelled) return;
        setState(status.authRequired && !status.authenticated ? 'locked' : 'ready');
      })
      .catch(() => {
        if (!cancelled) setState('ready');
      });
    return () => {
      cancelled = true;
    };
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
  if (state === 'checking') return null;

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
        <button className="auth-gate-submit" type="submit" disabled={submitting || !token.trim()}>
          {submitting ? t('auth.submitting') : t('auth.submit')}
        </button>
      </form>
    </main>
  );
}
