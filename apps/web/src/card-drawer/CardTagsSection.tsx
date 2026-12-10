import { Tag, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { PatchCardFn } from './utils';

interface CardTagsSectionProps {
  tags: string[];
  pending: boolean;
  onPatchCard: PatchCardFn;
}

export function CardTagsSection({ tags, pending, onPatchCard }: CardTagsSectionProps) {
  const { t } = useI18n();
  const [newTag, setNewTag] = useState('');
  const [tagError, setTagError] = useState('');
  const [addingTag, setAddingTag] = useState(false);

  const tagInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function addTag(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const tag = newTag.trim();
    if (!tag) return;
    if (tags.includes(tag)) {
      setTagError(t('card.tags.duplicateError', { tag }));
      return;
    }
    setTagError('');
    setAddingTag(true);
    try {
      const ok = await onPatchCard(
        { tags: [...tags, tag] },
        { onError: message => setTagError(message || t('card.tags.addFailed')) },
      );
      if (ok && mountedRef.current) {
        setNewTag('');
        requestAnimationFrame(() => tagInputRef.current?.focus());
      }
    } finally {
      if (mountedRef.current) setAddingTag(false);
    }
  }

  async function removeTag(tag: string) {
    if (pending) return;
    setTagError('');
    await onPatchCard(
      { tags: tags.filter(entry => entry !== tag) },
      { onError: message => setTagError(message || t('card.tags.removeFailed')) },
    );
  }

  return (
    <div className="meta-strip">
      <div className="tags-section">
        <div className="tags-bar">
          <Tag size={13} className="tags-icon" aria-hidden="true" />
          {tags.map(tag => (
            <span key={tag} className="tag-chip">
              <span>{tag}</span>
              <button
                type="button"
                className="has-tooltip"
                data-tooltip={t('card.tags.removeTooltip')}
                disabled={pending}
                onClick={() => void removeTag(tag)}
                aria-label={t('card.tags.removeAria', { tag })}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
          <form className={`tag-add-form ${tagError ? 'has-error' : ''}`} onSubmit={e => void addTag(e)}>
            <input
              ref={tagInputRef}
              value={newTag}
              disabled={pending}
              onChange={e => {
                setNewTag(e.target.value);
                if (tagError) setTagError('');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                  e.preventDefault();
                  return;
                }
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Escape' && (newTag || tagError)) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!addingTag) {
                    setNewTag('');
                    setTagError('');
                  }
                }
              }}
              placeholder={addingTag ? t('card.checklist.adding') : t('card.tags.placeholder')}
              maxLength={40}
              aria-label={t('card.tags.inputAria')}
              aria-invalid={Boolean(tagError)}
              aria-describedby={tagError ? 'tag-inline-error' : undefined}
            />
            {newTag.trim() && (
              <button
                type="submit"
                className="tag-add-submit"
                disabled={pending}
                aria-label={t('card.tags.confirmAria')}
              >
                {addingTag ? t('card.checklist.adding') : t('common.add')}
              </button>
            )}
          </form>
          {tags.length >= 20 && (
            <span className="tags-limit-badge has-tooltip" data-tooltip={t('card.tags.limitTooltip')}>
              {tags.length}/20
            </span>
          )}
        </div>
        {tagError && (
          <div id="tag-inline-error" className="inline-add-error" role="alert">
            {tagError}
          </div>
        )}
      </div>
    </div>
  );
}
