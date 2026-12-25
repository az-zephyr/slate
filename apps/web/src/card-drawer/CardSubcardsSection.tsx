import type { CardDetail } from '@slate/contracts';
import { ChevronRight, Plus } from 'lucide-react';
import { type FormEvent, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { getCardStatusLabel, useI18n } from '../i18n';

export interface CardSubcardsHandle {
  dismissAdding: () => boolean;
}

interface CardSubcardsSectionProps {
  childrenCards: CardDetail['children'];
  pending: boolean;
  onSelectCard: (cardId: string) => void;
  onCreateChild: (title: string, onError: (message: string) => void) => Promise<boolean>;
}

export const CardSubcardsSection = forwardRef<CardSubcardsHandle, CardSubcardsSectionProps>(
  function CardSubcardsSection({ childrenCards, pending, onSelectCard, onCreateChild }, ref) {
    const { t } = useI18n();
    const [newChildTitle, setNewChildTitle] = useState('');
    const [childError, setChildError] = useState('');
    const [addingChild, setAddingChild] = useState(false);
    const [submittingChild, setSubmittingChild] = useState(false);

    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    const closeAdding = useCallback(() => {
      setNewChildTitle('');
      setChildError('');
      setAddingChild(false);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        dismissAdding() {
          if (!addingChild) return false;
          if (!submittingChild) closeAdding();
          return true;
        },
      }),
      [addingChild, submittingChild, closeAdding],
    );

    async function addChildCard(e: FormEvent) {
      e.preventDefault();
      if (pending) return;
      const title = newChildTitle.trim();
      if (!title) return;
      setChildError('');
      setSubmittingChild(true);
      try {
        const ok = await onCreateChild(title, message => setChildError(message || t('card.createSubcardFailed')));
        if (ok && mountedRef.current) {
          closeAdding();
        }
      } finally {
        if (mountedRef.current) setSubmittingChild(false);
      }
    }

    if (childrenCards.length === 0 && !addingChild) {
      return (
        <div className="compact-action-strip">
          <button
            type="button"
            className="compact-inline-trigger"
            disabled={pending}
            onClick={() => {
              setChildError('');
              setAddingChild(true);
            }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{t('card.subcards.splitButton')}</span>
          </button>
        </div>
      );
    }

    return (
      <section className="clean-section compact-block">
        <div className="section-row">
          <h3>{t('card.subcards.title', { count: childrenCards.length })}</h3>
          {!addingChild && (
            <button
              type="button"
              className="btn ghost xs has-tooltip tooltip-right"
              data-tooltip={t('card.subcards.splitTooltip')}
              disabled={pending}
              onClick={() => {
                setChildError('');
                setAddingChild(true);
              }}
            >
              <Plus size={12} /> {t('card.subcards.splitShort')}
            </button>
          )}
        </div>
        {childrenCards.length > 0 && (
          <div className="subcards-list">
            {childrenCards.map(child => (
              <button key={child.id} type="button" className="subcard-row" onClick={() => onSelectCard(child.id)}>
                <span className={`status-dot ${child.status}`} aria-hidden="true" />
                <span className="subcard-title" title={child.title}>
                  {child.title}
                </span>
                <span className="subcard-status">{getCardStatusLabel(t, child.status)}</span>
                <ChevronRight size={13} className="subcard-chevron" aria-hidden="true" />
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
                    if (!submittingChild) closeAdding();
                  }
                }}
                placeholder={t('card.subcards.placeholder')}
                aria-label={t('card.subcards.inputAria')}
                aria-invalid={Boolean(childError)}
                aria-describedby={childError ? 'child-card-inline-error' : undefined}
              />
              <button
                type="submit"
                className="btn ghost xs inline-add-submit"
                disabled={pending || !newChildTitle.trim()}
              >
                {submittingChild ? t('common.creating') : t('card.subcards.createButton')}
              </button>
              <button
                type="button"
                className="btn ghost xs inline-add-submit"
                disabled={submittingChild}
                onClick={closeAdding}
              >
                {t('common.cancel')}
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
