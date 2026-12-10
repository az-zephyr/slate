import type { CardColor, CardEvent, CardRevision, CardStatus, ChecklistItem, Priority } from '@slate/contracts';
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  Copy,
  FileDiff,
  History,
  Paperclip,
  Pencil,
  RotateCcw,
  Sparkles,
  StopCircle,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getCardColorLabel, getCardStatusLabel, getPriorityLabel, type TranslateFn, useI18n } from '../i18n';
import { formatEventTime } from './utils';

function AuditIcon({ type }: { type: CardEvent['type'] }) {
  if (type === 'card_created') return <Sparkles size={12} />;
  if (type === 'status_changed') return <ArrowRightLeft size={12} />;
  if (type === 'card_updated') return <Pencil size={12} />;
  if (type === 'output_added') return <Paperclip size={12} />;
  if (type === 'revision_reverted') return <RotateCcw size={12} />;
  return <StopCircle size={12} />;
}

function formatSnapshotField(snapshot: Record<string, unknown>, field: string, t: TranslateFn): string {
  const val = snapshot[field];
  if (field === 'body') return typeof val === 'string' && val.trim() ? val : t('card.audit.emptyBody');
  if (field === 'title') return String(val ?? '');
  if (field === 'priority') return val ? getPriorityLabel(t, val as Priority) : '';
  if (field === 'color') return val ? getCardColorLabel(t, val as CardColor) : t('color.none');
  if (field === 'tags')
    return Array.isArray(val) && val.length ? val.map(tag => `#${tag}`).join(' ') : t('card.audit.emptyTags');
  if (field === 'checklist') {
    const list = Array.isArray(val) ? (val as ChecklistItem[]) : [];
    return list.length
      ? list.map(i => `${i.done ? '[x]' : '[ ]'} ${i.text}`).join('\n')
      : t('card.audit.emptyChecklist');
  }
  return JSON.stringify(val ?? '');
}

interface CardAuditModalProps {
  open: boolean;
  auditEvents: CardEvent[];
  revisions: CardRevision[];
  onClose: () => void;
}

/**
 * Read-only audit timeline modal with per-revision snapshot diffs and
 * isolated expansion/clipboard feedback state.
 */
