import type { CardDetail } from '@slate/contracts';
import { CheckSquare, Square, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import {
  buildChecklistOpPatch,
  type ChecklistMutationNotice,
  formatChecklistMutationError,
  type PatchCardFn,
} from './utils';

interface CardChecklistSectionProps {
  version: number;
  checklist: CardDetail['checklist'];
  checklistDone: number;
  checklistTotal: number;
  pending: boolean;
  onPatchCard: PatchCardFn;
}

export function CardChecklistSection({
  version,
  checklist,
  checklistDone,
  checklistTotal,
  pending,
  onPatchCard,
}: CardChecklistSectionProps) {
  const { locale, t } = useI18n();
  const [newCheck, setNewCheck] = useState('');
  const [checklistNotice, setChecklistNotice] = useState<ChecklistMutationNotice | null>(null);
  const [addingCheck, setAddingCheck] = useState(false);

  const checklistInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkPercent = checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : 0;

  async function addChecklistItem(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const text = newCheck.trim();
    if (!text) return;
    setChecklistNotice(null);
    setAddingCheck(true);
    const id = `chk-${crypto.randomUUID().slice(0, 12)}`;
    try {
      const ok = await onPatchCard(buildChecklistOpPatch(version, { op: 'add', id, text, done: false }), {
        refreshOnConflict: true,
        onError: (message, err) =>
          setChecklistNotice(formatChecklistMutationError(err, message || t('card.checklist.addFailed'), locale)),
      });
      if (ok && mountedRef.current) {
        setNewCheck('');
        requestAnimationFrame(() => checklistInputRef.current?.focus());
      }
    } finally {
      if (mountedRef.current) setAddingCheck(false);
    }
  }

  async function toggleCheck(id: string) {
    if (pending) return;
    const target = checklist.find(item => item.id === id);
    if (!target) return;
    setChecklistNotice(null);
    await onPatchCard(buildChecklistOpPatch(version, { op: 'update', id, done: !target.done }), {
      refreshOnConflict: true,
      onError: (message, err) =>
        setChecklistNotice(formatChecklistMutationError(err, message || t('card.checklist.updateFailed'), locale)),
    });
  }

  async function removeCheck(id: string) {
    if (pending) return;
    setChecklistNotice(null);
    await onPatchCard(buildChecklistOpPatch(version, { op: 'remove', id }), {
      refreshOnConflict: true,
      onError: (message, err) =>
        setChecklistNotice(formatChecklistMutationError(err, message || t('card.checklist.removeFailed'), locale)),
    });
  }

  return (
    <section className="clean-section">
      <div className="section-row">
        <h3>{t('card.checklist.title')}</h3>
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
      {checklistNotice?.isConflict && (
        <div className="checklist-conflict-notice" role="status" aria-live="polite">
          <span>{checklistNotice.message}</span>
          <button
            type="button"
            className="icon-btn xs"
            aria-label={t('card.checklist.closeConflictAria')}
            onClick={() => setChecklistNotice(null)}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {checklist.length > 0 && (
        <div className="checklist-items">
          {checklist.map(item => (
            <div key={item.id} className={`check-row ${item.done ? 'done' : ''}`}>
              <button
                type="button"
                className="check-toggle"
                aria-pressed={item.done}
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
                  data-tooltip={t('card.checklist.deleteItem')}
                  aria-label={t('card.checklist.deleteItem')}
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
      <form
        className={`inline-add ${checklistNotice && !checklistNotice.isConflict ? 'has-error' : ''}`}
        onSubmit={e => void addChecklistItem(e)}
      >
        <div className="inline-add-row">
          <input
            ref={checklistInputRef}
            value={newCheck}
            disabled={pending}
            maxLength={500}
            onChange={e => {
              setNewCheck(e.target.value);
              if (checklistNotice) setChecklistNotice(null);
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                e.preventDefault();
              }
            }}
            placeholder={t('card.checklist.placeholder')}
            aria-label={t('card.checklist.inputAria')}
            aria-invalid={Boolean(checklistNotice && !checklistNotice.isConflict)}
            aria-describedby={checklistNotice && !checklistNotice.isConflict ? 'checklist-inline-error' : undefined}
          />
          <button type="submit" className="btn ghost xs inline-add-submit" disabled={pending || !newCheck.trim()}>
            {addingCheck ? t('card.checklist.adding') : t('card.checklist.addButton')}
          </button>
        </div>
        {checklistNotice && !checklistNotice.isConflict && (
          <div id="checklist-inline-error" className="inline-add-error" role="alert">
            {checklistNotice.message}
          </div>
        )}
      </form>
    </section>
  );
}
