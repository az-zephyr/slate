import type { AgentInfo, CardAttachment, CardSummary } from '@slate/contracts';
import { AlertTriangle, CheckSquare, Plus, Trash2 } from 'lucide-react';
import { type Dispatch, type RefObject, type SetStateAction, useState } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { CardColorPicker } from '../CardColorPicker';
import { getCardStatusLabel, getPriorityLabel, useI18n } from '../i18n';
import { Select } from '../Select';
import { COLUMNS, createDraftClientId, type EditableDraft, formatAgentChipLabel, PRIORITY_OPTIONS } from './shared';

interface SingleDraftReviewProps {
  draft: EditableDraft;
  clarifyQuestion?: string;
  splitSuggestion?: string;
  projectId: string | null;
  cardsById: ReadonlyMap<string, CardSummary>;
  agents: AgentInfo[];
  defaultCardAgentId: string | null;
  attachments: CardAttachment[];
  onAttachmentsChange: Dispatch<SetStateAction<CardAttachment[]>>;
  attachmentPickerRef: RefObject<AttachmentPickerHandle | null>;
  submitting: boolean;
  onUpdateDraft: (patch: Partial<EditableDraft>) => void;
  onClarify: (answer: string) => void;
  onSplitToMultiple: () => void;
  onOpenDuplicateCard: (cardId: string) => void;
  onResetToInput: () => void;
  onMinimize: () => void;
  onCommit: () => void;
}

