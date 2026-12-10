import type { AgentInfo, CardAttachment, CardColor, CardStatus, Priority, Project } from '@slate/contracts';
import { type Dispatch, type FormEvent, type RefObject, type SetStateAction, useState } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { api } from '../api';
import { CardColorPicker } from '../CardColorPicker';
import { getCardStatusLabel, getPriorityLabel, useI18n } from '../i18n';
import { Select } from '../Select';
import { COLUMNS, formatAgentChipLabel, PRIORITY_OPTIONS, parseTagsText } from './shared';

interface ManualCardFormProps {
  initialStatus: CardStatus;
  project: Project | null;
  agents: AgentInfo[];
  defaultCardAgentId: string | null;
  attachments: CardAttachment[];
  onAttachmentsChange: Dispatch<SetStateAction<CardAttachment[]>>;
  attachmentPickerRef: RefObject<AttachmentPickerHandle | null>;
  submitting: boolean;
  onSubmittingChange: (submitting: boolean) => void;
  onError: (message: string) => void;
  onClose: () => void;
  onCreated: (createdCards: { id: string; defaultAgentId: string | null }[]) => Promise<void>;
}

export function ManualCardForm({
  initialStatus,
  project,
  agents,
  defaultCardAgentId,
  attachments,
  onAttachmentsChange,
  attachmentPickerRef,
  submitting,
  onSubmittingChange,
  onError,
  onClose,
  onCreated,
}: ManualCardFormProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [color, setColor] = useState<CardColor | null>(null);
  const [status, setStatus] = useState<CardStatus>(initialStatus);
  const [tagsText, setTagsText] = useState('');
  const [defaultAgentId, setDefaultAgentId] = useState<string | null>(null);

  async function submitManual(e: FormEvent) {
    e.preventDefault();
    if (!project || !title.trim()) return;
    onSubmittingChange(true);
    onError('');
    try {
      const resolvedDefaultAgentId =
        (defaultAgentId && agents.some(item => item.id === defaultAgentId) ? defaultAgentId : null) ??
        defaultCardAgentId;
      const created = await api<{ id: string }>('/cards', {
        method: 'POST',
        body: JSON.stringify({
          projectId: project.id,
          defaultAgentId: resolvedDefaultAgentId,
          title: title.trim(),
          body: body.trim(),
          priority,
          color,
          status,
          tags: parseTagsText(tagsText),
          attachmentIds: attachments.map(a => a.id),
        }),
      });
      setTitle('');
      setBody('');
      setColor(null);
      setTagsText('');
      onAttachmentsChange([]);
      await onCreated([{ id: created.id, defaultAgentId: resolvedDefaultAgentId }]);
    } catch (err) {
      onError(err instanceof Error ? err.message : t('createCard.createFailed'));
    } finally {
      onSubmittingChange(false);
    }
  }

  return (
    <form className="ai-stage" onSubmit={e => void submitManual(e)}>
      <label className="field">
        <span>{t('createCard.titleLabel')}</span>
        <input
          autoFocus
          required
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder={t('createCard.titlePlaceholder')}
        />
      </label>
      <label className="field">
        <span>{t('createCard.bodyOptionalLabel')}</span>
        <textarea
          rows={4}
          value={body}
          onChange={e => setBody(e.target.value)}
          placeholder={t('createCard.bodyPlaceholder')}
        />
      </label>
      <AttachmentPicker
        ref={attachmentPickerRef}
        projectId={project?.id ?? null}
        attachments={attachments}
        onChange={onAttachmentsChange}
        disabled={submitting}
      />
      <div className="form-row">
        <div className="field">
          <span>{t('createCard.initialColumn')}</span>
          <Select
            aria-label={t('createCard.initialColumn')}
            value={status}
            onChange={setStatus}
            options={COLUMNS.map(c => ({ value: c.id, label: getCardStatusLabel(t, c.id), dotColor: c.dotColor }))}
          />
        </div>
        <div className="field">
          <span>{t('createCard.priority')}</span>
          <Select
            aria-label={t('createCard.priority')}
            value={priority}
            onChange={setPriority}
            options={PRIORITY_OPTIONS.map(p => ({
              value: p.value,
              label: getPriorityLabel(t, p.value),
              dotColor: p.dotColor,
            }))}
          />
        </div>
      </div>
      <div className="field">
        <span>{t('createCard.cardColor')}</span>
        <CardColorPicker value={color} onChange={setColor} disabled={submitting} />
      </div>
      <label className="field">
        <span>{t('createCard.tags')}</span>
        <input
          value={tagsText}
          onChange={e => setTagsText(e.target.value)}
          placeholder={t('createCard.tagsPlaceholder')}
        />
      </label>
      {agents.length > 0 && (
        <div className="field">
          <span>{t('createCard.cardDefaultAgent')}</span>
          <div className="mention-picker">
            {agents.map(a => {
              const selectedId =
                defaultAgentId && agents.some(item => item.id === defaultAgentId) ? defaultAgentId : defaultCardAgentId;
              const active = selectedId === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  className={`picker-chip ${active ? 'active' : ''}`}
                  onClick={() => setDefaultAgentId(a.id)}
                >
                  <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                  {formatAgentChipLabel(a)}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={submitting}>
          {t('createCard.createCardButton')}
        </button>
      </div>
    </form>
  );
}
