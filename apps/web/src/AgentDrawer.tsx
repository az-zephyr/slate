import { type AgentInfo, type DriverType, driverLabels, type Project } from '@slate/contracts';
import { KeyRound, Pause, Play, Plus, Star, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api } from './api';
import { ActorMark, DriverGlyph, shouldShowDriverBadge } from './BrandMarks';
import { ConfirmDialog } from './ConfirmDialog';
import { Select } from './Select';

interface AgentDrawerProps {
  open: boolean;
  onClose: () => void;
  agents: AgentInfo[];
  currentProject: Project | null;
  onRefresh: () => Promise<void>;
  onOpenCard: (cardId: string) => void;
}

const LOGIN_LABELS: Record<AgentInfo['loginState'], string> = {
  logged_in: '已登录',
  logged_out: '未登录',
  expired: '登录已失效',
  error: '认证异常',
  unknown: '待检测',
};

export function AgentDrawer({ open, onClose, agents, currentProject, onRefresh, onOpenCard }: AgentDrawerProps) {
  const [creating, setCreating] = useState(false);
  const [driver, setDriver] = useState<DriverType>('codex');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [newlyCreated, setNewlyCreated] = useState<{ name: string; driver: DriverType } | null>(null);
  const [removingAgent, setRemovingAgent] = useState<AgentInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (removingAgent) return;
      e.preventDefault();
      if (creating) {
        setCreating(false);
        setError('');
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, creating, removingAgent, onClose]);

  if (!open) return null;

  async function register(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    try {
      const displayName = name.trim() || driverLabels[driver];
      await api('/agents', {
        method: 'POST',
        body: JSON.stringify({ name: displayName, driver, projectId: null }),
      });
      setNewlyCreated({ name: displayName, driver });
      setName('');
      setCreating(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败');
    } finally {
      setPending(false);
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
      setError(err instanceof Error ? err.message : '更新失败');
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
      setError(err instanceof Error ? err.message : '设置默认 Agent 失败');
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
      setError(err instanceof Error ? err.message : '移除失败');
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
      setError(err instanceof Error ? err.message : '发起登录失败');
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
      setError(err instanceof Error ? err.message : '取消失败');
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
        aria-label="本机 CLI Agent 管理"
        onClick={e => e.stopPropagation()}
      >
        <header className="drawer-header">
          <div className="drawer-header-title">
            <DriverGlyph variant="agents" size={17} />
            <h2>本机 Agent</h2>
            <span className="pill-count">{agents.length}</span>
          </div>
          <div className="drawer-header-actions">
            <button
              type="button"
              className="btn ghost xs has-tooltip"
              data-tooltip="手动注册新的本机 CLI"
              onClick={() => {
                setCreating(v => !v);
                setError('');
              }}
            >
              <Plus size={14} /> 注册
            </button>
            <button
              type="button"
              className="icon-btn has-tooltip tooltip-right"
              data-tooltip="关闭 (Esc)"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="drawer-body compact-drawer-body">
          {error && <div className="banner danger">{error}</div>}

          {newlyCreated && (
            <div className="banner info">
              已注册「{newlyCreated.name}」，终端运行：
              <code>
                pnpm start:agent --driver {newlyCreated.driver} --name "{newlyCreated.name}"
              </code>
            </div>
          )}

          {creating && (
            <form className="inline-form" onSubmit={e => void register(e)}>
              <div className="form-row">
                <div className="field">
                  <span>驱动</span>
                  <Select
                    aria-label="驱动"
                    value={driver}
                    onChange={setDriver}
                    options={[
                      { value: 'codex', label: 'Codex' },
                      { value: 'claude-code', label: 'Claude Code' },
                      { value: 'antigravity', label: 'Antigravity' },
                    ]}
                  />
                </div>
                <label className="field">
                  <span>名称</span>
                  <input value={name} onChange={e => setName(e.target.value)} placeholder={driverLabels[driver]} />
                </label>
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn ghost xs"
                  onClick={() => {
                    setCreating(false);
                    setError('');
                  }}
                >
                  取消
                </button>
                <button type="submit" className="btn primary xs" disabled={pending}>
                  确认
                </button>
              </div>
            </form>
          )}

          {agents.length === 0 ? (
            <div className="empty-state">
              <p>还没有已接入的本机 Agent。</p>
              <p className="muted xs">
                运行 <code>pnpm start:local</code> 会自动探测并接入。
              </p>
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
                    ? '设备授权'
                    : agent.authMode === 'api_key'
                      ? 'API Key'
                      : '本机登录态';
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
                    className={`agent-card balanced ${authBad ? 'is-auth-error' : agent.online ? 'is-online' : 'is-offline'}`}
                  >
                    <div className="agent-card-top nowrap">
                      <div className="agent-card-id">
                        <span className={`dot ${dotClass}`} />
                        <ActorMark variant={agent.driver} size="sm" />
                        <strong className="agent-name">{agent.name}</strong>
                        {isDefault && (
                          <span className="default-badge">
                            <Star size={10} fill="currentColor" /> 默认 Agent
                          </span>
                        )}
                      </div>
                      <div className="agent-card-actions">
                        {currentProject && (
                          <button
                            type="button"
                            className={`icon-btn agent-action-btn has-tooltip ${isDefault ? 'star-active' : ''}`}
                            data-tooltip={isDefault ? '当前工作空间默认 Agent' : '设为工作空间默认 Agent'}
                            aria-label={isDefault ? '当前默认 Agent' : '设为默认 Agent'}
                            disabled={pending || isDefault}
                            onClick={() => void setAsDefault(agent)}
                          >
                            <Star size={16} fill={isDefault ? 'currentColor' : 'none'} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn agent-action-btn has-tooltip"
                          data-tooltip={agent.enabled ? '暂停接单' : '恢复接单'}
                          aria-label={agent.enabled ? '暂停接单' : '恢复接单'}
                          disabled={pending}
                          onClick={() => void toggleEnabled(agent)}
                        >
                          {agent.enabled ? <Pause size={16} /> : <Play size={16} />}
                        </button>
                        <button
                          type="button"
                          className="icon-btn agent-action-btn danger has-tooltip tooltip-right"
                          data-tooltip="移除 Agent"
                          aria-label="移除 Agent"
                          disabled={pending}
                          onClick={() => void remove(agent)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>

                    <div className="agent-status-line">
                      <span className={`status-chip ${agent.online ? 'ok' : 'warn'}`}>
                        {agent.online ? '在线' : '离线'}
                      </span>
                      <span
                        className={`status-chip ${authBad ? 'err' : agent.loginState === 'logged_in' ? 'ok' : 'neutral'}`}
                      >
                        {LOGIN_LABELS[agent.loginState]}
                      </span>
                      {!agent.enabled ? (
                        <span className="status-chip neutral">已暂停接单</span>
                      ) : agent.activeCards.length > 0 ? (
                        <span className="status-chip busy">执行中 ({agent.activeCards.length})</span>
                      ) : (
                        <span className="status-chip neutral">空闲可接单</span>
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
                        <p>{loginReq.status === 'waiting_user' ? '请打开链接并输入验证码：' : '正在准备登录…'}</p>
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
                          取消登录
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
                            <KeyRound size={12} /> 发起设备登录
                          </button>
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          )}

          <p className="drawer-foot-hint">
            启动时自动识别已装 CLI；新装后可运行 <code>pnpm start:agents</code> 刷新。
          </p>
        </div>

        <ConfirmDialog
          open={Boolean(removingAgent)}
          title="移除 Agent"
          description={removingAgent ? `移除「${removingAgent.name}」后将不再响应 @ 提及，需重新接入。` : ''}
          confirmLabel="移除 Agent"
          tone="danger"
          pending={pending}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemovingAgent(null)}
        />
      </aside>
    </div>
  );
}