export function SingleDraftReview({
  draft,
  clarifyQuestion,
  splitSuggestion,
  projectId,
  cardsById,
  agents,
  defaultCardAgentId,
  attachments,
  onAttachmentsChange,
  attachmentPickerRef,
  submitting,
  onUpdateDraft,
  onClarify,
  onSplitToMultiple,
  onOpenDuplicateCard,
  onResetToInput,
  onMinimize,
  onCommit,
}: SingleDraftReviewProps) {
  const { locale, t } = useI18n();
  const [clarifyAnswer, setClarifyAnswer] = useState('');
  const [newCheckItem, setNewCheckItem] = useState('');

  const dupCard = draft.duplicateOfCardId ? cardsById.get(draft.duplicateOfCardId) : undefined;

  function addChecklistItem() {
    const text = newCheckItem.trim();
    if (!text) return;
    onUpdateDraft({
      checklist: [...draft.checklist, { id: createDraftClientId('check'), text }],
    });
    setNewCheckItem('');
  }

  return (
    <div className="ai-stage draft-scroll-stage">
      {clarifyQuestion && (
        <div className="draft-notice">
          <p>
            <strong>{t('createCard.clarifyTitle')}</strong>
            {clarifyQuestion}
          </p>
          <div className="draft-clarify-row">
            <input
              value={clarifyAnswer}
              onChange={e => setClarifyAnswer(e.target.value)}
              placeholder={t('createCard.clarifyPlaceholder')}
            />
            <button
              type="button"
              className="btn xs"
              disabled={!clarifyAnswer.trim() || submitting}
              onClick={() => onClarify(clarifyAnswer.trim())}
            >
              {t('createCard.redraft')}
            </button>
          </div>
        </div>
      )}

      {splitSuggestion && (
        <div className="draft-split-hint">
          <span>{splitSuggestion}</span>
          <button type="button" className="text-link xs" disabled={submitting} onClick={onSplitToMultiple}>
            {t('createCard.splitToMultiple')}
          </button>
        </div>
      )}

      {dupCard && (
        <div className="draft-dup">
          <div className="draft-dup-text">
            <AlertTriangle size={14} />
            <span>
              {draft.parentId === dupCard.id
                ? t('createCard.setAsSubcard', { title: dupCard.title })
                : `${t('createCard.similarToExistingCard', { title: dupCard.title })}${draft.duplicateReason ? `${locale === 'en' ? ': ' : '：'}${draft.duplicateReason}` : ''}`}
            </span>
          </div>
          <div className="draft-dup-actions">
            <button type="button" className="text-link xs" onClick={() => onOpenDuplicateCard(dupCard.id)}>
              {t('createCard.viewExistingCard')}
            </button>
            <button
              type="button"
              className="text-link xs"
              onClick={() => onUpdateDraft({ parentId: draft.parentId === dupCard.id ? null : dupCard.id })}
            >
              {draft.parentId === dupCard.id ? t('createCard.convertToStandalone') : t('createCard.convertToSubcard')}
            </button>
          </div>
        </div>
      )}

      <label className="field">
        <span>{t('createCard.titleLabel')}</span>
        <input
          value={draft.title}
          onChange={e => onUpdateDraft({ title: e.target.value })}
          placeholder={t('createCard.titleShortPlaceholder')}
        />
      </label>

      <label className="field">
        <span>{t('createCard.bodyMarkdownLabel')}</span>
        <textarea rows={4} value={draft.body} onChange={e => onUpdateDraft({ body: e.target.value })} />
      </label>

      <AttachmentPicker
        ref={attachmentPickerRef}
        projectId={projectId}
        attachments={attachments}
        onChange={onAttachmentsChange}
        disabled={submitting}
      />

      <div className="field">
        <span>{t('createCard.checklistWithCount', { count: draft.checklist.length })}</span>
        <div className="draft-checklist">
          {draft.checklist.map(item => (
            <div key={item.id} className="draft-check-row">
              <CheckSquare size={14} className="muted" />
              <input
                value={item.text}
                onChange={e => {
                  onUpdateDraft({
                    checklist: draft.checklist.map(entry =>
                      entry.id === item.id ? { ...entry, text: e.target.value } : entry,
                    ),
                  });
                }}
              />
              <button
                type="button"
                className="icon-btn xs"
                aria-label={t('createCard.deleteChecklistItemAria')}
                onClick={() => onUpdateDraft({ checklist: draft.checklist.filter(entry => entry.id !== item.id) })}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          <div className="draft-check-add">
            <input
              value={newCheckItem}
              onChange={e => setNewCheckItem(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && newCheckItem.trim()) {
                  e.preventDefault();
                  addChecklistItem();
                }
              }}
              placeholder={t('createCard.addChecklistPlaceholder')}
            />
            {newCheckItem.trim() && (
              <button type="button" className="btn ghost xs" onClick={addChecklistItem}>
                <Plus size={12} /> {t('common.add')}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="form-row">
        <div className="field">
          <span>{t('createCard.initialColumn')}</span>
          <Select
            aria-label={t('createCard.initialColumn')}
            value={draft.status}
            onChange={v => onUpdateDraft({ status: v })}
            options={COLUMNS.map(c => ({ value: c.id, label: getCardStatusLabel(t, c.id), dotColor: c.dotColor }))}
          />
        </div>
        <div className="field">
          <span>{t('createCard.priority')}</span>
          <Select
            aria-label={t('createCard.priority')}
            value={draft.priority}
            onChange={v => onUpdateDraft({ priority: v })}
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
        <CardColorPicker value={draft.color} onChange={color => onUpdateDraft({ color })} disabled={submitting} />
      </div>

      <label className="field">
        <span>{t('createCard.tagsWithHint')}</span>
        <input
          value={draft.tagsText}
          onChange={e => onUpdateDraft({ tagsText: e.target.value })}
          placeholder={t('createCard.tagsDraftPlaceholder')}
        />
      </label>

      {agents.length > 0 && (
        <div className="field">
          <span>{t('createCard.cardDefaultAgent')}</span>
          <div className="mention-picker">
            {agents.map(a => {
              const selectedId =
                draft.defaultAgentId && agents.some(item => item.id === draft.defaultAgentId)
                  ? draft.defaultAgentId
                  : defaultCardAgentId;
              const active = selectedId === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  className={`picker-chip ${active ? 'active' : ''}`}
                  onClick={() => onUpdateDraft({ defaultAgentId: a.id })}
                >
                  <span className={`dot tiny ${a.online ? 'success' : 'warning'}`} />
                  {formatAgentChipLabel(a)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="modal-actions split">
        <button type="button" className="btn ghost" onClick={onResetToInput}>
          {t('createCard.backToEdit')}
        </button>
        <div className="modal-actions-right">
          <button type="button" className="btn ghost" onClick={onMinimize}>
            {t('createCard.minimizeToStatusBar')}
          </button>
          <button type="button" className="btn primary" disabled={submitting || !draft.title.trim()} onClick={onCommit}>
            {t('createCard.confirmCreateSingle')}
          </button>
        </div>
      </div>
    </div>
  );
}
