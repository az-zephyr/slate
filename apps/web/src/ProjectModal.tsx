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
import { api, isLocalHostClient, pickLocalDirectory } from './api';
import { useI18n } from './i18n';
import { Select } from './Select';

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
  const { t } = useI18n();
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
  const parallelModeOptions = useMemo<{ value: ParallelMode; label: string; description: string }[]>(
    () => [
      {
        value: 'auto',
        label: t('projectModal.isolationAutoLabel'),
        description: t('projectModal.isolationAutoDesc'),
      },
      {
        value: 'shared',
        label: t('projectModal.isolationSharedLabel'),
        description: t('projectModal.isolationSharedDesc'),
      },
    ],
    [t],
  );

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
      setError(err instanceof Error ? err.message : t('projectModal.pickDirFailed'));
    } finally {
      setPicking(false);
    }
  }

  async function submitProject(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t('projectModal.nameRequired'));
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
      setError(err instanceof Error ? err.message : t('projectModal.saveFailed'));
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
        aria-label={mode === 'edit' ? t('projectModal.editTitle') : t('projectModal.createTitle')}
        onSubmit={e => void submitProject(e)}
      >
        <div className="modal-head">
          <h2>{mode === 'edit' ? t('projectModal.editTitle') : t('projectModal.createTitle')}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('projectModal.closeAria')}
            disabled={busy}
            onClick={closeModal}
          >
            <X size={16} />
          </button>
        </div>
        {error && (
          <div className="banner danger" role="alert">
            {error}
          </div>
        )}
        <label className="field">
          <span>{t('projectModal.nameLabel')}</span>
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
            placeholder={t('projectModal.namePlaceholder')}
          />
        </label>
        <label className="field">
          <span>{t('projectModal.descLabel')}</span>
          <input
            disabled={saving}
            value={desc}
            onChange={e => setDesc(e.target.value)}
            onKeyDown={preventImeEnterSubmit}
            placeholder={t('projectModal.descPlaceholder')}
          />
        </label>
        <div className="field">
          <label htmlFor={rootPathInputId}>{t('projectModal.rootPathLabel')}</label>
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
            {isLocalHostClient() && (
              <button
                type="button"
                className="btn path-picker-btn"
                disabled={busy}
                onClick={() => void handlePickDirectory()}
              >
                <FolderOpen size={14} />
                {picking ? t('projectModal.picking') : t('projectModal.pickDir')}
              </button>
            )}
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <span>{t('projectModal.defaultAgentLabel')}</span>
            <Select
              aria-label={t('projectModal.defaultAgentLabel')}
              value={defaultAgent}
              onChange={v => {
                setDefaultAgent(v);
                if (error) setError('');
              }}
              placeholder={
                eligibleAgents.length > 0 ? t('projectModal.selectDefaultAgent') : t('projectModal.noAvailableAgents')
              }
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
            <span>{t('projectModal.isolationLabel')}</span>
            <Select
              aria-label={t('projectModal.isolationLabel')}
              value={parallelMode}
              onChange={setParallelMode}
              disabled={saving}
              options={parallelModeOptions}
            />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={closeModal}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {saving
              ? mode === 'edit'
                ? t('common.saving')
                : t('common.creating')
              : mode === 'edit'
                ? t('projectModal.saveChanges')
                : t('projectModal.createSubmit')}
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
