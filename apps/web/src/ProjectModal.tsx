import { type AgentInfo, driverLabels, type ParallelMode, type Project } from '@slate/contracts';
import { FolderOpen, X } from 'lucide-react';
import {
  type FormEvent,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react';
import { api, pickLocalDirectory } from './api';
import { Select } from './Select';

const PARALLEL_MODE_OPTIONS: { value: ParallelMode; label: string; description: string }[] = [
  {
    value: 'auto',
    label: '按需隔离（默认推荐）',
    description: '先给轻量独立工作目录，Agent 需要改 Git 代码时自动按需申请独立分支',
  },
  {
    value: 'shared',
    label: '直接改原目录',
    description: '直接在当前目录修改文件，多 Agent 并行时可能冲突',
  },
];

export interface ProjectModalProps {
  mode: 'create' | 'edit' | null;
  project: Project | null;
  agents: AgentInfo[];
  onClose: () => void;
  onSaved: (createdProjectId?: string) => void;
}

function getEligibleAgents(mode: 'create' | 'edit', project: Project | null, agents: AgentInfo[]): AgentInfo[] {
  if (mode === 'edit' && project) {
    return agents.filter(a => !a.projectId || a.projectId === project.id);
  }
  return agents.filter(a => !a.projectId);
}

function preventImeEnterSubmit(e: ReactKeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter' && e.nativeEvent.isComposing) {
    e.preventDefault();
  }
}

interface ProjectModalDialogProps {
  mode: 'create' | 'edit';
  project: Project | null;
  agents: AgentInfo[];
  onClose: () => void;
  onSaved: (createdProjectId?: string) => void;
}

function ProjectModalDialog({ mode, project, agents, onClose, onSaved }: ProjectModalDialogProps) {
  const [name, setName] = useState(() => (mode === 'edit' && project ? project.name : ''));
  const [desc, setDesc] = useState(() => (mode === 'edit' && project ? project.description : ''));
  const [rootPath, setRootPath] = useState(() => (mode === 'edit' && project ? project.rootPath : ''));
  const [defaultAgent, setDefaultAgent] = useState(() => {
    const eligible = getEligibleAgents(mode, project, agents);
    if (mode === 'edit' && project) {
      return project.defaultAgentId && eligible.some(a => a.id === project.defaultAgentId)
        ? project.defaultAgentId
        : '';
    }
    return (eligible.find(a => a.online) ?? eligible[0])?.id ?? '';
  });
  const [parallelMode, setParallelMode] = useState<ParallelMode>(() => {
    if (mode === 'edit' && project) {
      return project.parallelMode === 'shared' ? 'shared' : 'auto';
    }
    return 'auto';
  });
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const rootPathInputId = useId();
  const busy = saving || picking;

  const eligibleAgents = useMemo(() => getEligibleAgents(mode, project, agents), [agents, mode, project]);

  const closeModal = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

  // Escape closes project modal unless Select dropdown is open, IME is composing, or submit/pick is in flight
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('.ui-select-menu')) return;
      e.preventDefault();
      if (busy) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  async function handlePickDirectory() {
    if (busy) return;
    setPicking(true);
    setError('');
    try {
      const res = await pickLocalDirectory(rootPath);
      if (!res.cancelled && res.path) {
        setRootPath(res.path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '选择本机目录失败');
    } finally {
      setPicking(false);
    }
  }

  async function submitProject(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError('请输入工作空间名称');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        description: desc.trim(),
        rootPath: rootPath.trim(),
        defaultAgentId: defaultAgent || null,
        parallelMode,
      };
      if (mode === 'edit' && project) {
        await api(`/projects/${project.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        onSaved();
      } else {
        const created = await api<Project>('/projects', { method: 'POST', body: JSON.stringify(payload) });
        onSaved(created.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存工作空间失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay">
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'edit' ? '工作空间设置' : '新建工作空间'}
        onSubmit={e => void submitProject(e)}
      >
        <div className="modal-head">
          <h2>{mode === 'edit' ? '工作空间设置' : '新建工作空间'}</h2>
          <button type="button" className="icon-btn" aria-label="关闭窗口" disabled={busy} onClick={closeModal}>
            <X size={16} />
          </button>
        </div>
        {error && (
          <div className="banner danger" role="alert">
            {error}
          </div>
        )}
        <label className="field">
          <span>工作空间名称 *</span>
          <input
            autoFocus
            required
            disabled={saving}
            value={name}
            onChange={e => {
              setName(e.target.value);
              if (error) setError('');
            }}
            onKeyDown={preventImeEnterSubmit}
            placeholder="例如：产品研发 / 知识整理"
          />
        </label>
        <label className="field">
          <span>工作空间说明</span>
          <input
            disabled={saving}
            value={desc}
            onChange={e => setDesc(e.target.value)}
            onKeyDown={preventImeEnterSubmit}
            placeholder="一句话描述协作范围"
          />
        </label>
        <div className="field">
          <label htmlFor={rootPathInputId}>本机目录（可选）</label>
          <div className="path-input-row">
            <input
              id={rootPathInputId}
              disabled={busy}
              value={rootPath}
              onChange={e => {
                setRootPath(e.target.value);
                if (error) setError('');
              }}
              onKeyDown={preventImeEnterSubmit}
              placeholder="~/Documents/my-workspace"
            />
            <button
              type="button"
              className="btn path-picker-btn"
              disabled={busy}
              onClick={() => void handlePickDirectory()}
            >
              <FolderOpen size={14} />
              {picking ? '选择中…' : '选择目录'}
            </button>
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <span>默认 Agent</span>
            <Select
              aria-label="默认 Agent"
              value={defaultAgent}
              onChange={v => {
                setDefaultAgent(v);
                if (error) setError('');
              }}
              placeholder={eligibleAgents.length > 0 ? '选择默认 Agent' : '暂无可用 Agent'}
              disabled={saving || eligibleAgents.length === 0}
              options={eligibleAgents.map(a => {
                const driverLabel = driverLabels[a.driver];
                const label =
                  driverLabel.toLowerCase() === a.name.trim().toLowerCase() ? a.name : `${a.name} (${driverLabel})`;
                return { value: a.id, label };
              })}
            />
          </div>
          <div className="field">
            <span>目录隔离</span>
            <Select
              aria-label="目录隔离"
              value={parallelMode}
              onChange={setParallelMode}
              disabled={saving}
              options={PARALLEL_MODE_OPTIONS}
            />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={closeModal}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {saving ? (mode === 'edit' ? '保存中…' : '创建中…') : mode === 'edit' ? '保存更改' : '创建工作空间'}
          </button>
        </div>
      </form>
    </div>
  );
}

export const ProjectModal = memo(function ProjectModal({ mode, project, agents, onClose, onSaved }: ProjectModalProps) {
  if (!mode) return null;
  if (mode === 'edit' && !project) return null;
  const dialogKey = mode === 'edit' ? `edit:${project!.id}` : 'create';
  return (
    <ProjectModalDialog
      key={dialogKey}
      mode={mode}
      project={mode === 'edit' ? project : null}
      agents={agents}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
});
