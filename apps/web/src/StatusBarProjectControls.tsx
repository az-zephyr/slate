import { type AgentInfo, driverLabels, type Project } from '@slate/contracts';
import { Check, Folder, FolderOpen, Star } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pickLocalDirectory } from './api';
import { DriverGlyph } from './BrandMarks';

interface StatusBarProjectControlsProps {
  project: Project;
  agents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  onUpdateRootPath: (rootPath: string) => Promise<void>;
  onUpdateDefaultAgent: (agentId: string) => Promise<void>;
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
  const [picking, setPicking] = useState(false);
  const [popoverError, setPopoverError] = useState('');
  const busy = saving || picking;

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
      if (busy) return;
      if (wrapRef.current?.contains(e.target as Node)) return;
      closePopover();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (busy) return;
      closePopover(openPopover);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover, busy, closePopover]);

  function toggleRootPathPopover() {
    if (busy) return;
    if (openPopover === 'rootPath') {
      closePopover();
      return;
    }
    setRootPathDraft(project.rootPath);
    setPopoverError('');
    setOpenPopover('rootPath');
  }

  function toggleDefaultAgentPopover() {
    if (busy) return;
    setPopoverError('');
    setOpenPopover(prev => (prev === 'defaultAgent' ? null : 'defaultAgent'));
  }

  async function handlePickDirectory() {
    if (busy) return;
    setPicking(true);
    setPopoverError('');
    try {
      const res = await pickLocalDirectory(rootPathDraft);
      if (!res.cancelled && res.path) {
        setRootPathDraft(res.path);
      }
    } catch (err) {
      setPopoverError(err instanceof Error ? err.message : '选择本机目录失败');
    } finally {
      setPicking(false);
    }
  }

  async function submitRootPath(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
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

  async function pickDefaultAgent(agentId: string) {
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
                ? `本机目录：${project.rootPath}（点击修改）`
                : '点击绑定本机目录'
          }
          aria-haspopup="dialog"
          aria-expanded={openPopover === 'rootPath'}
          onClick={toggleRootPathPopover}
        >
          <Folder size={12} />
          <span className="status-bar-text">
            {project.rootPath
              ? project.rootPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || project.rootPath
              : '临时目录 · 点击绑定目录'}
          </span>
        </button>

        {openPopover === 'rootPath' && (
          <form
            role="dialog"
            aria-label="修改本机目录"
            className="status-popover-panel root-path"
            onSubmit={e => void submitRootPath(e)}
          >
            <div className="status-popover-head">
              <span>本机目录</span>
            </div>
            <div className="field">
              <div className="path-input-row">
                <input
                  autoFocus
                  aria-label="本机目录路径"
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
                  placeholder="~/Documents/my-workspace"
                  disabled={busy}
                />
                <button
                  type="button"
                  className="btn path-picker-btn compact"
                  disabled={busy}
                  onClick={() => void handlePickDirectory()}
                >
                  <FolderOpen size={13} />
                  {picking ? '选择中…' : '选择目录'}
                </button>
              </div>
            </div>
            {popoverError && (
              <div className="status-popover-error" role="alert">
                {popoverError}
              </div>
            )}
            <div className="status-popover-actions">
              <button type="button" className="btn ghost xs" disabled={busy} onClick={() => closePopover('rootPath')}>
                取消
              </button>
              <button type="submit" className="btn primary xs" disabled={busy}>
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
          data-tooltip={openPopover === 'defaultAgent' ? undefined : '点击切换默认 Agent'}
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
            <div className="status-popover-label">默认 Agent</div>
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
                        <DriverGlyph variant={a.driver} size={13} />
                        <span className="status-popover-option-name">{a.name}</span>
                        {showDriverMeta && <span className="status-popover-option-meta">{driverLabel}</span>}
                      </span>
                      <span className="status-popover-option-right">
                        <span
                          className={`dot tiny ${!a.enabled ? 'muted' : a.online ? 'success' : 'warning'}`}
                          title={!a.enabled ? '已暂停' : a.online ? '在线' : '离线'}
                        />
                        {isSelected && <Check size={14} className="status-popover-check" />}
                      </span>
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
