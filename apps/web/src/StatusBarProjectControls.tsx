import { type AgentInfo, driverLabels, type Project } from '@slate/contracts';
import { Check, FolderGit2, Star } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface StatusBarProjectControlsProps {
  project: Project;
  agents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  onUpdateRootPath: (rootPath: string) => Promise<void>;
  onUpdateDefaultAgent: (agentId: string | null) => Promise<void>;
  onOpenAgents: () => void;
}

type ActivePopover = 'rootPath' | 'defaultAgent' | null;

export function StatusBarProjectControls({
  project,
  agents,
  defaultAgent,
  onUpdateRootPath,
  onUpdateDefaultAgent,
  onOpenAgents,
}: StatusBarProjectControlsProps) {
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [rootPathDraft, setRootPathDraft] = useState(project.rootPath);
  const [saving, setSaving] = useState(false);
  const [popoverError, setPopoverError] = useState('');

  const wrapRef = useRef<HTMLDivElement>(null);
  const rootTriggerRef = useRef<HTMLButtonElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);

  const eligibleAgents = useMemo(
    () => agents.filter(a => !a.projectId || a.projectId === project.id),
    [agents, project.id],
  );

  const closePopover = useCallback((restoreFocusTo?: ActivePopover) => {
    setOpenPopover(null);
    setPopoverError('');
    if (restoreFocusTo === 'rootPath') rootTriggerRef.current?.focus();
    else if (restoreFocusTo === 'defaultAgent') agentTriggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (saving) return;
      if (wrapRef.current?.contains(e.target as Node)) return;
      closePopover();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (saving) return;
      closePopover(openPopover);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover, saving, closePopover]);

  function toggleRootPathPopover() {
    if (saving) return;
    if (openPopover === 'rootPath') {
      closePopover();
      return;
    }
    setRootPathDraft(project.rootPath);
    setPopoverError('');
    setOpenPopover('rootPath');
  }

  function toggleDefaultAgentPopover() {
    if (saving) return;
    setPopoverError('');
    setOpenPopover(prev => (prev === 'defaultAgent' ? null : 'defaultAgent'));
  }

  async function submitRootPath(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const nextPath = rootPathDraft.trim();
    if (nextPath === project.rootPath.trim()) {
      closePopover('rootPath');
      return;
    }
    setSaving(true);
    setPopoverError('');
    try {
      await onUpdateRootPath(nextPath);
      closePopover('rootPath');
    } catch (err) {
      setPopoverError(err instanceof Error ? err.message : '更新工作目录失败');
    } finally {
      setSaving(false);
    }
  }

  async function pickDefaultAgent(agentId: string | null) {
    if (saving) return;
    if (project.defaultAgentId === agentId) {
      closePopover('defaultAgent');
      return;
    }
    setSaving(true);
    setPopoverError('');
    try {
      await onUpdateDefaultAgent(agentId);
      closePopover('defaultAgent');
    } catch (err) {
      setPopoverError(err instanceof Error ? err.message : '切换默认 Agent 失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div ref={wrapRef} className="status-project-controls">
      <div className="status-popover-wrap">
        <button
          ref={rootTriggerRef}
          type="button"
          className={`status-bar-item ${openPopover === 'rootPath' ? 'active' : 'has-tooltip tooltip-top tooltip-left'} ${project.rootPath ? '' : 'muted'}`}
          data-tooltip={
            openPopover === 'rootPath'
              ? undefined
              : project.rootPath
                ? `工作目录：${project.rootPath}（点击修改）`
                : '点击绑定本机工作目录'
          }
          aria-haspopup="dialog"
          aria-expanded={openPopover === 'rootPath'}
          onClick={toggleRootPathPopover}
        >
          <FolderGit2 size={12} />
          <span className="status-bar-text">
            {project.rootPath ? project.rootPath.split('/').slice(-2).join('/') : '沙箱目录 · 点击绑定仓库'}
          </span>
        </button>

        {openPopover === 'rootPath' && (
          <form
            role="dialog"
            aria-label="修改本机工作目录"
            className="status-popover-panel root-path"
            onSubmit={e => void submitRootPath(e)}
          >
            <div className="status-popover-head">
              <span>本机工作目录</span>
            </div>
            <label className="field">
              <input
                autoFocus
                value={rootPathDraft}
                onChange={e => {
                  setRootPathDraft(e.target.value);
                  if (popoverError) setPopoverError('');
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                    e.preventDefault();
                  }
                }}
                placeholder="/path/to/your-project"
                disabled={saving}
              />
              <small className="field-hint">填写本机代码目录或 Git 仓库路径；留空则使用默认沙箱。</small>
            </label>
            {popoverError && (
              <div className="status-popover-error" role="alert">
                {popoverError}
              </div>
            )}
            <div className="status-popover-actions">
              <button type="button" className="btn ghost xs" disabled={saving} onClick={() => closePopover('rootPath')}>
                取消
              </button>
              <button type="submit" className="btn primary xs" disabled={saving}>
                {saving ? '保存中…' : '保存路径'}
              </button>
            </div>
          </form>
        )}
      </div>

      <span className="status-bar-sep" aria-hidden="true" />

      <div className="status-popover-wrap">
        <button
          ref={agentTriggerRef}
          type="button"
          className={`status-bar-item ${openPopover === 'defaultAgent' ? 'active' : 'has-tooltip tooltip-top'} ${defaultAgent ? '' : 'muted'}`}
          data-tooltip={openPopover === 'defaultAgent' ? undefined : '点击切换项目默认 Agent'}
          aria-haspopup="dialog"
          aria-expanded={openPopover === 'defaultAgent'}
          onClick={toggleDefaultAgentPopover}
        >
          <Star
            size={12}
            fill={defaultAgent ? 'currentColor' : 'none'}
            className={defaultAgent ? 'status-star-icon' : ''}
          />
          <span className="status-bar-text">
            {defaultAgent ? `默认 Agent：${defaultAgent.name}` : '默认 Agent：未设置'}
          </span>
        </button>

        {openPopover === 'defaultAgent' && (
          <div role="dialog" aria-label="切换默认 Agent" className="status-popover-panel default-agent">
            <div className="status-popover-head stack">
              <div className="status-popover-head-row">
                <span>默认 Agent</span>
                {project.defaultAgentId && (
                  <button
                    type="button"
                    className="text-link xs"
                    disabled={saving}
                    onClick={() => void pickDefaultAgent(null)}
                  >
                    取消默认
                  </button>
                )}
              </div>
              <small className="status-popover-sub">建卡未 @ 指定时自动接手</small>
            </div>
            {popoverError && (
              <div className="status-popover-error" role="alert">
                {popoverError}
              </div>
            )}
            {eligibleAgents.length > 0 ? (
              <div className="status-popover-list" role="listbox" aria-label="选择默认 Agent">
                {eligibleAgents.map(a => {
                  const isSelected = project.defaultAgentId === a.id;
                  const driverLabel = driverLabels[a.driver];
                  const showDriverMeta = driverLabel.toLowerCase() !== a.name.trim().toLowerCase();
                  return (
                    <button
                      key={a.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={saving}
                      className={`status-popover-option ${isSelected ? 'selected' : ''}`}
                      onClick={() => void pickDefaultAgent(a.id)}
                    >
                      <span className="status-popover-option-main">
                        <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                        <span className="status-popover-option-name">{a.name}</span>
                        {showDriverMeta && <span className="status-popover-option-meta">{driverLabel}</span>}
                      </span>
                      {isSelected && <Check size={14} className="ui-select-check" />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="status-popover-empty">
                <span>暂无可用的 Agent</span>
                <button
                  type="button"
                  className="text-link xs"
                  disabled={saving}
                  onClick={() => {
                    closePopover();
                    onOpenAgents();
                  }}
                >
                  去接入
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
