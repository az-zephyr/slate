import type { AgentInfo, CardAttachment, CardSummary } from '@slate/contracts';
import { AlertTriangle, CheckSquare, Plus, Trash2 } from 'lucide-react';
import { type Dispatch, type RefObject, type SetStateAction, useState } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { CardColorPicker } from '../CardColorPicker';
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
            <strong>补充确认（可选）：</strong>
            {clarifyQuestion}
          </p>
          <div className="draft-clarify-row">
            <input
              value={clarifyAnswer}
              onChange={e => setClarifyAnswer(e.target.value)}
              placeholder="补充一句重新整理，或直接改下方草稿…"
            />
            <button
              type="button"
              className="btn xs"
              disabled={!clarifyAnswer.trim() || submitting}
              onClick={() => onClarify(clarifyAnswer.trim())}
            >
              重新整理
            </button>
          </div>
        </div>
      )}

      {splitSuggestion && (
        <div className="draft-split-hint">
          <span>{splitSuggestion}</span>
          <button type="button" className="text-link xs" disabled={submitting} onClick={onSplitToMultiple}>
            拆成多张卡
          </button>
        </div>
      )}

      {dupCard && (
        <div className="draft-dup">
          <div className="draft-dup-text">
            <AlertTriangle size={14} />
            <span>
              {draft.parentId === dupCard.id
                ? `已设为《${dupCard.title}》的子卡`
                : `与已有卡片《${dupCard.title}》较相似${draft.duplicateReason ? `：${draft.duplicateReason}` : ''}`}
            </span>
          </div>
          <div className="draft-dup-actions">
            <button type="button" className="text-link xs" onClick={() => onOpenDuplicateCard(dupCard.id)}>
              查看已有卡
            </button>
            <button
              type="button"
              className="text-link xs"
              onClick={() => onUpdateDraft({ parentId: draft.parentId === dupCard.id ? null : dupCard.id })}
            >
              {draft.parentId === dupCard.id ? '改为独立卡' : '转为子卡'}
            </button>
          </div>
        </div>
      )}

      <label className="field">
        <span>任务标题 *</span>
        <input value={draft.title} onChange={e => onUpdateDraft({ title: e.target.value })} placeholder="任务标题" />
      </label>

      <label className="field">
        <span>任务文档（Markdown）</span>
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
        <span>任务清单 ({draft.checklist.length})</span>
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
                aria-label="删除清单项"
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
              placeholder="+ 添加任务清单项，回车追加…"
            />
            {newCheckItem.trim() && (
              <button type="button" className="btn ghost xs" onClick={addChecklistItem}>
                <Plus size={12} /> 添加
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="form-row">
        <div className="field">
          <span>初始列</span>
          <Select
            aria-label="初始列"
            value={draft.status}
            onChange={v => onUpdateDraft({ status: v })}
            options={COLUMNS.map(c => ({ value: c.id, label: c.label, dotColor: c.dotColor }))}
          />
        </div>
        <div className="field">
          <span>优先级</span>
          <Select
            aria-label="优先级"
            value={draft.priority}
            onChange={v => onUpdateDraft({ priority: v })}
            options={PRIORITY_OPTIONS}
          />
        </div>
      </div>

      <div className="field">
        <span>卡片颜色</span>
        <CardColorPicker value={draft.color} onChange={color => onUpdateDraft({ color })} disabled={submitting} />
      </div>

      <label className="field">
        <span>标签（空格或逗号分隔）</span>
        <input
          value={draft.tagsText}
          onChange={e => onUpdateDraft({ tagsText: e.target.value })}
          placeholder="例如：前端 鉴权"
        />
      </label>

      {agents.length > 0 && (
        <div className="field">
          <span>卡片默认 Agent</span>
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
          ← 返回修改
        </button>
        <div className="modal-actions-right">
          <button type="button" className="btn ghost" onClick={onMinimize}>
            收起到状态栏
          </button>
          <button type="button" className="btn primary" disabled={submitting || !draft.title.trim()} onClick={onCommit}>
            确认创建卡片
          </button>
        </div>
      </div>
    </div>
  );
}
