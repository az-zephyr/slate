import { type CardSummary, cardStatusLabels } from '@slate/contracts';
import { Plus } from 'lucide-react';
import { type FormEvent, forwardRef, useImperativeHandle, useState } from 'react';

export interface CardSubcardsHandle {
  dismissForm: () => boolean;
}

interface CardSubcardsSectionProps {
  subcards: CardSummary[];
  pending: boolean;
  onSelectCard: (cardId: string) => void;
  onCreateChild: (title: string, onError: (message: string) => void) => Promise<boolean>;
}

export const CardSubcardsSection = forwardRef<CardSubcardsHandle, CardSubcardsSectionProps>(
  function CardSubcardsSection({ subcards, pending, onSelectCard, onCreateChild }, ref) {
    const [newChildTitle, setNewChildTitle] = useState('');
    const [childError, setChildError] = useState('');
    const [addingChild, setAddingChild] = useState(false);
    const [submittingChild, setSubmittingChild] = useState(false);

    useImperativeHandle(
      ref,
      () => ({
        dismissForm() {
          if (!addingChild) return false;
          if (!submittingChild) {
            setNewChildTitle('');
            setChildError('');
            setAddingChild(false);
          }
          return true;
        },
      }),
      [addingChild, submittingChild],
    );

    async function addChildCard(e: FormEvent) {
      e.preventDefault();
      if (pending) return;
      const title = newChildTitle.trim();
      if (!title) return;
      setChildError('');
      setSubmittingChild(true);
      try {
        const ok = await onCreateChild(title, message => setChildError(message || '创建子任务失败'));
        if (ok) {
          setNewChildTitle('');
          setChildError('');
          setAddingChild(false);
        }
      } finally {
        setSubmittingChild(false);
      }
    }

    return (
      <section className="clean-section compact-block">
        <div className="section-row">
          <h3>子任务 ({subcards.length})</h3>
          {!addingChild && (
            <button
              type="button"
              className="btn ghost xs has-tooltip tooltip-right"
              data-tooltip="拆分一张关联子卡片"
              disabled={pending}
              onClick={() => {
                setChildError('');
                setAddingChild(true);
              }}
            >
              <Plus size={12} /> 拆分
            </button>
          )}
        </div>
        {subcards.length > 0 && (
          <div className="subcards-list">
            {subcards.map(child => (
              <button key={child.id} type="button" className="subcard-row" onClick={() => onSelectCard(child.id)}>
                <span className={`status-dot ${child.status}`} />
                <span className="subcard-title">{child.title}</span>
                <span className="muted xs">{cardStatusLabels[child.status]}</span>
              </button>
            ))}
          </div>
        )}
        {addingChild && (
          <form
            className={`inline-add ${childError ? 'has-error' : ''}`}
            onSubmit={e => void addChildCard(e)}
            onBlur={e => {
              if (
                !submittingChild &&
                !newChildTitle.trim() &&
                !childError &&
                !e.currentTarget.contains(e.relatedTarget as Node | null)
              ) {
                setAddingChild(false);
              }
            }}
          >
            <div className="inline-add-row">
              <input
                autoFocus
                value={newChildTitle}
                disabled={pending}
                maxLength={200}
                onChange={e => {
                  setNewChildTitle(e.target.value);
                  if (childError) setChildError('');
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                    e.preventDefault();
                    return;
                  }
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!submittingChild) {
                      setNewChildTitle('');
                      setChildError('');
                      setAddingChild(false);
                    }
                  }
                }}
                placeholder="输入子卡片标题，回车创建…"
                aria-label="子卡片标题"
                aria-invalid={Boolean(childError)}
                aria-describedby={childError ? 'child-card-inline-error' : undefined}
              />
              <button
                type="submit"
                className="btn ghost xs inline-add-submit"
                disabled={pending || !newChildTitle.trim()}
              >
                {submittingChild ? '创建中…' : '创建'}
              </button>
              <button
                type="button"
                className="btn ghost xs inline-add-submit"
                disabled={submittingChild}
                onClick={() => {
                  setNewChildTitle('');
                  setChildError('');
                  setAddingChild(false);
                }}
              >
                取消
              </button>
            </div>
          </form>
        )}
        {childError && (
          <div id="child-card-inline-error" className="inline-add-error" role="alert">
            {childError}
          </div>
        )}
      </section>
    );
  },
);
