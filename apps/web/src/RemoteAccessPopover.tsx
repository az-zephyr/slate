import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Link2,
  Loader2,
  RotateCw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getRemoteTunnelStatus,
  type RemoteAccessMode,
  type RemoteTunnelStatus,
  startRemoteTunnel,
  stopRemoteTunnel,
} from './api';
import { buildRemoteAccessUrl } from './board-state';
import { useI18n } from './i18n';
import { QrCodeSvg } from './QrCodeSvg';

export function RemoteAccessPopover({ projectId }: { projectId?: string | null }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [tunnel, setTunnel] = useState<RemoteTunnelStatus | null>(null);
  const [selectedMode, setSelectedMode] = useState<RemoteAccessMode>('lan');
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [copiedField, setCopiedField] = useState<'url' | 'token' | 'direct' | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getRemoteTunnelStatus();
      setTunnel(next);
      if (next.mode) setSelectedMode(next.mode);
    } catch {
      /* ignore transient fetch failures */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (tunnel?.status !== 'starting' || busy) return;
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [tunnel?.status, busy, refreshStatus]);

  useEffect(() => {
    if (!open) {
      setConfirmStop(false);
      setShowToken(false);
      return;
    }
    void refreshStatus();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (confirmStop) {
        setConfirmStop(false);
      } else {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, confirmStop, refreshStatus]);

  // Hide tunnel controls on remote devices (only the host machine can start/stop the tunnel)
  if (!tunnel?.canControl) {
    return null;
  }

  const isRunning = tunnel.status === 'running' && !!tunnel.publicUrl;
  const isStarting = busy || tunnel.status === 'starting';
  const activeMode: RemoteAccessMode = tunnel.mode ?? selectedMode;
  const shareUrl = tunnel.publicUrl ? buildRemoteAccessUrl(tunnel.publicUrl, projectId) : null;
  const directUrl = tunnel.publicUrl ? buildRemoteAccessUrl(tunnel.publicUrl, projectId, tunnel.accessToken) : null;

  async function handleStart(mode: RemoteAccessMode = selectedMode) {
    if (isStarting) return;
    setSelectedMode(mode);
    setBusy(true);
    setConfirmStop(false);
    setTunnel(prev => (prev ? { ...prev, status: 'starting', mode, error: null } : prev));
    try {
      const next = await startRemoteTunnel(mode);
      setTunnel(next);
      if (next.mode) setSelectedMode(next.mode);
    } catch (err) {
      setTunnel(prev =>
        prev ? { ...prev, status: 'error', error: err instanceof Error ? err.message : t('remote.startFailed') } : prev,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    setConfirmStop(false);
    try {
      const next = await stopRemoteTunnel();
      setTunnel(next);
      setShowToken(false);
    } finally {
      setBusy(false);
    }
  }

  function handleSwitchToggle() {
    if (isStarting) return;
    if (isRunning) {
      setConfirmStop(true);
    } else {
      void handleStart(selectedMode);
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
    <div className="remote-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`assistant-trigger remote-trigger has-tooltip ${open ? 'open' : ''} ${isRunning ? 'active remote-running' : isStarting ? 'remote-starting' : ''}`}
        data-tooltip={
          isRunning ? t('remote.tooltipRunning') : isStarting ? t('remote.statusStarting') : t('remote.tooltipStopped')
        }
        aria-label={t('remote.buttonLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        {isRunning ? (
          <span className="dot tiny success" aria-hidden="true" />
        ) : isStarting ? (
          <Loader2 size={13} className="spin" aria-hidden="true" />
        ) : (
          <Globe size={14} aria-hidden="true" />
        )}
        <span className="assistant-trigger-label">
          {isRunning ? t('remote.buttonRunning') : isStarting ? t('remote.statusStarting') : t('remote.buttonLabel')}
        </span>
      </button>

      {open ? (
        <div ref={panelRef} className="remote-popover" role="dialog" aria-label={t('remote.title')}>
          <div className="remote-popover-head">
            <div className="remote-popover-head-left">
              <span className="remote-popover-title">{t('remote.title')}</span>
              <span className={`remote-status-badge ${isRunning ? 'running' : isStarting ? 'starting' : 'stopped'}`}>
                {isRunning
                  ? activeMode === 'lan'
                    ? t('remote.statusRunningLan')
                    : t('remote.statusRunning')
                  : isStarting
                    ? t('remote.statusStarting')
                    : t('remote.statusStopped')}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isRunning || isStarting}
              aria-label={isRunning ? t('remote.stopButton') : t('remote.startButton')}
              disabled={isStarting}
              className={`remote-switch ${isRunning ? 'checked' : isStarting ? 'starting' : ''}`}
              onClick={handleSwitchToggle}
            >
              <span className="ui-switch" aria-hidden="true">
                <span className="ui-switch-thumb" />
              </span>
            </button>
          </div>

          <div className="remote-popover-body">
            {isStarting ? (
              <div className="remote-loading-state" role="status" aria-live="polite">
                <div className="remote-loading-medallion" aria-hidden="true">
                  <span className="remote-loading-ring" />
                  {activeMode === 'lan' ? <Wifi size={18} /> : <Globe size={18} />}
                </div>
                <div className="remote-loading-text">
                  <strong>{activeMode === 'lan' ? t('remote.startingHintLan') : t('remote.startingHint')}</strong>
                  <span>{activeMode === 'lan' ? t('remote.startingSubhintLan') : t('remote.startingSubhint')}</span>
                </div>
                <div className="remote-loading-bar" aria-hidden="true">
                  <span className="remote-loading-bar-fill" />
                </div>
                <button
                  type="button"
                  className="remote-ghost-btn remote-loading-cancel"
                  onClick={() => void handleStop()}
                >
                  {t('common.cancel')}
                </button>
              </div>
            ) : !isRunning ? (
              <div className="remote-idle-state">
                <div className="remote-mode-tabs" role="tablist" aria-label={t('remote.modeLabel')}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedMode === 'lan'}
                    className={`remote-mode-tab ${selectedMode === 'lan' ? 'active' : ''}`}
                    onClick={() => setSelectedMode('lan')}
                  >
                    <Wifi size={13} aria-hidden="true" />
                    <span>{t('remote.modeLan')}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedMode === 'quick'}
                    className={`remote-mode-tab ${selectedMode === 'quick' ? 'active' : ''}`}
                    onClick={() => setSelectedMode('quick')}
                  >
                    <Globe size={13} aria-hidden="true" />
                    <span>{t('remote.modeQuick')}</span>
                  </button>
                </div>
                <p className="remote-popover-desc">
                  {selectedMode === 'lan' ? t('remote.descriptionLan') : t('remote.description')}
                </p>
                <div className="remote-feature-pills">
                  <span className="remote-feature-pill">
                    <ShieldCheck size={12} aria-hidden="true" />
                    <span>{t('remote.autoTokenBadge')}</span>
                  </span>
                </div>
                {tunnel.error ? (
                  <div className="remote-error-box" role="alert">
                    <p className="remote-popover-error">{tunnel.error}</p>
                    <button
                      type="button"
                      className="remote-retry-btn"
                      disabled={isStarting}
                      onClick={() => void handleStart(selectedMode)}
                    >
                      <RotateCw size={13} aria-hidden="true" />
                      <span>{t('remote.retryButton')}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="remote-active-state">
                {directUrl ? (
                  <div className="remote-qr-card">
                    <div className="remote-qr-frame">
                      <QrCodeSvg value={directUrl} size={156} label={t('remote.qrAriaLabel')} />
                    </div>
                    <span className="remote-qr-hint">{t('remote.qrHint')}</span>
                    <button
                      type="button"
                      className="remote-primary-btn"
                      onClick={() => void copyText('direct', directUrl)}
                    >
                      {copiedField === 'direct' ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Link2 size={14} aria-hidden="true" />
                      )}
                      <span>{copiedField === 'direct' ? t('common.copied') : t('remote.copyDirectLink')}</span>
                    </button>
                  </div>
                ) : null}

                <div className="remote-details">
                  {tunnel.publicUrl && shareUrl ? (
                    <div className="remote-detail-row">
                      <span className="remote-detail-label">{t('remote.urlLabel')}</span>
                      <div className="remote-detail-control">
                        <code className="remote-detail-code" title={shareUrl}>
                          {tunnel.publicUrl.replace(/^https?:\/\//, '')}
                        </code>
                        <button
                          type="button"
                          className="remote-icon-btn"
                          onClick={() => void copyText('url', shareUrl)}
                          aria-label={t('remote.copyUrl')}
                          title={t('remote.copyUrl')}
                        >
                          {copiedField === 'url' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                        <a
                          className="remote-icon-btn"
                          href={shareUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={t('remote.openUrl')}
                          title={t('remote.openUrl')}
                        >
                          <ExternalLink size={13} />
                        </a>
                      </div>
                    </div>
                  ) : null}

                  {tunnel.accessToken ? (
                    <div className="remote-detail-row">
                      <span className="remote-detail-label">{t('remote.tokenLabel')}</span>
                      <div className="remote-detail-control">
                        <code className="remote-detail-code">{showToken ? tunnel.accessToken : '••••••••••••'}</code>
                        <button
                          type="button"
                          className="remote-icon-btn"
                          onClick={() => setShowToken(prev => !prev)}
                          aria-label={showToken ? t('remote.hideToken') : t('remote.showToken')}
                          title={showToken ? t('remote.hideToken') : t('remote.showToken')}
                        >
                          {showToken ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                        <button
                          type="button"
                          className="remote-icon-btn"
                          onClick={() => void copyText('token', tunnel.accessToken!)}
                          aria-label={t('remote.copyToken')}
                          title={t('remote.copyToken')}
                        >
                          {copiedField === 'token' ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {confirmStop ? (
                  <div className="remote-confirm-bar" role="alert">
                    <span className="remote-confirm-text">{t('remote.stopConfirmText')}</span>
                    <div className="remote-confirm-actions">
                      <button
                        type="button"
                        className="remote-ghost-btn"
                        disabled={busy}
                        onClick={() => setConfirmStop(false)}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        className="remote-danger-btn"
                        disabled={busy}
                        onClick={() => void handleStop()}
                      >
                        {t('remote.stopConfirmButton')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="remote-popover-foot">
                    <span className="remote-foot-note">
                      {activeMode === 'lan' ? t('remote.lanNote') : t('remote.ephemeralNote')}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
