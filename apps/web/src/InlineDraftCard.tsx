import {
  type AgentInfo,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  type CardColor,
  type Priority,
  type Project,
} from '@slate/contracts';
import { Paperclip, Tag, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from './AttachmentPicker';
import { api } from './api';
import { extractClipboardFiles } from './attachments-utils';
import { CardColorPopover } from './CardColorPicker';
import { filterEligibleAgentsForProject } from './card-drawer/utils';
import type { Point } from './card-placement';
import { formatAgentChipLabel, PRIORITY_OPTIONS, parseTagsText } from './create-card/shared';
import { getPriorityLabel, useI18n } from './i18n';
import { Select } from './Select';

export interface InlineDraftCardProps {
  project: Project | null;
  agents: AgentInfo[];
  placement?: Point | null;
  focusTick?: number;
  onCancel: () => void;
  onCreated: (created: { id: string; defaultAgentId: string | null }) => Promise<void>;
}

const MAX_TAGS = 20;
const BODY_MAX_HEIGHT_PX = 160;

export function InlineDraftCard({
  project,
  agents,
  placement = null,
  focusTick = 0,
  onCancel,
  onCreated,
}: InlineDraftCardProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [color, setColor] = useState<CardColor | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  const titleInputRef = useRef<HTMLInputElement>(null);
  const attachmentPickerRef = useRef<AttachmentPickerHandle>(null);

  const eligibleAgents = useMemo(() => filterEligibleAgentsForProject(agents, project?.id), [agents, project?.id]);
  const defaultCardAgentId = useMemo(() => {
    if (project?.defaultAgentId && eligibleAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    const onlineAgent = eligibleAgents.find(a => a.online);
    return (onlineAgent ?? eligibleAgents[0])?.id ?? null;
  }, [project?.defaultAgentId, eligibleAgents]);

  const resolvedAgentId = useMemo(() => {
    if (selectedAgentId && eligibleAgents.some(a => a.id === selectedAgentId)) return selectedAgentId;
    return defaultCardAgentId;
  }, [selectedAgentId, eligibleAgents, defaultCardAgentId]);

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

  function commitTagDraft() {
    const parsed = parseTagsText(tagDraft);
    if (parsed.length === 0) {
      setTagDraft('');
      return;
    }
    setTags(prev => Array.from(new Set([...prev, ...parsed])).slice(0, MAX_TAGS));
    setTagDraft('');
  }

  function removeTag(tag: string) {
    setTags(prev => prev.filter(item => item !== tag));
  }

  function handleTagKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      commitTagDraft();
    } else if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
      setTags(prev => prev.slice(0, -1));
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLFormElement>) {
    if (submitting || !project) return;
    const pastedFiles = extractClipboardFiles(e.clipboardData);
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    void attachmentPickerRef.current?.uploadFiles(pastedFiles);
  }

  function handleDragOver(e: DragEvent<HTMLFormElement>) {
    if (submitting || !project) return;
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    if (!dragOver) setDragOver(true);
  }

  function handleDragLeave(e: DragEvent<HTMLFormElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (submitting || !project) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) void attachmentPickerRef.current?.uploadFiles(files);
  }

  async function submitCard() {
    if (!project || submitting || !trimmedTitle) return;
    const finalTags = tagDraft.trim()
      ? Array.from(new Set([...tags, ...parseTagsText(tagDraft)])).slice(0, MAX_TAGS)
      : tags;

    setSubmitting(true);
    setLocalError('');
    try {
      const created = await api<{ id: string }>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          defaultAgentId: resolvedAgentId,
          title: trimmedTitle,
          body: trimmedBody,
          priority,
          color,
          tags: finalTags,
          attachmentIds: attachments.map(a => a.id),
          placement,
          status: 'open',
        }),
      });
      await onCreated({ id: created.id, defaultAgentId: resolvedAgentId });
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
      className={`kanban-card draft-card ${color ? `has-color color-${color}` : ''} ${dragOver ? 'drag-over' : ''}`}
      aria-label={t('createCard.dialogAria')}
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onKeyDown={handleFormKeyDown}
      onSubmit={e => {
        e.preventDefault();
        void submitCard();
      }}
    >
      <CardColorPopover variant="strip" value={color} onChange={setColor} disabled={submitting} />
      <div className="card-content draft-card-content">
        <div className="card-head-row">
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
          {priority === 'high' && (
            <div className="card-head-badges">
              <span className="prio-pill high">{t('board.priorityHighShort')}</span>
            </div>
          )}
        </div>
        <textarea
          rows={2}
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

      <div className="tags-bar draft-card-tags">
        <Tag size={12} className="tags-icon" aria-hidden="true" />
        {tags.map(tag => (
          <span key={tag} className="tag-chip">
            <span>{tag}</span>
            <button
              type="button"
              disabled={submitting}
              onClick={() => removeTag(tag)}
              aria-label={t('card.tags.removeAria', { tag })}
            >
              <X size={10} aria-hidden="true" />
            </button>
          </span>
        ))}
        {tags.length < MAX_TAGS && (
          <div className="tag-add-form">
            <input
              value={tagDraft}
              disabled={submitting}
              onChange={e => setTagDraft(e.target.value)}
              onBlur={commitTagDraft}
              onKeyDown={handleTagKeyDown}
              placeholder={t('card.tags.placeholder')}
              maxLength={40}
              aria-label={t('createCard.tags')}
            />
          </div>
        )}
      </div>

      <AttachmentPicker
        ref={attachmentPickerRef}
        projectId={project?.id ?? null}
        attachments={attachments}
        onChange={setAttachments}
        disabled={submitting}
        compact
      />

      {localError && (
        <div className="draft-card-error" role="alert">
          {localError}
        </div>
      )}

      <div className="draft-card-props" role="toolbar" aria-label={t('createCard.propertiesAria')}>
        <Select
          aria-label={t('createCard.priority')}
          className="meta-select composer-pill-select draft-pill-select"
          value={priority}
          onChange={setPriority}
          disabled={submitting}
          options={PRIORITY_OPTIONS.map(p => ({
            value: p.value,
            label: getPriorityLabel(t, p.value),
            dotColor: p.dotColor,
          }))}
        />

        {eligibleAgents.length > 0 && (
          <Select
            aria-label={t('createCard.cardDefaultAgent')}
            className="meta-select composer-pill-select draft-pill-select"
            value={resolvedAgentId ?? ''}
            onChange={setSelectedAgentId}
            disabled={submitting}
            options={eligibleAgents.map(a => ({
              value: a.id,
              label: formatAgentChipLabel(a),
              dotColor: a.online ? 'var(--mint)' : 'var(--warning)',
            }))}
          />
        )}

        <button
          type="button"
          className="composer-attach-trigger draft-attach-btn"
          disabled={submitting || !project || attachments.length >= CARD_MAX_ATTACHMENTS}
          onClick={() => attachmentPickerRef.current?.openFileDialog()}
          title={t('createCard.attachTooltip')}
          aria-label={t('attachment.addButton')}
        >
          <Paperclip size={13} aria-hidden="true" />
          {attachments.length > 0 && <span className="draft-attach-count">{attachments.length}</span>}
        </button>
      </div>

      <div className="card-foot draft-card-foot">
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
