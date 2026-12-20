import type { AgentInfo, CardColor, Project } from '@slate/contracts';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { CardColorPopover } from './CardColorPicker';
import { filterEligibleAgentsForProject } from './card-drawer/utils';
import { useI18n } from './i18n';

export interface InlineDraftCardProps {
  project: Project | null;
  agents: AgentInfo[];
  focusTick: number;
  onCancel: () => void;
  onCreated: (created: { id: string; defaultAgentId: string | null }) => Promise<void>;
}

const BODY_MAX_HEIGHT_PX = 160;

export function InlineDraftCard({ project, agents, focusTick, onCancel, onCreated }: InlineDraftCardProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [color, setColor] = useState<CardColor | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  const eligibleAgents = useMemo(() => filterEligibleAgentsForProject(agents, project?.id), [agents, project?.id]);
  const defaultAgentId = useMemo(() => {
    if (project?.defaultAgentId && eligibleAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    const onlineAgent = eligibleAgents.find(a => a.online);
    return (onlineAgent ?? eligibleAgents[0])?.id ?? null;
  }, [project?.defaultAgentId, eligibleAgents]);

  const trimmedTitle = title.trim();
  const trimmedBody = body.trim();
  const canCreate = Boolean(project && trimmedTitle);

  useEffect(() => {
    if (focusTick <= 0) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusTick]);

  async function submitCard() {
    if (!project || submitting || !trimmedTitle) return;
    setSubmitting(true);
    setLocalError('');
    try {
      const created = await api<{ id: string }>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          defaultAgentId,
          title: trimmedTitle,
          body: trimmedBody,
          color,
          status: 'open',
        }),
      });
      await onCreated({ id: created.id, defaultAgentId });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : t('createCard.createFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  function handleFormKeyDown(e: ReactKeyboardEvent<HTMLFormElement>) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (submitting) return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  }

  function handleTitleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && canCreate) {
      e.preventDefault();
      void submitCard();
    }
  }

  function handleBodyKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCreate) {
      e.preventDefault();
      void submitCard();
    }
  }

  return (
    <form
      className={`kanban-card draft-card ${color ? `has-color color-${color}` : ''}`}
      aria-label={t('createCard.dialogAria')}
      onKeyDown={handleFormKeyDown}
      onSubmit={e => {
        e.preventDefault();
        void submitCard();
      }}
    >
      <div className="card-content draft-card-content">
        <input
          ref={titleInputRef}
          autoFocus
          className="draft-card-title"
          value={title}
          disabled={submitting}
          maxLength={200}
          onChange={e => setTitle(e.target.value)}
          onKeyDown={handleTitleKeyDown}
          placeholder={t('createCard.titlePlaceholder')}
          aria-label={t('createCard.titleAria')}
        />
        <textarea
          rows={3}
          className="draft-card-body"
          value={body}
          disabled={submitting}
          onChange={e => {
            setBody(e.target.value);
            const el = e.currentTarget;
            el.style.height = 'auto';
            el.style.height = `${Math.min(el.scrollHeight, BODY_MAX_HEIGHT_PX)}px`;
          }}
          onKeyDown={handleBodyKeyDown}
          placeholder={t('createCard.inlineBodyPlaceholder')}
          aria-label={t('createCard.bodyOptionalLabel')}
        />
      </div>

      {localError && (
        <div className="draft-card-error" role="alert">
          {localError}
        </div>
      )}

      <div className="card-foot draft-card-foot">
        <div className="draft-card-foot-left">
          <CardColorPopover value={color} onChange={setColor} disabled={submitting} />
        </div>
        <div className="draft-card-actions">
          <button type="button" className="btn ghost xs" disabled={submitting} onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="btn primary xs"
            title={t('createCard.submitShortcutTitle')}
            disabled={submitting || !canCreate}
          >
            {submitting ? t('common.creating') : t('createCard.createCardButton')}
          </button>
        </div>
      </div>
    </form>
  );
}
