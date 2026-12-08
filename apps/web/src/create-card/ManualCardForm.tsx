import type { AgentInfo, CardAttachment, CardColor, CardStatus, Priority, Project } from '@slate/contracts';
import { type Dispatch, type FormEvent, type RefObject, type SetStateAction, useState } from 'react';
import { AttachmentPicker, type AttachmentPickerHandle } from '../AttachmentPicker';
import { api } from '../api';
import { CardColorPicker } from '../CardColorPicker';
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
      onError(err instanceof Error ? err.message : '创建卡片失败');
    } finally {
      onSubmittingChange(false);
    }
  }

  return (
    <form className="ai-stage" onSubmit={e => void submitManual(e)}>
      <label className="field">
        <span>任务标题 *</span>
        <input
          autoFocus
          required
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="一句明确的目标或想法即可，详细方案可交给 Agent 补充"
        />
      </label>
      <label className="field">
        <span>任务文档（可选）</span>
        <textarea rows={4} value={body} onChange={e => setBody(e.target.value)} placeholder="补充背景或验收要点…" />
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
          <span>初始列</span>
          <Select
            aria-label="初始列"
            value={status}
            onChange={setStatus}
            options={COLUMNS.map(c => ({ value: c.id, label: c.label, dotColor: c.dotColor }))}
          />
        </div>
        <div className="field">
          <span>优先级</span>
          <Select aria-label="优先级" value={priority} onChange={setPriority} options={PRIORITY_OPTIONS} />
        </div>
      </div>
      <div className="field">
        <span>卡片颜色</span>
        <CardColorPicker value={color} onChange={setColor} disabled={submitting} />
      </div>
      <label className="field">
        <span>标签</span>
        <input value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="例如：前端 架构" />
      </label>
      {agents.length > 0 && (
        <div className="field">
          <span>卡片默认 Agent</span>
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
          取消
        </button>
        <button type="submit" className="btn primary" disabled={submitting}>
          创建卡片
        </button>
      </div>
    </form>
  );
}
