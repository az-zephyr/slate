import type { ChecklistItem } from '@slate/contracts';
import { CheckSquare, Square, Trash2 } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';

interface CardChecklistSectionProps {
  checklist: ChecklistItem[];
  checklistDone: number;
  checklistTotal: number;
  pending: boolean;
  onPatchChecklist: (checklist: ChecklistItem[], onError: (message: string) => void) => Promise<boolean>;
}

export function CardChecklistSection({
  checklist,
  checklistDone,
  checklistTotal,
  pending,
  onPatchChecklist,
}: CardChecklistSectionProps) {
  const [newCheck, setNewCheck] = useState('');
  const [checklistError, setChecklistError] = useState('');
  const [addingCheck, setAddingCheck] = useState(false);
  const checklistInputRef = useRef<HTMLInputElement>(null);

  const checkPercent = checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : 0;

  async function addChecklistItem(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const text = newCheck.trim();
    if (!text) return;
    setChecklistError('');
    setAddingCheck(true);
    const id = `chk-${crypto.randomUUID().slice(0, 12)}`;
    const next: ChecklistItem[] = [...checklist, { id, text, done: false, updatedBy: '我' }];
    try {
      const ok = await onPatchChecklist(next, message => setChecklistError(message || '添加清单项失败'));
      if (ok) {
        setNewCheck('');
        requestAnimationFrame(() => checklistInputRef.current?.focus());
      }
    } finally {
      setAddingCheck(false);
    }
  }

  async function toggleCheck(id: string) {
    if (pending) return;
    setChecklistError('');
    const next = checklist.map(item => (item.id === id ? { ...item, done: !item.done, updatedBy: '我' } : item));
    await onPatchChecklist(next, message => setChecklistError(message || '更新清单项状态失败'));
  }

  async function removeCheck(id: string) {
    if (pending) return;
    setChecklistError('');
    await onPatchChecklist(
      checklist.filter(item => item.id !== id),
      message => setChecklistError(message || '删除清单项失败'),
    );
  }

  return (
    <section className="clean-section">
      <div className="section-row">
        <h3>任务清单</h3>
        {checklistTotal > 0 && (
          <div className="check-progress">
            <span className="muted xs">
              {checklistDone}/{checklistTotal}
            </span>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${checkPercent}%` }} />
            </div>
          </div>
        )}
      </div>
      {checklist.length > 0 && (
        <div className="checklist-items">
          {checklist.map(item => (
            <div key={item.id} className={`check-row ${item.done ? 'done' : ''}`}>
              <button
                type="button"
                className="check-toggle"
                disabled={pending}
                onClick={() => void toggleCheck(item.id)}
              >
                {item.done ? (
                  <CheckSquare size={15} className="check-done-icon" />
                ) : (
                  <Square size={15} className="muted" />
                )}
                <span>{item.text}</span>
              </button>
              <div className="check-row-meta">
                {item.updatedBy && <small className="muted xs">{item.updatedBy}</small>}
                <button
                  type="button"
                  className="icon-btn xs danger check-del has-tooltip tooltip-right"
                  data-tooltip="删除此项"
                  aria-label="删除此项"
                  disabled={pending}
                  onClick={() => void removeCheck(item.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <form className={`inline-add ${checklistError ? 'has-error' : ''}`} onSubmit={e => void addChecklistItem(e)}>
        <div className="inline-add-row">
          <input
            ref={checklistInputRef}
            value={newCheck}
            disabled={pending}
            maxLength={500}
            onChange={e => {
              setNewCheck(e.target.value);
              if (checklistError) setChecklistError('');
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                e.preventDefault();
              }
            }}
            placeholder="+ 添加任务清单项，回车保存…"
            aria-label="添加任务清单项"
            aria-invalid={Boolean(checklistError)}
            aria-describedby={checklistError ? 'checklist-inline-error' : undefined}
          />
          <button type="submit" className="btn ghost xs inline-add-submit" disabled={pending || !newCheck.trim()}>
            {addingCheck ? '添加中…' : '添加'}
          </button>
        </div>
        {checklistError && (
          <div id="checklist-inline-error" className="inline-add-error" role="alert">
            {checklistError}
          </div>
        )}
      </form>
    </section>
  );
}
