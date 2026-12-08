import type { AgentInfo, CardAttachment, CardSummary } from '@slate/contracts';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { CardColorPicker } from '../CardColorPicker';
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
                {d.priority === 'high' && <span className="prio-pill high">高优</span>}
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
                    {d.parentId === dupCard.id ? `已转为《${dupCard.title}》子卡` : `与《${dupCard.title}》较相似`}
                  </span>
                  <button
                    type="button"
                    className="text-link xs"
                    onClick={() => onUpdateDraft(idx, { parentId: d.parentId === dupCard.id ? null : dupCard.id })}
                  >
                    {d.parentId === dupCard.id ? '改为独立卡' : '转为子卡'}
                  </button>
                </div>
              )}
              <div className="draft-meta-row">
                <div className="draft-tags">
                  {parseTagsText(d.tagsText).map(t => (
                    <span key={t} className="tag-chip">
                      {t}
                    </span>
                  ))}
                </div>
                <CardColorPicker
                  compact
                  value={d.color}
                  onChange={color => onUpdateDraft(idx, { color })}
                  disabled={submitting}
                  aria-label={`第 ${idx + 1} 张草稿颜色`}
                />
                {agents.length > 0 && (
                  <Select
                    aria-label="卡片默认 Agent"
                    value={
                      (d.defaultAgentId && agents.some(item => item.id === d.defaultAgentId)
                        ? d.defaultAgentId
                        : defaultCardAgentId) ?? ''
                    }
                    onChange={v => onUpdateDraft(idx, { defaultAgentId: v || null })}
                    className="meta-select"
                    placeholder="选择默认 Agent"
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
          ← 返回修改
        </button>
        <div className="modal-actions-right">
          <button type="button" className="btn ghost" onClick={onMinimize}>
            收起到状态栏
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={submitting || selectedDraftCount === 0}
            onClick={onCommit}
          >
            确认创建 ({selectedDraftCount} 张)
          </button>
        </div>
      </div>
    </div>
  );
}
