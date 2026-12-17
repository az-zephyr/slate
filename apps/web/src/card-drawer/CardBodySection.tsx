import { Check, FilePenLine, ListTree, Loader2, Pencil } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { MarkdownContent } from '../MarkdownContent';
import type { PatchCardFn } from './utils';

const saveModifier = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

export interface CardBodyHandle {
  dismissEditing: () => boolean;
}

interface CardBodySectionProps {
  body: string;
  pending: boolean;
  onPatchCard: PatchCardFn;
  onEditingChange: (editing: boolean) => void;
  showClarifyAction?: boolean;
  clarifyDisabled?: boolean;
  clarifyRunning?: boolean;
  clarifyTooltip?: string;
  onClarify?: () => void;
}

export const CardBodySection = forwardRef<CardBodyHandle, CardBodySectionProps>(function CardBodySection(
  {
    body,
    pending,
    onPatchCard,
    onEditingChange,
    showClarifyAction = false,
    clarifyDisabled = false,
    clarifyRunning = false,
    clarifyTooltip,
    onClarify,
  },
  ref,
) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const saveLabel = saving ? t('common.saving') : t('card.body.saveButton');

  const mountedRef = useRef(true);
  const savingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function startEditing() {
    setDraft(body);
    setError('');
    setEditing(true);
    onEditingChange(true);
  }

  const stopEditing = useCallback(() => {
    setError('');
    setEditing(false);
    onEditingChange(false);
  }, [onEditingChange]);

  useImperativeHandle(
    ref,
    () => ({
      dismissEditing() {
        if (!editing) return false;
        if (!saving) stopEditing();
        return true;
      },
    }),
    [editing, saving, stopEditing],
  );

  async function saveBody() {
    if (pending || savingRef.current) return;
    if (draft === body) {
      stopEditing();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const ok = await onPatchCard(
        { body: draft },
        { onError: message => setError(message || t('card.body.saveFailed')) },
      );
      if (ok && mountedRef.current) {
        stopEditing();
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  return (
    <section className="clean-section">
      <div className="section-row doc-heading">
        <h3>{t('card.body.title')}</h3>
        {!editing && (
          <button
            type="button"
            className="btn ghost xs has-tooltip tooltip-right"
            data-tooltip={t('card.body.editTooltip')}
            onClick={startEditing}
          >
            <Pencil size={12} /> {t('common.edit')}
          </button>
        )}
      </div>
      {editing ? (
        <div className="body-editor">
          <textarea
            rows={6}
            value={draft}
            readOnly={saving}
            autoFocus
            aria-label={t('card.body.textareaAria')}
            aria-busy={saving}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'body-format body-inline-error' : 'body-format'}
            onChange={e => {
              setDraft(e.target.value);
              if (error) setError('');
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (!saving) stopEditing();
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (!pending && !saving) void saveBody();
              }
            }}
            placeholder={t('card.body.placeholder')}
          />
          {error && (
            <div id="body-inline-error" className="body-editor-error" role="alert">
              {error}
            </div>
          )}
          <div className="body-editor-footer">
            <span id="body-format" className="body-editor-format">
              <FilePenLine size={14} aria-hidden="true" /> Markdown
            </span>
            <button type="button" className="btn ghost small" disabled={saving} onClick={stopEditing}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn primary small"
              aria-label={saveLabel}
              aria-busy={saving}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              disabled={pending || saving}
              onClick={() => void saveBody()}
            >
              {saving ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Check size={14} aria-hidden="true" />
              )}
              {saveLabel}
              <kbd>{saveModifier} ↵</kbd>
            </button>
          </div>
        </div>
      ) : (
        <div
          className="doc-body"
          onClick={() => {
            if (window.getSelection()?.toString()) return;
            startEditing();
          }}
        >
          {body ? (
            <MarkdownContent content={body} />
          ) : (
            <div className="doc-body-empty">
              <p className="muted">{t('card.body.emptyHint')}</p>
              {showClarifyAction &&
                (clarifyRunning ? (
                  <span className="doc-body-running-pill" role="status">
                    <span className="pulse-dot" />
                    <span>{t('card.runs.status.running')}</span>
                  </span>
                ) : (
                  onClarify && (
                    <button
                      type="button"
                      className="btn xs clarify-btn has-tooltip tooltip-right"
                      data-tooltip={clarifyTooltip}
                      disabled={clarifyDisabled}
                      onClick={e => {
                        e.stopPropagation();
                        onClarify();
                      }}
                    >
                      <ListTree size={13} aria-hidden="true" />
                      {t('card.clarifyAction')}
                    </button>
                  )
                ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
