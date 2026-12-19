import {
  type AgentDriversResult,
  type AgentInfo,
  type AgentRedetectResult,
  type AgentSpawnResult,
  type DriverType,
  driverLabels,
  type Project,
} from '@slate/contracts';
import { Check, KeyRound, Pause, Pencil, Play, Plus, RefreshCw, Star, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api } from './api';
import { ActorMark, DriverGlyph, shouldShowDriverBadge } from './BrandMarks';
import { ConfirmDialog } from './ConfirmDialog';
import { joinLocaleList, type Locale, type TranslateFn, useI18n } from './i18n';

interface AgentDrawerProps {
  open: boolean;
  onClose: () => void;
  agents: AgentInfo[];
  currentProject: Project | null;
  onRefresh: () => Promise<void>;
  onOpenCard: (cardId: string) => void;
}

function formatDriverList(drivers: DriverType[], locale: Locale): string {
  return joinLocaleList(
    drivers.map(d => driverLabels[d]),
    locale,
  );
}

function summarizeRedetect(
  result: AgentRedetectResult,
  t: TranslateFn,
  locale: Locale,
): { notice: string; error: string } {
  if (result.detected.length === 0) {
    return {
      notice: t('agent.redetectNone'),
      error: '',
    };
  }
  const parts: string[] = [];
  if (result.started.length > 0) {
    parts.push(t('agent.redetectStarted', { drivers: formatDriverList(result.started, locale) }));
  }
  if (result.pending.length > 0) {
    parts.push(t('agent.redetectPending', { drivers: formatDriverList(result.pending, locale) }));
  }
  if (result.alreadyRunning.length > 0) {
    if (parts.length === 0 && result.failed.length === 0) {
      parts.push(t('agent.redetectAllRunning', { drivers: formatDriverList(result.alreadyRunning, locale) }));
    } else {
      parts.push(t('agent.redetectRunning', { drivers: formatDriverList(result.alreadyRunning, locale) }));
    }
  }
  const sep = locale === 'en' ? '; ' : '；';
  const colon = locale === 'en' ? ': ' : '：';
  const error = result.failed.map(f => `${driverLabels[f.driver]}${colon}${f.message}`).join(sep);
  return { notice: parts.join(sep), error };
}

