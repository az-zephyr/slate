import type { AgentInfo, CardAttachment, CardSummary } from '@slate/contracts';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { CardColorPicker } from '../CardColorPicker';
import { useI18n } from '../i18n';
import { Select } from '../Select';
import { type EditableDraft, formatAgentChipLabel, parseTagsText } from './shared';

interface MultiDraftReviewProps {
  drafts: EditableDraft[];
  projectId: string | null;
  cardsById: ReadonlyMap<string, CardSummary>;
  agents: AgentInfo[];
  defaultCardAgentId: string | null;
  attachments: CardAttachment[];
  onAttachmentsChange: Dispatch<SetStateAction<CardAttachment[]>>;
  attachmentPickerRef: RefObject<AttachmentPickerHandle | null>;
  submitting: boolean;
  onUpdateDraft: (index: number, patch: Partial<EditableDraft>) => void;
  onResetToInput: () => void;
  onMinimize: () => void;
  onCommit: () => void;
}

export function MultiDraftReview({
  drafts,
  projectId,
  cardsById,
  agents,
  defaultCardAgentId,
  attachments,
  onAttachmentsChange,
  attachmentPickerRef,
  submitting,
  onUpdateDraft,
  onResetToInput,
  onMinimize,
  onCommit,
}: MultiDraftReviewProps) {
  const { t } = useI18n();
  const selectedDraftCount = drafts.filter(d => d.checked && d.title.trim()).length;

  return (
    <div className="ai-stage">
      <div className="draft-list">
        {drafts.map((d, idx) => {
          const dupCard = d.duplicateOfCardId ? cardsById.get(d.duplicateOfCardId) : undefined;
          return (
            <div key={d.id} className={`draft-card ${d.checked ? '' : 'unchecked'}`}>
              <div className="draft-card-top">
                <input
                  type="checkbox"
                  checked={d.checked}
                  onChange={e => onUpdateDraft(idx, { checked: e.target.checked })}
                />
                <input
                  className="draft-title-input"
                  value={d.title}
                  onChange={e => onUpdateDraft(idx, { title: e.target.value })}
                />
                {d.priority === 'high' && <span className="prio-pill high">{t('board.priorityHighShort')}</span>}
              </div>
              {d.body && <p className="draft-body">{d.body}</p>}
              {d.checklist.length > 0 && (
                <div className="draft-checklist-preview">
                  {d.checklist.map(c => (
                    <span key={c.id}>☐ {c.text}</span>
                  ))}
                </div>
              )}
              {dupCard && (
                <div className="draft-dup compact">
                  <span>
                    {d.parentId === dupCard.id
                      ? t('createCard.convertedToSubcard', { title: dupCard.title })
                      : t('createCard.similarToCard', { title: dupCard.title })}
                  </span>
                  <button
                    type="button"
                    className="text-link xs"
                    onClick={() => onUpdateDraft(idx, { parentId: d.parentId === dupCard.id ? null : dupCard.id })}
                  >
                    {d.parentId === dupCard.id ? t('createCard.convertToStandalone') : t('createCard.convertToSubcard')}
                  </button>
                </div>
              )}
              <div className="draft-meta-row">
                <div className="draft-tags">
                  {parseTagsText(d.tagsText).map(tag => (
                    <span key={tag} className="tag-chip">
                      {tag}
                    </span>
                  ))}
                </div>
                <CardColorPicker
                  compact
                  value={d.color}
                  onChange={color => onUpdateDraft(idx, { color })}
                  disabled={submitting}
                  aria-label={t('createCard.draftColorAria', { index: idx + 1 })}
                />
                {agents.length > 0 && (
                  <Select
                    aria-label={t('createCard.cardDefaultAgent')}
                    value={
                      (d.defaultAgentId && agents.some(item => item.id === d.defaultAgentId)
                        ? d.defaultAgentId
                        : defaultCardAgentId) ?? ''
                    }
                    onChange={v => onUpdateDraft(idx, { defaultAgentId: v || null })}
                    className="meta-select"
                    placeholder={t('projectModal.selectDefaultAgent')}
                    options={agents.map(a => ({
                      value: a.id,
                      label: formatAgentChipLabel(a),
                      dotColor: a.online ? '#06d6a0' : '#eab308',
                    }))}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <AttachmentPicker
        ref={attachmentPickerRef}
        projectId={projectId}
        attachments={attachments}
        onChange={onAttachmentsChange}
        disabled={submitting}
      />
      <div className="modal-actions split">
        <button type="button" className="btn ghost" onClick={onResetToInput}>
          {t('createCard.backToEdit')}
        </button>
        <div className="modal-actions-right">
          <button type="button" className="btn ghost" onClick={onMinimize}>
            {t('createCard.minimizeToStatusBar')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={submitting || selectedDraftCount === 0}
            onClick={onCommit}
          >
            {t('createCard.confirmCreateMulti', { count: selectedDraftCount })}
          </button>
        </div>
      </div>
    </div>
  );
}