export function CardAuditModal({ open, auditEvents, revisions, onClose }: CardAuditModalProps) {
  const { locale, t } = useI18n();
  const [openDiffIds, setOpenDiffIds] = useState<Record<string, boolean>>({});
  const [copiedRevId, setCopiedRevId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const revisionById = useMemo(() => {
    const map = new Map<string, CardRevision>();
    for (const r of revisions) map.set(r.id, r);
    return map;
  }, [revisions]);

  if (!open) return null;

  async function copyOldContent(rev: CardRevision, fields: string[]) {
    const text = fields.map(f => formatSnapshotField(rev.beforeSnapshot, f, t)).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRevId(rev.id);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedRevId(prev => (prev === rev.id ? null : prev)), 1800);
    } catch {
      /* ignore clipboard failure */
    }
  }

  return (
    <div className="audit-modal-overlay" onClick={onClose}>
      <div
        className="audit-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('card.audit.modalAria')}
        onClick={e => e.stopPropagation()}
      >
        <header className="audit-modal-head">
          <div className="drawer-header-title">
            <History size={16} />
            <h3>{t('card.auditAria')}</h3>
            <span className="pill-count">{auditEvents.length}</span>
          </div>
          <button
            type="button"
            className="icon-btn has-tooltip tooltip-right"
            data-tooltip={t('agent.closeTooltip')}
            aria-label={t('card.audit.closeAria')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="audit-modal-body">
          {auditEvents.length === 0 ? (
            <p className="empty-state">{t('card.audit.empty')}</p>
          ) : (
            <div className="audit-timeline">
              {auditEvents.map(ev => {
                const revId = typeof ev.data.revisionId === 'string' ? ev.data.revisionId : null;
                const rev = revId ? revisionById.get(revId) : undefined;
                const changedFields = Array.isArray(ev.data.changedFields) ? (ev.data.changedFields as string[]) : [];
                const diffOpen = Boolean(revId && openDiffIds[revId]);
                const fromStatus = ev.data.fromStatus as CardStatus | undefined;
                const toStatus = ev.data.toStatus as CardStatus | undefined;
                const note = typeof ev.data.note === 'string' ? ev.data.note : '';
                const outLabel = (ev.data.output as { label?: string } | undefined)?.label;

                return (
                  <div key={ev.id} className="audit-item">
                    <div className="audit-row">
                      <span className={`audit-node ${ev.type}`}>
                        <AuditIcon type={ev.type} />
                      </span>
                      <div className="audit-main">
                        <strong className="audit-actor">{ev.actorName}</strong>
                        {ev.type === 'card_created' && <span className="audit-desc">{t('card.audit.created')}</span>}
                        {ev.type === 'status_changed' && (
                          <span className="audit-desc status-flow">
                            {fromStatus && (
                              <>
                                <span className={`mini-status ${fromStatus}`}>{getCardStatusLabel(t, fromStatus)}</span>
                                <ArrowRight size={11} className="muted" />
                              </>
                            )}
                            <span className={`mini-status ${toStatus ?? 'todo'}`}>
                              {toStatus ? getCardStatusLabel(t, toStatus) : String(ev.data.toStatus)}
                            </span>
                            {note && <span className="audit-note">· {note}</span>}
                          </span>
                        )}
                        {ev.type === 'card_updated' && (
                          <span className="audit-desc">
                            {String(ev.data.summary ?? t('card.audit.updatedFallback'))}
                          </span>
                        )}
                        {ev.type === 'output_added' && (
                          <span className="audit-desc">
                            {t('card.audit.outputAdded')}{' '}
                            <strong>{locale === 'en' ? `"${outLabel ?? ''}"` : `「${outLabel ?? ''}」`}</strong>
                          </span>
                        )}
                        {ev.type === 'revision_reverted' && (
                          <span className="audit-desc">
                            {String(ev.data.summary ?? t('card.audit.revertedFallback'))}
                          </span>
                        )}
                        {ev.type === 'agent_stop_requested' && (
                          <span className="audit-desc">
                            {t('card.audit.stopRequested', { name: String(ev.data.agentName ?? 'Agent') })}
                          </span>
                        )}
                        {rev && changedFields.length > 0 && (
                          <button
                            type="button"
                            className="audit-diff-toggle"
                            onClick={() => setOpenDiffIds(prev => ({ ...prev, [rev.id]: !prev[rev.id] }))}
                          >
                            <FileDiff size={11} />
                            {diffOpen ? t('card.audit.hideDiff') : t('card.audit.showDiff')}
                          </button>
                        )}
                      </div>
                      <time className="audit-time">{formatEventTime(ev.createdAt, locale)}</time>
                    </div>

                    {rev && diffOpen && (
                      <div className="audit-diff-box">
                        <div className="audit-diff-head">
                          <span>{t('card.audit.snapshotTitle', { version: rev.version })}</span>
                          <button
                            type="button"
                            className="btn ghost xs has-tooltip tooltip-right"
                            data-tooltip={t('card.audit.copyOldTooltip')}
                            onClick={() => void copyOldContent(rev, changedFields)}
                          >
                            {copiedRevId === rev.id ? (
                              <>
                                <Check size={11} /> {t('card.audit.copiedOld')}
                              </>
                            ) : (
                              <>
                                <Copy size={11} /> {t('card.audit.copyOld')}
                              </>
                            )}
                          </button>
                        </div>
                        <div className="audit-diff-grid">
                          <div className="diff-col before">
                            <span className="diff-label">{t('card.audit.before')}</span>
                            <pre>
                              {changedFields.map(f => formatSnapshotField(rev.beforeSnapshot, f, t)).join('\n')}
                            </pre>
                          </div>
                          <div className="diff-col after">
                            <span className="diff-label">{t('card.audit.after')}</span>
                            <pre>{changedFields.map(f => formatSnapshotField(rev.afterSnapshot, f, t)).join('\n')}</pre>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