export function AgentDrawer({ open, onClose, agents, currentProject, onRefresh, onOpenCard }: AgentDrawerProps) {
  const { locale, t } = useI18n();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [redetecting, setRedetecting] = useState(false);
  const [removingAgent, setRemovingAgent] = useState<AgentInfo | null>(null);
  const [installedDrivers, setInstalledDrivers] = useState<DriverType[]>([]);
  const [driversLoaded, setDriversLoaded] = useState(false);
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [spawnDriver, setSpawnDriver] = useState<DriverType | ''>('');
  const [spawnName, setSpawnName] = useState('');
  const [spawning, setSpawning] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  useEffect(() => {
    if (!open) return;
    let active = true;
    setDriversLoaded(false);
    api<AgentDriversResult>('/agents/drivers')
      .then(res => {
        if (!active) return;
        setInstalledDrivers(res.installed);
        setSpawnDriver(prev => (prev && res.installed.includes(prev) ? prev : (res.installed[0] ?? '')));
      })
      .catch(() => {
        if (!active) return;
        setInstalledDrivers([]);
      })
      .finally(() => {
        if (active) setDriversLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (removingAgent) return;
      if (editingAgentId) {
        e.preventDefault();
        setEditingAgentId(null);
        return;
      }
      if (spawnOpen) {
        e.preventDefault();
        setSpawnOpen(false);
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, removingAgent, editingAgentId, spawnOpen, onClose]);

  if (!open) return null;

  async function spawnInstance(e: FormEvent) {
    e.preventDefault();
    if (!spawnDriver) return;
    setSpawning(true);
    setError('');
    setNotice('');
    try {
      const trimmedName = spawnName.trim();
      const result = await api<AgentSpawnResult>('/agents/spawn', {
        method: 'POST',
        body: JSON.stringify({
          driver: spawnDriver,
          ...(trimmedName ? { name: trimmedName } : {}),
        }),
      });
      setSpawnName('');
      setSpawnOpen(false);
      setNotice(
        result.started
          ? t('agent.spawnSuccess', { name: result.agent.name })
          : t('agent.spawnStartedLater', { name: result.agent.name, message: result.message ?? '' }),
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.spawnFailed'));
    } finally {
      setSpawning(false);
    }
  }

  function startRename(agent: AgentInfo) {
    setEditingAgentId(agent.id);
    setEditingName(agent.name);
    setError('');
  }

  async function saveRename(agent: AgentInfo, e?: FormEvent) {
    e?.preventDefault();
    const trimmed = editingName.trim();
    if (!trimmed || trimmed === agent.name) {
      setEditingAgentId(null);
      return;
    }
    setPending(true);
    setError('');
    try {
      await api(`/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      setEditingAgentId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.updateFailed'));
    } finally {
      setPending(false);
    }
  }

  async function redetect() {
    setRedetecting(true);
    setError('');
    setNotice('');
    try {
      const result = await api<AgentRedetectResult>('/agents/redetect', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const summary = summarizeRedetect(result, t, locale);
      setNotice(summary.notice);
      setError(summary.error);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.redetectFailed'));
    } finally {
      setRedetecting(false);
    }
  }

  async function toggleEnabled(agent: AgentInfo) {
    setPending(true);
    setError('');
    try {
      await api(`/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !agent.enabled }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.updateFailed'));
    } finally {
      setPending(false);
    }
  }

  async function setAsDefault(agent: AgentInfo) {
    if (!currentProject || currentProject.defaultAgentId === agent.id) return;
    setPending(true);
    setError('');
    try {
      await api(`/projects/${currentProject.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ defaultAgentId: agent.id }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.setDefaultFailed'));
    } finally {
      setPending(false);
    }
  }

  function remove(agent: AgentInfo) {
    setRemovingAgent(agent);
  }

  async function confirmRemove() {
    if (!removingAgent) return;
    setPending(true);
    setError('');
    try {
      await api(`/agents/${removingAgent.id}`, { method: 'DELETE' });
      setRemovingAgent(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.removeFailed'));
      setRemovingAgent(null);
    } finally {
      setPending(false);
    }
  }

  async function startDeviceLogin(agent: AgentInfo) {
    setPending(true);
    setError('');
    try {
      await api(`/agents/${agent.id}/login`, { method: 'POST', body: JSON.stringify({}) });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.startLoginFailed'));
    } finally {
      setPending(false);
    }
  }

  async function cancelDeviceLogin(agent: AgentInfo) {
    if (!agent.loginRequest) return;
    setPending(true);
    setError('');
    try {
      await api(`/agents/${agent.id}/login/${agent.loginRequest.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.cancelFailed'));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="drawer-overlay"
      onClick={() => {
        if (!removingAgent) onClose();
      }}
    >
      <aside
        className="drawer-panel narrow"
        role="dialog"
        aria-modal="true"
        aria-label={t('agent.drawerAria')}
        onClick={e => e.stopPropagation()}
      >
        <header className="drawer-header">
          <div className="drawer-header-title">
            <DriverGlyph variant="agents" size={17} />
            <h2>{t('agent.drawerTitle')}</h2>
            <span className="pill-count">{agents.length}</span>
          </div>
          <div className="drawer-header-actions">
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip={t('agent.spawnTooltip')}
              disabled={pending || redetecting || spawning}
              onClick={() => {
                setSpawnOpen(prev => !prev);
                setError('');
                setNotice('');
              }}
            >
              <Plus size={14} />
              {t('agent.spawnButton')}
            </button>
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip={t('agent.redetectTooltip')}
              disabled={pending || redetecting || spawning}
              onClick={() => void redetect()}
            >
              <RefreshCw size={14} className={redetecting ? 'spin' : undefined} />
              {redetecting ? t('agent.redetecting') : t('agent.redetect')}
            </button>
            <button
              type="button"
              className="icon-btn has-tooltip tooltip-right"
              data-tooltip={t('agent.closeTooltip')}
              onClick={onClose}
              aria-label={t('common.close')}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="drawer-body compact-drawer-body">
          {error && <div className="banner danger">{error}</div>}
          {notice && <div className="banner info">{notice}</div>}

          {spawnOpen && (
            <form className="agent-spawn-form" onSubmit={e => void spawnInstance(e)}>
              {driversLoaded && installedDrivers.length === 0 ? (
                <p className="muted xs">{t('agent.spawnNoDrivers')}</p>
              ) : (
                <>
                  <div className="agent-spawn-fields">
                    <label className="agent-spawn-field">
                      <span>{t('agent.spawnDriverLabel')}</span>
                      <select
                        value={spawnDriver}
                        onChange={e => setSpawnDriver(e.target.value as DriverType)}
                        disabled={spawning || installedDrivers.length === 0}
                      >
                        {installedDrivers.map(d => (
                          <option key={d} value={d}>
                            {driverLabels[d]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="agent-spawn-field">
                      <span>{t('agent.spawnNameLabel')}</span>
                      <input
                        type="text"
                        value={spawnName}
                        maxLength={60}
                        placeholder={t('agent.spawnNamePlaceholder', {
                          example: `${spawnDriver ? driverLabels[spawnDriver] : 'Codex'} #2`,
                        })}
                        disabled={spawning}
                        onChange={e => setSpawnName(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="agent-spawn-actions">
                    <button
                      type="button"
                      className="btn ghost xs"
                      disabled={spawning}
                      onClick={() => setSpawnOpen(false)}
                    >
                      {t('common.cancel')}
                    </button>
                    <button type="submit" className="btn primary xs" disabled={spawning || !spawnDriver}>
                      {spawning ? t('agent.spawning') : t('agent.spawnSubmit')}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {agents.length === 0 ? (
            <div className="empty-state">
              <p>{t('agent.emptyTitle')}</p>
              <p className="muted xs">{t('agent.emptyDesc')}</p>
              <div className="empty-state-actions">
                <button
                  type="button"
                  className="btn primary xs"
                  disabled={pending || redetecting}
                  onClick={() => void redetect()}
                >
                  <RefreshCw size={13} className={redetecting ? 'spin' : undefined} />
                  {redetecting ? t('agent.redetecting') : t('agent.redetect')}
                </button>
              </div>
            </div>
          ) : (
            <div className="agent-cards">
              {agents.map(agent => {
                const isDefault = currentProject?.defaultAgentId === agent.id;
                const loginReq = agent.loginRequest;
                const waitingLogin = loginReq && ['pending', 'starting', 'waiting_user'].includes(loginReq.status);
                const authBad = agent.online && ['expired', 'logged_out', 'error'].includes(agent.loginState);
                const authModeLabel =
                  agent.authMode === 'device_flow'
                    ? t('agent.authDeviceFlow')
                    : agent.authMode === 'api_key'
                      ? t('agent.authApiKey')
                      : t('agent.authLocalSession');
                const isRunning = agent.enabled && agent.online && !authBad && agent.activeCards.length > 0;
                const dotClass = !agent.enabled
                  ? 'muted'
                  : !agent.online
                    ? 'warning'
                    : authBad
                      ? 'danger'
                      : agent.activeCards.length
                        ? 'accent'
                        : 'success';

                return (
                  <div
                    key={agent.id}
                    className={`agent-card balanced ${authBad ? 'is-auth-error' : isRunning ? 'is-running' : agent.online ? 'is-online' : 'is-offline'}`}
                  >
                    {isRunning && <span className="running-orbit-ring" aria-hidden="true" />}
                    <div className="agent-card-top nowrap">
                      <div className="agent-card-id">
                        {isRunning ? <span className="pulse-dot" /> : <span className={`dot ${dotClass}`} />}
                        <ActorMark variant={agent.driver} size="sm" />
                        {editingAgentId === agent.id ? (
                          <form className="agent-rename-form" onSubmit={e => void saveRename(agent, e)}>
                            <input
                              type="text"
                              className="agent-rename-input"
                              value={editingName}
                              maxLength={60}
                              placeholder={t('agent.renamePlaceholder')}
                              disabled={pending}
                              autoFocus
                              onChange={e => setEditingName(e.target.value)}
                            />
                            <button
                              type="submit"
                              className="icon-btn agent-action-btn"
                              aria-label={t('agent.renameSave')}
                              disabled={pending || !editingName.trim()}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn agent-action-btn"
                              aria-label={t('agent.renameCancel')}
                              disabled={pending}
                              onClick={() => setEditingAgentId(null)}
                            >
                              <X size={14} />
                            </button>
                          </form>
                        ) : (
                          <>
                            <strong className="agent-name">{agent.name}</strong>
                            {isDefault && (
                              <span className="default-badge">
                                <Star size={10} fill="currentColor" /> {t('agent.defaultBadge')}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      {editingAgentId !== agent.id && (
                        <div className="agent-card-actions">
                          <button
                            type="button"
                            className="icon-btn agent-action-btn has-tooltip"
                            data-tooltip={t('agent.renameAgent')}
                            aria-label={t('agent.renameAgent')}
                            disabled={pending}
                            onClick={() => startRename(agent)}
                          >
                            <Pencil size={15} />
                          </button>
                          {currentProject && (
                            <button
                              type="button"
                              className={`icon-btn agent-action-btn has-tooltip ${isDefault ? 'star-active' : ''}`}
                              data-tooltip={isDefault ? t('agent.defaultTooltipCurrent') : t('agent.defaultTooltipSet')}
                              aria-label={isDefault ? t('agent.defaultAriaCurrent') : t('agent.defaultAriaSet')}
                              disabled={pending || isDefault}
                              onClick={() => void setAsDefault(agent)}
                            >
                              <Star size={16} fill={isDefault ? 'currentColor' : 'none'} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn agent-action-btn has-tooltip"
                            data-tooltip={agent.enabled ? t('agent.pauseAccepting') : t('agent.resumeAccepting')}
                            aria-label={agent.enabled ? t('agent.pauseAccepting') : t('agent.resumeAccepting')}
                            disabled={pending}
                            onClick={() => void toggleEnabled(agent)}
                          >
                            {agent.enabled ? <Pause size={16} /> : <Play size={16} />}
                          </button>
                          <button
                            type="button"
                            className="icon-btn agent-action-btn danger has-tooltip tooltip-right"
                            data-tooltip={t('agent.removeAgent')}
                            aria-label={t('agent.removeAgent')}
                            disabled={pending}
                            onClick={() => void remove(agent)}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="agent-status-line">
                      <span className={`status-chip ${agent.online ? 'ok' : 'warn'}`}>
                        {agent.online ? t('common.online') : t('common.offline')}
                      </span>
                      <span
                        className={`status-chip ${authBad ? 'err' : agent.loginState === 'logged_in' ? 'ok' : 'neutral'}`}
                      >
                        {t(`agent.login.${agent.loginState}`)}
                      </span>
                      {!agent.enabled ? (
                        <span className="status-chip neutral">{t('agent.statusPaused')}</span>
                      ) : agent.activeCards.length > 0 ? (
                        <span className="status-chip busy">
                          {t('agent.statusBusy', { count: agent.activeCards.length })}
                        </span>
                      ) : (
                        <span className="status-chip neutral">{t('agent.statusIdle')}</span>
                      )}
                    </div>

                    <div
                      className="agent-sub-meta"
                      title={[driverLabels[agent.driver], authModeLabel, agent.hostLabel].filter(Boolean).join(' · ')}
                    >
                      {shouldShowDriverBadge(agent.name, agent.driver) && (
                        <span className="driver-badge xs">{driverLabels[agent.driver]}</span>
                      )}
                      <span>
                        {shouldShowDriverBadge(agent.name, agent.driver) ? `· ${authModeLabel}` : authModeLabel}
                      </span>
                      {agent.hostLabel && <span className="agent-host">· {agent.hostLabel}</span>}
                    </div>

                    {authBad && agent.loginMessage && <p className="agent-err-msg">{agent.loginMessage}</p>}

                    {agent.activeCards.length > 0 && (
                      <div className="agent-active-list">
                        {agent.activeCards.map(c => (
                          <button
                            key={c.cardId}
                            type="button"
                            className="active-card-chip"
                            onClick={() => {
                              onOpenCard(c.cardId);
                              onClose();
                            }}
                          >
                            <span className="pulse-dot" />
                            <span>{c.title}</span>
                            {c.activityText && <small>· {c.activityText}</small>}
                          </button>
                        ))}
                      </div>
                    )}

                    {waitingLogin && loginReq && (
                      <div className="device-login-box">
                        <p>
                          {loginReq.status === 'waiting_user'
                            ? t('agent.deviceLoginWaiting')
                            : t('agent.deviceLoginPreparing')}
                        </p>
                        {loginReq.verificationUri && (
                          <a href={loginReq.verificationUri} target="_blank" rel="noreferrer">
                            {loginReq.verificationUri}
                          </a>
                        )}
                        {loginReq.userCode && <div className="device-code">{loginReq.userCode}</div>}
                        <button
                          type="button"
                          className="btn ghost xs"
                          disabled={pending}
                          onClick={() => void cancelDeviceLogin(agent)}
                        >
                          {t('agent.cancelLogin')}
                        </button>
                      </div>
                    )}

                    {agent.authMode === 'device_flow' &&
                      agent.online &&
                      !waitingLogin &&
                      agent.loginState !== 'logged_in' && (
                        <div className="agent-login-footer">
                          <button
                            type="button"
                            className="btn xs primary"
                            disabled={pending}
                            onClick={() => void startDeviceLogin(agent)}
                          >
                            <KeyRound size={12} /> {t('agent.startDeviceLogin')}
                          </button>
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          )}

          <p className="drawer-foot-hint">{t('agent.footHint')}</p>
        </div>

        <ConfirmDialog
          open={Boolean(removingAgent)}
          title={t('agent.removeAgent')}
          description={removingAgent ? t('agent.removeConfirmDesc', { name: removingAgent.name }) : ''}
          confirmLabel={t('agent.removeAgent')}
          tone="danger"
          pending={pending}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemovingAgent(null)}
        />
      </aside>
    </div>
  );
}
