import { AlertTriangle, X } from 'lucide-react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const resolvedCancelLabel = cancelLabel ?? t('common.cancel');
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (!pending) onCancel();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, pending, onCancel]);

  if (!open) return null;

  return createPortal(
    <div className="modal-overlay confirm-overlay" onClick={() => !pending && onCancel()}>
      <div
        className="modal-card confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-desc"
        onClick={e => e.stopPropagation()}
      >
        <div className="confirm-head">
          <span className={`confirm-icon ${tone}`} aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <div className="confirm-copy">
            <h2 id="confirm-dialog-title">{title}</h2>
            <p id="confirm-dialog-desc">{description}</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('confirm.closeAria')}
            disabled={pending}
            onClick={onCancel}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-actions">
          <button type="button" className="btn ghost" disabled={pending} onClick={onCancel}>
            {resolvedCancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${tone === 'danger' ? 'danger-solid' : 'primary'}`}
            disabled={pending}
            onClick={onConfirm}
          >
            {pending ? t('confirm.processing') : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
