import { Check, Copy, Globe, Loader2, Power, PowerOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getRemoteTunnelStatus, type RemoteTunnelStatus, startRemoteTunnel, stopRemoteTunnel } from './api';
import { useI18n } from './i18n';
import { QrCodeSvg } from './QrCodeSvg';

export function RemoteAccessPopover() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [tunnel, setTunnel] = useState<RemoteTunnelStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<'url' | 'token' | 'direct' | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getRemoteTunnelStatus();
      setTunnel(next);
    } catch {
      /* ignore transient fetch failures */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (!open) return;
    void refreshStatus();
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, refreshStatus]);

  // Hide tunnel controls on remote devices (only the host machine can start/stop the tunnel)
  if (!tunnel?.canControl) {
    return null;
  }

  const isRunning = tunnel.status === 'running' && !!tunnel.publicUrl;
  const isStarting = busy || tunnel.status === 'starting';
  const directUrl =
    tunnel.publicUrl && tunnel.accessToken
      ? `${tunnel.publicUrl}/#access-token=${encodeURIComponent(tunnel.accessToken)}`
      : tunnel.publicUrl;

  async function handleStart() {
    if (isStarting) return;
    setBusy(true);
    setTunnel(prev => (prev ? { ...prev, status: 'starting', error: null } : prev));
    try {
      const next = await startRemoteTunnel();
      setTunnel(next);
    } catch (err) {
      setTunnel(prev =>
        prev ? { ...prev, status: 'error', error: err instanceof Error ? err.message : t('remote.startFailed') } : prev,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    if (busy) return;
    setBusy(true);
    try {
      const next = await stopRemoteTunnel();
      setTunnel(next);
    } finally {
      setBusy(false);
    }
  }

  async function copyText(field: 'url' | 'token' | 'direct', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField(prev => (prev === field ? null : prev));
      }, 1600);
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <div className="remote-popover-wrap" ref={containerRef}>
      <button
        type="button"
        className={`assistant-trigger has-tooltip ${isRunning ? 'active remote-running' : ''}`}
        data-tooltip={isRunning ? t('remote.tooltipRunning') : t('remote.tooltipStopped')}
        aria-label={t('remote.buttonLabel')}
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        {isRunning ? <span className="dot tiny success" /> : <Globe size={14} />}
        <span className="assistant-trigger-label">{t('remote.buttonLabel')}</span>
      </button>

      {open ? (
        <div className="remote-popover" role="dialog" aria-label={t('remote.title')}>
          <div className="remote-popover-header">
            <span className="remote-popover-title">{t('remote.title')}</span>
            <span className={`remote-status-badge ${isRunning ? 'running' : isStarting ? 'starting' : 'stopped'}`}>
              {isRunning
                ? t('remote.statusRunning')
                : isStarting
                  ? t('remote.statusStarting')
                  : t('remote.statusStopped')}
            </span>
          </div>

          {!isRunning ? (
            <>
              <p className="remote-popover-desc">{t('remote.description')}</p>
              {tunnel.error ? (
                <p className="remote-popover-error" role="alert">
                  {tunnel.error}
                </p>
              ) : null}
              <button type="button" className="remote-action-btn primary" disabled={isStarting} onClick={handleStart}>
                {isStarting ? <Loader2 size={14} className="spin" /> : <Power size={14} />}
                <span>{isStarting ? t('remote.startingHint') : t('remote.startButton')}</span>
              </button>
            </>
          ) : (
            <div className="remote-running-body">
              {directUrl ? (
                <div className="remote-qr-box">
                  <QrCodeSvg value={directUrl} size={156} label={t('remote.qrAriaLabel')} />
                  <span className="remote-qr-hint">{t('remote.qrHint')}</span>
                </div>
              ) : null}

              {tunnel.publicUrl ? (
                <div className="remote-field">
                  <span className="remote-field-label">{t('remote.urlLabel')}</span>
                  <div className="remote-field-row">
                    <code className="remote-field-value">{tunnel.publicUrl}</code>
                    <button
                      type="button"
                      className="remote-copy-btn"
                      onClick={() => void copyText('url', tunnel.publicUrl!)}
                      aria-label={t('remote.copyUrl')}
                    >
                      {copiedField === 'url' ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                </div>
              ) : null}

              {tunnel.accessToken ? (
                <div className="remote-field">
                  <span className="remote-field-label">{t('remote.tokenLabel')}</span>
                  <div className="remote-field-row">
                    <code className="remote-field-value">{tunnel.accessToken}</code>
                    <button
                      type="button"
                      className="remote-copy-btn"
                      onClick={() => void copyText('token', tunnel.accessToken!)}
                      aria-label={t('remote.copyToken')}
                    >
                      {copiedField === 'token' ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="remote-actions-row">
                {directUrl ? (
                  <button
                    type="button"
                    className="remote-action-btn secondary"
                    onClick={() => void copyText('direct', directUrl)}
                  >
                    {copiedField === 'direct' ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedField === 'direct' ? t('common.copied') : t('remote.copyDirectLink')}</span>
                  </button>
                ) : null}
                <button type="button" className="remote-action-btn danger" disabled={busy} onClick={handleStop}>
                  <PowerOff size={13} />
                  <span>{t('remote.stopButton')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
