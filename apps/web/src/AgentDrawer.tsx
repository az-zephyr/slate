import {
  AGENT_DEFAULT_NAME_POOL,
  type AgentConfig,
  type AgentDriverModelsResponse,
  type AgentDriversResponse,
  type AgentInfo,
  type AgentRedetectInstanceRef,
  type AgentRedetectResult,
  type AgentSpawnResult,
  type DriverType,
  driverLabels,
  type Project,
} from '@slate/contracts';
import { KeyRound, Pause, Play, Plus, RefreshCw, Shuffle, SlidersHorizontal, Star, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AgentConfigFields,
  type DriverModelProbeState,
  formatAgentConfigSummary,
  normalizeConfigDraft,
} from './AgentConfigFields';
import { api } from './api';
import { ActorMark, DriverGlyph } from './BrandMarks';
import { ConfirmDialog } from './ConfirmDialog';
import { joinLocaleList, type Locale, type TranslateFn, useI18n } from './i18n';

const ALL_DRIVERS: readonly DriverType[] = ['codex', 'claude-code', 'antigravity', 'pi-agent'];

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

function formatInstanceList(items: AgentRedetectInstanceRef[], locale: Locale): string {
  return joinLocaleList(
    items.map(item => item.name),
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
  const sep = locale === 'en' ? '; ' : '；';
  const colon = locale === 'en' ? ': ' : '：';

  if (result.instances) {
    const inst = result.instances;
    const parts: string[] = [t('agent.redetectDetected', { drivers: formatDriverList(result.detected, locale) })];
    if (inst.reconnected.length > 0) {
      parts.push(t('agent.redetectReconnected', { instances: formatInstanceList(inst.reconnected, locale) }));
    }
    if (inst.created.length > 0) {
      parts.push(t('agent.redetectCreated', { instances: formatInstanceList(inst.created, locale) }));
    }
    if (inst.pending.length > 0) {
      parts.push(t('agent.redetectInstancesPending', { instances: formatInstanceList(inst.pending, locale) }));
    }
    if (
      inst.reconnected.length === 0 &&
      inst.created.length === 0 &&
      inst.pending.length === 0 &&
      inst.failed.length === 0
    ) {
      if (inst.alreadyRunning.length > 0) {
        parts.push(t('agent.redetectAllInstancesRunning', { count: inst.alreadyRunning.length }));
      } else {
        parts.push(t('agent.redetectNoInstancesHint'));
      }
    }
    const error = inst.failed.map(f => `${f.name} (${driverLabels[f.driver]})${colon}${f.message}`).join(sep);
    return { notice: parts.join(sep), error };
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
  const error = result.failed.map(f => `${driverLabels[f.driver]}${colon}${f.message}`).join(sep);
  return { notice: parts.join(sep), error };
}

function pickSuggestedShortName(agents: AgentInfo[], exclude?: string): string {
  const taken = new Set<string>();
  for (const agent of agents) {
    const trimmed = agent.name.trim();
    if (trimmed) taken.add(trimmed.toLowerCase());
  }
  const excludeKey = exclude?.trim().toLowerCase();
  const pickRandom = (list: readonly string[]) => list[Math.floor(Math.random() * list.length)]!;

  const baseCandidates = AGENT_DEFAULT_NAME_POOL.filter(n => !taken.has(n.toLowerCase()));
  if (baseCandidates.length > 0) {
    const distinct = excludeKey ? baseCandidates.filter(n => n.toLowerCase() !== excludeKey) : baseCandidates;
    return pickRandom(distinct.length > 0 ? distinct : baseCandidates);
  }
  for (let suffix = 2; ; suffix += 1) {
    const suffixed = AGENT_DEFAULT_NAME_POOL.map(n => `${n} #${suffix}`).filter(n => !taken.has(n.toLowerCase()));
    if (suffixed.length > 0) {
      const distinct = excludeKey ? suffixed.filter(n => n.toLowerCase() !== excludeKey) : suffixed;
      return pickRandom(distinct.length > 0 ? distinct : suffixed);
    }
  }
}

export function AgentDrawer({ open, onClose, agents, currentProject, onRefresh, onOpenCard }: AgentDrawerProps) {
  const { locale, t } = useI18n();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [redetecting, setRedetecting] = useState(false);
  const [removingAgent, setRemovingAgent] = useState<AgentInfo | null>(null);

  // Create new agent panel state ('top' = drawer header button, DriverType = inline inside that driver group)
  const [createAnchor, setCreateAnchor] = useState<'top' | DriverType | null>(null);
  const drawerBodyRef = useRef<HTMLDivElement | null>(null);
  const [driversInfo, setDriversInfo] = useState<AgentDriversResponse | null>(null);
  const [loadingDrivers, setLoadingDrivers] = useState(false);
  const [createDriver, setCreateDriver] = useState<DriverType>('codex');
  const [createName, setCreateName] = useState('');
  const [createConfig, setCreateConfig] = useState<AgentConfig>({});

  // Inline edit panel state (1 agent at a time)
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editConfig, setEditConfig] = useState<AgentConfig>({});

  // Cached per-driver probed models
  const [modelProbes, setModelProbes] = useState<Partial<Record<DriverType, DriverModelProbeState>>>({});

  const fetchDriverModels = useCallback(async (driver: DriverType, refresh = false) => {
    setModelProbes(prev => {
      const existing = prev[driver];
      if (!refresh && existing && (existing.loading || existing.data)) return prev;
      return { ...prev, [driver]: { loading: true, data: existing?.data } };
    });
    try {
      const qs = refresh ? '?refresh=true' : '';
      const data = await api<AgentDriverModelsResponse>(`/agents/drivers/${driver}/models${qs}`);
      setModelProbes(prev => ({ ...prev, [driver]: { loading: false, data } }));
    } catch {
      setModelProbes(prev => ({
        ...prev,
        [driver]: { loading: false, data: { driver, supported: false, models: [] } },
      }));
    }
  }, []);

  useEffect(() => {
    if (!open || driversInfo) return;
    let cancelled = false;
    setLoadingDrivers(true);
    void api<AgentDriversResponse>('/agents/drivers')
      .then(info => {
        if (!cancelled) setDriversInfo(info);
      })
      .catch(() => {
        /* non-fatal: user can retry via Redetect or New */
      })
      .finally(() => {
        if (!cancelled) setLoadingDrivers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, driversInfo]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (removingAgent) return;
      e.preventDefault();
      if (editingAgentId) {
        setEditingAgentId(null);
        return;
      }
      if (createAnchor) {
        setCreateAnchor(null);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, removingAgent, editingAgentId, createAnchor, onClose]);

  if (!open) return null;

  async function openCreateForm(preferredDriver?: DriverType) {
    const nextAnchor: 'top' | DriverType = preferredDriver ?? 'top';
    if (createAnchor === nextAnchor) {
      setCreateAnchor(null);
      return;
    }
    setEditingAgentId(null);
    setCreateAnchor(nextAnchor);
    if (nextAnchor === 'top') {
      drawerBodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setError('');
    setNotice('');
    setCreateName(pickSuggestedShortName(agents));
    setCreateConfig({});
    if (driversInfo) {
      const targetDriver =
        preferredDriver && driversInfo.installed.includes(preferredDriver)
          ? preferredDriver
          : driversInfo.installed.includes(createDriver)
            ? createDriver
            : (driversInfo.installed[0] ?? driversInfo.all[0] ?? 'codex');
      setCreateDriver(targetDriver);
      void fetchDriverModels(targetDriver);
      return;
    }
    setLoadingDrivers(true);
    try {
      const info = await api<AgentDriversResponse>('/agents/drivers');
      setDriversInfo(info);
      const initialDriver =
        preferredDriver && info.installed.includes(preferredDriver)
          ? preferredDriver
          : (info.installed[0] ?? info.all[0] ?? 'codex');
      setCreateDriver(initialDriver);
      void fetchDriverModels(initialDriver);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.loadDriversFailed'));
    } finally {
      setLoadingDrivers(false);
    }
  }

  function selectCreateDriver(driver: DriverType) {
    setCreateDriver(driver);
    setCreateConfig({});
    void fetchDriverModels(driver);
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    setNotice('');
    try {
      const normalizedConfig = normalizeConfigDraft(createConfig, createDriver);
      const trimmedName = createName.trim();
      const result = await api<AgentSpawnResult>('/agents/spawn', {
        method: 'POST',
        body: JSON.stringify({
          driver: createDriver,
          ...(trimmedName ? { name: trimmedName } : {}),
          ...(Object.keys(normalizedConfig).length > 0 ? { config: normalizedConfig } : {}),
        }),
      });
      setCreateAnchor(null);
      setCreateName('');
      setCreateConfig({});
      setNotice(
        result.started
          ? t('agent.createSuccess', { name: result.agent.name })
          : result.message || t('agent.createSuccessManual', { name: result.agent.name }),
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agent.createFailed'));
    } finally {
      setPending(false);
    }
  }

  function openEditForm(agent: AgentInfo) {
    if (editingAgentId === agent.id) {
      setEditingAgentId(null);
      return;
    }
    setCreateAnchor(null);
    setEditingAgentId(agent.id);
    setEditName(agent.name);
    setEditConfig({ ...(agent.config ?? {}) });
    setError('');
    void fetchDriverModels(agent.driver);
  }

  async function submitEdit(e: React.FormEvent, agent: AgentInfo) {
    e.preventDefault();
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setError(t('agent.nameRequired'));
      return;
    }
    setPending(true);
    setError('');
    setNotice('');
    try {
      const normalizedConfig = normalizeConfigDraft(editConfig, agent.driver);
      await api(`/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: trimmedName,
          config: normalizedConfig,
        }),
      });
      setEditingAgentId(null);
      setNotice(t('agent.saveSuccess', { name: trimmedName }));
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
      const [refreshedDrivers] = await Promise.all([
        api<AgentDriversResponse>('/agents/drivers').catch(() => null),
        onRefresh(),
      ]);
      if (refreshedDrivers) {
        setDriversInfo(refreshedDrivers);
      } else {
        setDriversInfo(prev =>
          prev
            ? { ...prev, installed: [...result.detected] }
            : {
                installed: [...result.detected],
                all: [...ALL_DRIVERS],
                totalAgents: agents.length,
                maxAgentsTotal: 20,
              },
        );
      }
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

  const allDrivers = driversInfo?.all ?? ALL_DRIVERS;
  const installedSet = new Set<DriverType>(driversInfo ? driversInfo.installed : agents.map(a => a.driver));
  const agentsByDriver = new Map<DriverType, AgentInfo[]>();
  for (const agent of agents) {
    const list = agentsByDriver.get(agent.driver) ?? [];
    list.push(agent);
    agentsByDriver.set(agent.driver, list);
  }
  const visibleGroupDrivers: DriverType[] = [
    ...allDrivers.filter(d => installedSet.has(d) && (agentsByDriver.get(d)?.length ?? 0) > 0),
    ...allDrivers.filter(d => installedSet.has(d) && (agentsByDriver.get(d)?.length ?? 0) === 0),
    ...allDrivers.filter(d => !installedSet.has(d) && (agentsByDriver.get(d)?.length ?? 0) > 0),
  ];

  function jumpToDriverGroup(driver: DriverType) {
    document.getElementById(`agent-driver-group-${driver}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderCreateForm(inlineDriver?: DriverType) {
    const activeDriver = inlineDriver ?? createDriver;
    return (
      <form className="agent-form-card" onSubmit={e => void submitCreate(e)}>
        <div className="agent-form-card-head">
          <strong>
            {inlineDriver
              ? t('agent.driverGroupAddTooltip', { driver: driverLabels[inlineDriver] })
              : t('agent.createTitle')}
          </strong>
          {driversInfo && (
            <span className="agent-quota-hint">
              {agents.length} / {driversInfo.maxAgentsTotal}
            </span>
          )}
        </div>

        {loadingDrivers ? (
          <p className="agent-field-hint">{t('agent.loadingDrivers')}</p>
        ) : driversInfo && driversInfo.installed.length === 0 ? (
          <p className="agent-err-msg">{t('agent.noInstalledDrivers')}</p>
        ) : (
          <>
            {!inlineDriver && (
              <div className="agent-form-field">
                <span className="agent-field-label">{t('agent.driverLabel')}</span>
                <div className="agent-driver-grid" role="group" aria-label={t('agent.driverLabel')}>
                  {(driversInfo?.all ?? ALL_DRIVERS).map(driver => {
                    const installed = !driversInfo || driversInfo.installed.includes(driver);
                    const selected = activeDriver === driver;
                    return (
                      <button
                        key={driver}
                        type="button"
                        className={`agent-driver-option ${selected ? 'selected' : ''}`}
                        disabled={!installed || pending}
                        onClick={() => selectCreateDriver(driver)}
                      >
                        <ActorMark variant={driver} size="sm" />
                        <span>{driverLabels[driver]}</span>
                        {!installed && <small>{t('agent.driverNotInstalled')}</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="agent-form-field">
              <div className="agent-field-header">
                <label className="agent-field-label" htmlFor="agent-create-name">
                  {t('agent.nameLabel')}
                </label>
                <button
                  type="button"
                  className="agent-field-refresh"
                  disabled={pending}
                  onClick={() => setCreateName(pickSuggestedShortName(agents, createName))}
                  title={t('agent.shuffleName')}
                >
                  <Shuffle size={11} />
                  <span>{t('agent.shuffleName')}</span>
                </button>
              </div>
              <input
                id="agent-create-name"
                type="text"
                className="agent-form-input"
                value={createName}
                disabled={pending}
                maxLength={200}
                placeholder={t('agent.createNamePlaceholder')}
                onChange={e => setCreateName(e.target.value)}
              />
            </div>

            <AgentConfigFields
              key={`create-${activeDriver}`}
              driver={activeDriver}
              value={createConfig}
              onChange={setCreateConfig}
              probe={modelProbes[activeDriver]}
              onRefreshModels={() => void fetchDriverModels(activeDriver, true)}
              disabled={pending}
            />

            <div className="agent-form-actions">
              <button type="button" className="btn ghost xs" disabled={pending} onClick={() => setCreateAnchor(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="btn primary xs"
                disabled={pending || !driversInfo?.installed.includes(activeDriver)}
              >
                {pending ? t('agent.creating') : t('agent.createConfirm')}
              </button>
            </div>
          </>
        )}
      </form>
    );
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
              className={`btn ${createAnchor !== null || editingAgentId !== null || agents.length === 0 ? 'ghost' : 'primary'} xs has-tooltip`}
              data-tooltip={t('agent.createTooltip')}
              disabled={pending || redetecting}
              onClick={() => void openCreateForm()}
            >
              <Plus size={14} />
              {t('agent.createBtn')}
            </button>
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip={t('agent.redetectTooltip')}
              disabled={pending || redetecting}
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

        <div ref={drawerBodyRef} className="drawer-body compact-drawer-body">
          {error && <div className="banner danger">{error}</div>}
          {notice && <div className="banner info">{notice}</div>}

          <section className="agent-driver-overview" aria-label={t('agent.overviewTitle')}>
            <div className="agent-driver-overview-head">
              <span className="agent-overview-title">{t('agent.overviewTitle')}</span>
              {driversInfo && (
                <span className="agent-quota-hint">
                  {agents.length} / {driversInfo.maxAgentsTotal}
                </span>
              )}
            </div>
            <div className="agent-driver-summary-grid">
              {allDrivers.map(driver => {
                const installed = installedSet.has(driver);
                const count = agentsByDriver.get(driver)?.length ?? 0;
                const clickable = installed || count > 0;
                return (
                  <button
                    key={driver}
                    type="button"
                    className={`agent-driver-summary-item ${installed ? (count === 0 ? 'is-installed is-empty' : 'is-installed') : 'is-missing'}`}
                    title={
                      installed
                        ? `${driverLabels[driver]} (${count})`
                        : `${driverLabels[driver]} · ${t('agent.driverNotInstalled')}`
                    }
                    disabled={!clickable}
                    onClick={() => jumpToDriverGroup(driver)}
                  >
                    <DriverGlyph variant={driver} size={14} />
                    <span className="agent-driver-summary-name">{driverLabels[driver]}</span>
                    <span className="agent-driver-summary-count">{installed ? count : '–'}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {createAnchor === 'top' && renderCreateForm()}

          {visibleGroupDrivers.length === 0 && !loadingDrivers ? (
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
            <div className="agent-driver-groups">
              {visibleGroupDrivers.map(driver => {
                const groupAgents = agentsByDriver.get(driver) ?? [];
                const isInstalled = installedSet.has(driver);
                return (
                  <section
                    key={driver}
                    id={`agent-driver-group-${driver}`}
                    className="agent-driver-group"
                    aria-label={driverLabels[driver]}
                  >
                    <header className="agent-driver-group-head">
                      <div className="agent-driver-group-id">
                        <ActorMark variant={driver} size="sm" />
                        <h3 className="agent-driver-group-title">{driverLabels[driver]}</h3>
                        <span className="agent-driver-group-count">{groupAgents.length}</span>
                        {!isInstalled && <span className="status-chip warn">{t('agent.driverNotInstalled')}</span>}
                      </div>
                      {isInstalled && (
                        <button
                          type="button"
                          className="btn ghost xs has-tooltip tooltip-right"
                          data-tooltip={t('agent.driverGroupAddTooltip', { driver: driverLabels[driver] })}
                          disabled={pending || redetecting}
                          onClick={() => void openCreateForm(driver)}
                        >
                          <Plus size={12} />
                          {t('agent.createBtn')}
                        </button>
                      )}
                    </header>

                    {createAnchor === driver && renderCreateForm(driver)}

                    {groupAgents.length === 0 ? (
                      createAnchor === driver ? null : (
                        <div className="agent-group-empty">
                          <span>{t('agent.driverGroupEmpty')}</span>
                        </div>
                      )
                    ) : (
                      <div className="agent-cards">
                        {groupAgents.map(agent => {
                          const isDefault = currentProject?.defaultAgentId === agent.id;
                          const loginReq = agent.loginRequest;
                          const waitingLogin =
                            loginReq && ['pending', 'starting', 'waiting_user'].includes(loginReq.status);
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

                          const isEditing = editingAgentId === agent.id;
                          const configChips = formatAgentConfigSummary(agent.config);

                          return (
                            <div
                              key={agent.id}
                              className={`agent-card balanced ${authBad ? 'is-auth-error' : isRunning ? 'is-running' : agent.online ? 'is-online' : 'is-offline'}`}
                            >
                              {isRunning && <span className="running-orbit-ring" aria-hidden="true" />}
                              <div className="agent-card-top nowrap">
                                <div className="agent-card-id">
                                  {isRunning ? <span className="pulse-dot" /> : <span className={`dot ${dotClass}`} />}
                                  <strong className="agent-name">{agent.name}</strong>
                                  {isDefault && (
                                    <span className="default-badge">
                                      <Star size={10} fill="currentColor" /> {t('agent.defaultBadge')}
                                    </span>
                                  )}
                                </div>
                                <div className="agent-card-actions">
                                  <button
                                    type="button"
                                    className={`icon-btn agent-action-btn has-tooltip ${isEditing ? 'is-active' : ''}`}
                                    data-tooltip={t('agent.editTooltip')}
                                    aria-label={t('agent.editTooltip')}
                                    disabled={pending}
                                    onClick={() => openEditForm(agent)}
                                  >
                                    <SlidersHorizontal size={15} />
                                  </button>
                                  {currentProject && (
                                    <button
                                      type="button"
                                      className={`icon-btn agent-action-btn has-tooltip ${isDefault ? 'star-active' : ''}`}
                                      data-tooltip={
                                        isDefault ? t('agent.defaultTooltipCurrent') : t('agent.defaultTooltipSet')
                                      }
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
                                    data-tooltip={
                                      agent.enabled ? t('agent.pauseAccepting') : t('agent.resumeAccepting')
                                    }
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
                                title={[driverLabels[agent.driver], authModeLabel, agent.hostLabel]
                                  .filter(Boolean)
                                  .join(' · ')}
                              >
                                <span>{authModeLabel}</span>
                                {agent.hostLabel && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="agent-host">{agent.hostLabel}</span>
                                  </>
                                )}
                              </div>

                              {configChips.length > 0 && !isEditing && (
                                <div className="agent-config-chips">
                                  {configChips.map(chip => (
                                    <span key={chip} className="agent-config-chip">
                                      {chip}
                                    </span>
                                  ))}
                                </div>
                              )}

                              {isEditing && (
                                <form className="agent-inline-edit" onSubmit={e => void submitEdit(e, agent)}>
                                  <div className="agent-form-field">
                                    <label className="agent-field-label" htmlFor={`agent-edit-name-${agent.id}`}>
                                      {t('agent.nameLabel')}
                                    </label>
                                    <input
                                      id={`agent-edit-name-${agent.id}`}
                                      type="text"
                                      className="agent-form-input"
                                      value={editName}
                                      disabled={pending}
                                      maxLength={200}
                                      onChange={e => setEditName(e.target.value)}
                                    />
                                  </div>

                                  <AgentConfigFields
                                    key={`edit-${agent.id}`}
                                    driver={agent.driver}
                                    value={editConfig}
                                    onChange={setEditConfig}
                                    probe={modelProbes[agent.driver]}
                                    onRefreshModels={() => void fetchDriverModels(agent.driver, true)}
                                    disabled={pending}
                                  />

                                  <p className="agent-field-hint">{t('agent.configNextTurnHint')}</p>

                                  <div className="agent-form-actions">
                                    <button
                                      type="button"
                                      className="btn ghost xs"
                                      disabled={pending}
                                      onClick={() => setEditingAgentId(null)}
                                    >
                                      {t('common.cancel')}
                                    </button>
                                    <button type="submit" className="btn primary xs" disabled={pending}>
                                      {pending ? t('common.saving') : t('agent.saveConfig')}
                                    </button>
                                  </div>
                                </form>
                              )}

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
                                      className="btn xs"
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
                  </section>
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
