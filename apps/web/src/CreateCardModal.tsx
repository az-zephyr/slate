import {
  type AgentInfo,
  CARD_MAX_ATTACHMENTS,
  type CardAttachment,
  type CardColor,
  type CardStatus,
  type Priority,
  type Project,
} from '@slate/contracts';
import { Hash, ListTree, Paperclip, X } from 'lucide-react';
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
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<CardAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<'create' | 'clarify' | null>(null);
  const [localError, setLocalError] = useState('');

  const attachmentPickerRef = useRef<AttachmentPickerHandle>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  const submitting = submittingAction !== null;
  const resolvedAgentId = useMemo(() => {
    if (selectedAgentId && eligibleAgents.some(a => a.id === selectedAgentId)) return selectedAgentId;
    return defaultCardAgentId;
  }, [selectedAgentId, eligibleAgents, defaultCardAgentId]);
  const resolvedAgent = useMemo(
    () => (resolvedAgentId ? (eligibleAgents.find(a => a.id === resolvedAgentId) ?? null) : null),
    [eligibleAgents, resolvedAgentId],
  );

  const trimmedTitle = title.trim();
  const trimmedBody = body.trim();
  const canCreate = Boolean(project && trimmedTitle);
  const canClarify = Boolean(project && resolvedAgentId && (trimmedTitle || trimmedBody));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      if (!submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, onClose]);

  function openTagInput() {
    setTagInputOpen(true);
    window.requestAnimationFrame(() => tagInputRef.current?.focus());
  }

  function appendTags(raw: string) {
    const nextItems = parseTagsText(raw);
    if (nextItems.length === 0) return;
    setTags(prev => {
      const merged = Array.from(new Set([...prev, ...nextItems]));
      return merged.slice(0, MAX_TAGS);
    });
  }

  function commitTagDraft(keepOpen = false) {
    if (tagDraft.trim()) appendTags(tagDraft);
    setTagDraft('');
    if (!keepOpen) setTagInputOpen(false);
  }

  function removeTag(tagToRemove: string) {
    setTags(prev => prev.filter(item => item !== tagToRemove));
  }

  function handleTagKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setTagDraft('');
      setTagInputOpen(false);
      return;
    }
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      if (tagDraft.trim()) {
        commitTagDraft(true);
      } else {
        setTagInputOpen(false);
      }
      return;
    }
    if (e.key === 'Backspace' && !tagDraft && tags.length > 0) {
      e.preventDefault();
      setTags(prev => prev.slice(0, -1));
    }
  }

  async function submitCard(options: { clarify: boolean }) {
    if (!project || submitting) return;
    const finalTags = tagDraft.trim()
      ? Array.from(new Set([...tags, ...parseTagsText(tagDraft)])).slice(0, MAX_TAGS)
      : tags;
    const finalTitle = trimmedTitle || (options.clarify ? deriveTitleFromBody(trimmedBody) : '');
    if (!finalTitle) return;
    if (options.clarify && !resolvedAgentId) return;

    setSubmittingAction(options.clarify ? 'clarify' : 'create');
    setLocalError('');
    try {
      // Clarify runs in read-only planning mode before execution, so avoid triggering
      // a simultaneous "doing" execution wake-up on card creation.
      const targetStatus: CardStatus = options.clarify && status === 'doing' ? 'todo' : status;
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
      if (options.clarify && resolvedAgentId) {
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
      setSubmittingAction(null);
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
    if (e.key === 'Enter' && canCreate) {
      e.preventDefault();
      void submitCard({ clarify: false });
    }
  }

  function handleBodyKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCreate) {
      e.preventDefault();
      void submitCard({ clarify: false });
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
          void submitCard({ clarify: false });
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

            <div className="composer-tags-wrap">
              {tags.map(tag => (
                <span key={tag} className="composer-tag-chip">
                  <span>#{tag}</span>
                  <button
                    type="button"
                    className="composer-tag-remove"
                    aria-label={t('card.tags.removeAria', { tag })}
                    disabled={submitting}
                    onClick={() => removeTag(tag)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
              {tagInputOpen ? (
                <input
                  ref={tagInputRef}
                  className="composer-tag-input"
                  value={tagDraft}
                  disabled={submitting}
                  placeholder={t('createCard.tagInputPlaceholder')}
                  aria-label={t('createCard.tags')}
                  onChange={e => setTagDraft(e.target.value)}
                  onBlur={() => commitTagDraft(false)}
                  onKeyDown={handleTagKeyDown}
                />
              ) : (
                <button
                  type="button"
                  className="composer-prop-pill"
                  disabled={submitting || tags.length >= MAX_TAGS}
                  onClick={openTagInput}
                >
                  <Hash size={12} aria-hidden="true" />
                  <span>{tags.length > 0 ? t('createCard.addTagShort') : t('createCard.tags')}</span>
                </button>
              )}
            </div>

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
          <button type="button" className="btn ghost" disabled={submitting} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <div className="create-composer-actions">
            <button
              type="button"
              className="btn clarify-btn has-tooltip tooltip-top"
              data-tooltip={clarifyTooltip}
              disabled={submitting || !canClarify}
              onClick={() => void submitCard({ clarify: true })}
            >
              <ListTree size={14} aria-hidden="true" />
              <span>
                {submittingAction === 'clarify' ? t('createCard.clarifyingAction') : t('createCard.createAndClarify')}
              </span>
            </button>
            <button type="submit" className="btn primary" disabled={submitting || !canCreate}>
              <span>{submittingAction === 'create' ? t('common.creating') : t('createCard.createCardButton')}</span>
              <span className="composer-kbd" aria-hidden="true">
                ⌘↵
              </span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
