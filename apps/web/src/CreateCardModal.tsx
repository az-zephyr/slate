import {
  type AgentInfo,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  type CardColor,
  type CardStatus,
  type Priority,
  type Project,
} from '@slate/contracts';
import { ListTree, Paperclip, Tag, X } from 'lucide-react';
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
import {
  COLUMNS,
  deriveTitleFromBody,
  formatAgentChipLabel,
  PRIORITY_OPTIONS,
  parseTagsText,
} from './create-card/shared';
import { getCardStatusLabel, getPriorityLabel, useI18n } from './i18n';
import { Select } from './Select';

interface CreateCardModalProps {
  open: boolean;
  initialStatus: CardStatus;
  project: Project | null;
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (createdCards: { id: string; defaultAgentId: string | null }[], notice?: string) => Promise<void>;
}

const MAX_TAGS = 20;
const BODY_MAX_HEIGHT_PX = 240;

export function CreateCardModal({ open, initialStatus, project, agents, onClose, onCreated }: CreateCardModalProps) {
  if (!open) return null;
  return (
    <CreateCardComposer
      key={`${project?.id ?? 'none'}:${initialStatus}`}
      initialStatus={initialStatus}
      project={project}
      agents={agents}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
}

interface CreateCardComposerProps {
  initialStatus: CardStatus;
  project: Project | null;
  agents: AgentInfo[];
  onClose: () => void;
  onCreated: (createdCards: { id: string; defaultAgentId: string | null }[], notice?: string) => Promise<void>;
}

function CreateCardComposer({ initialStatus, project, agents, onClose, onCreated }: CreateCardComposerProps) {
  const { t } = useI18n();
  const eligibleAgents = useMemo(() => filterEligibleAgentsForProject(agents, project?.id), [agents, project?.id]);
  const onlineAgents = useMemo(() => eligibleAgents.filter(a => a.online), [eligibleAgents]);

  const defaultCardAgentId = useMemo(() => {
    if (project?.defaultAgentId && eligibleAgents.some(a => a.id === project.defaultAgentId)) {
      return project.defaultAgentId;
    }
    return (onlineAgents[0] ?? eligibleAgents[0])?.id ?? null;
  }, [project?.defaultAgentId, eligibleAgents, onlineAgents]);

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [status, setStatus] = useState<CardStatus>(initialStatus);
  const [priority, setPriority] = useState<Priority>('medium');
  const [color, setColor] = useState<CardColor | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [clarifyAfterCreate, setClarifyAfterCreate] = useState(false);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');

  const attachmentPickerRef = useRef<AttachmentPickerHandle>(null);

  const resolvedAgentId = useMemo(() => {
    if (selectedAgentId && eligibleAgents.some(a => a.id === selectedAgentId)) return selectedAgentId;
    return defaultCardAgentId;
  }, [selectedAgentId, eligibleAgents, defaultCardAgentId]);
  const resolvedAgent = useMemo(
    () => (resolvedAgentId ? (eligibleAgents.find(a => a.id === resolvedAgentId) ?? null) : null),
    [eligibleAgents, resolvedAgentId],
  );

  const effectiveClarify = clarifyAfterCreate && Boolean(resolvedAgentId);
  const trimmedTitle = title.trim();
  const trimmedBody = body.trim();
  const canSubmit = Boolean(project && (trimmedTitle || (effectiveClarify && trimmedBody)));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (!submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, onClose]);

  function appendTags(raw: string) {
    const nextItems = parseTagsText(raw);
    if (nextItems.length === 0) return;
    setTags(prev => Array.from(new Set([...prev, ...nextItems])).slice(0, MAX_TAGS));
  }

  function commitTagDraft() {
    if (!tagDraft.trim()) return;
    appendTags(tagDraft);
    setTagDraft('');
  }

  function removeTag(tagToRemove: string) {
    setTags(prev => prev.filter(item => item !== tagToRemove));
  }

  function handleTagKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' && tagDraft) {
      e.preventDefault();
      e.stopPropagation();
      setTagDraft('');
      return;
    }
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      commitTagDraft();
      return;
    }
    if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
      e.preventDefault();
      setTags(prev => prev.slice(0, -1));
    }
  }

  async function submitCard() {
    if (!project || submitting) return;
    const finalTags = tagDraft.trim()
      ? Array.from(new Set([...tags, ...parseTagsText(tagDraft)])).slice(0, MAX_TAGS)
      : tags;
    const finalTitle = trimmedTitle || (effectiveClarify ? deriveTitleFromBody(trimmedBody) : '');
    if (!finalTitle) return;

    setSubmitting(true);
    setLocalError('');
    try {
      // Clarify runs in read-only planning mode before execution, so avoid triggering
      // a simultaneous "doing" execution wake-up on card creation.
      const targetStatus: CardStatus = effectiveClarify && status === 'doing' ? 'todo' : status;
      const created = await api<{ id: string }>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          defaultAgentId: resolvedAgentId,
          title: finalTitle,
          body: trimmedBody,
          priority,
          color,
          status: targetStatus,
          tags: finalTags,
          attachmentIds: attachments.map(a => a.id),
        }),
      });

      let notice: string | undefined;
      if (effectiveClarify && resolvedAgentId) {
        try {
          await api(`/cards/${created.id}/clarify`, {
            method: 'POST',
            body: JSON.stringify({ agentId: resolvedAgentId }),
          });
        } catch (err) {
          notice = err instanceof Error ? err.message : t('card.clarifyFailed');
        }
      }

      await onCreated([{ id: created.id, defaultAgentId: resolvedAgentId }], notice);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : t('createCard.createFailed'));
    } finally {
      setSubmitting(false);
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

  function handleTitleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && canSubmit) {
      e.preventDefault();
      void submitCard();
    }
  }

  function handleBodyKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
      e.preventDefault();
      void submitCard();
    }
  }

  const clarifyTooltip = !resolvedAgent
    ? t('card.clarifyNoAgentTooltip')
    : t('createCard.createAndClarifyTooltip', { name: resolvedAgent.name });

  return (
    <div className="modal-overlay" onClick={() => !submitting && onClose()}>
      <form
        className={`modal-card create-card-modal create-composer ${dragOver ? 'drag-over' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('createCard.dialogAria')}
        onClick={e => e.stopPropagation()}
        onPaste={handlePaste}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onSubmit={e => {
          e.preventDefault();
          void submitCard();
        }}
      >
        <div className="create-composer-body">
          <div className="create-composer-title-row">
            <input
              autoFocus
              className="create-composer-title"
              value={title}
              disabled={submitting}
              onChange={e => setTitle(e.target.value)}
              onKeyDown={handleTitleKeyDown}
              placeholder={t('createCard.titlePlaceholder')}
              aria-label={t('createCard.titleAria')}
            />
            <button
              type="button"
              className="icon-btn create-composer-close"
              aria-label={t('common.close')}
              disabled={submitting}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>

          <textarea
            rows={3}
            className="create-composer-desc"
            value={body}
            disabled={submitting}
            onChange={e => {
              setBody(e.target.value);
              const el = e.currentTarget;
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, BODY_MAX_HEIGHT_PX)}px`;
            }}
            onKeyDown={handleBodyKeyDown}
            placeholder={t('createCard.bodyPlaceholder')}
            aria-label={t('createCard.bodyOptionalLabel')}
          />

          {localError && <div className="banner danger create-composer-error">{localError}</div>}

          <AttachmentPicker
            ref={attachmentPickerRef}
            projectId={project?.id ?? null}
            attachments={attachments}
            onChange={setAttachments}
            disabled={submitting}
            compact
          />

          {/* Dedicated quiet inline tags bar (matches CardTagsSection, never mixes with property buttons) */}
          <div className="tags-bar create-composer-tags">
            <Tag size={13} className="tags-icon" aria-hidden="true" />
            {tags.map(tag => (
              <span key={tag} className="tag-chip">
                <span>{tag}</span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => removeTag(tag)}
                  aria-label={t('card.tags.removeAria', { tag })}
                >
                  <X size={11} aria-hidden="true" />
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

          {/* Clean single-row fixed property controls */}
          <div className="create-composer-props" role="toolbar" aria-label={t('createCard.propertiesAria')}>
            <Select
              aria-label={t('createCard.initialColumn')}
              className="meta-select composer-pill-select"
              value={status}
              onChange={setStatus}
              disabled={submitting}
              options={COLUMNS.map(c => ({ value: c.id, label: getCardStatusLabel(t, c.id), dotColor: c.dotColor }))}
            />

            <Select
              aria-label={t('createCard.priority')}
              className="meta-select composer-pill-select"
              value={priority}
              onChange={setPriority}
              disabled={submitting}
              options={PRIORITY_OPTIONS.map(p => ({
                value: p.value,
                label: getPriorityLabel(t, p.value),
                dotColor: p.dotColor,
              }))}
            />

            <CardColorPopover value={color} onChange={setColor} disabled={submitting} />

            {eligibleAgents.length > 0 && (
              <Select
                aria-label={t('createCard.cardDefaultAgent')}
                className="meta-select composer-pill-select"
                value={resolvedAgentId ?? ''}
                onChange={setSelectedAgentId}
                disabled={submitting}
                options={eligibleAgents.map(a => ({
                  value: a.id,
                  label: formatAgentChipLabel(a),
                  dotColor: a.online ? '#06d6a0' : '#d97706',
                }))}
              />
            )}

            <button
              type="button"
              className={`composer-prop-pill composer-attach-pill has-tooltip ${attachments.length > 0 ? 'has-items' : ''}`}
              data-tooltip={t('createCard.attachTooltip')}
              aria-label={t('createCard.attachTooltip')}
              disabled={submitting || !project || attachments.length >= CARD_MAX_ATTACHMENTS}
              onClick={() => attachmentPickerRef.current?.openFileDialog()}
            >
              <Paperclip size={12} aria-hidden="true" />
              {attachments.length > 0 && <span>{attachments.length}</span>}
            </button>
          </div>
        </div>

        <div className="create-composer-foot">
          <button
            type="button"
            role="switch"
            aria-checked={effectiveClarify}
            className={`composer-clarify-switch has-tooltip tooltip-top tooltip-left ${effectiveClarify ? 'is-on' : ''}`}
            data-tooltip={clarifyTooltip}
            disabled={submitting || !resolvedAgentId}
            onClick={() => setClarifyAfterCreate(v => !v)}
          >
            <span className="composer-switch-track" aria-hidden="true">
              <span className="composer-switch-thumb" />
            </span>
            <ListTree size={13} aria-hidden="true" />
            <span>{t('createCard.clarifyAfterCreate')}</span>
          </button>

          <div className="create-composer-actions">
            <button type="button" className="btn ghost" disabled={submitting} onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="btn primary"
              title={t('createCard.submitShortcutTitle')}
              disabled={submitting || !canSubmit}
            >
              {submitting
                ? t('common.creating')
                : effectiveClarify
                  ? t('createCard.createAndClarify')
                  : t('createCard.createCardButton')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
