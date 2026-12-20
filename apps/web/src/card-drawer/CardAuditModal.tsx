import type { CardColor, CardEvent, CardRevision, CardStatus, ChecklistItem, Priority } from '@slate/contracts';
import { ArrowRight, Check, CircleCheck, CircleHelp, Copy, FileDiff, ListTree, Play, RotateCw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getCardColorLabel, getCardStatusLabel, getPriorityLabel, type TranslateFn, useI18n } from '../i18n';
import { formatEventTime } from './utils';

function AuditHistoryIcon() {
  return (
    <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.6 6.4A5.7 5.7 0 1 1 3.3 11.4"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M1.9 3.1v3.5h3.5"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.3 4.8v3.4l2.4 1.45"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AuditIcon({ type }: { type: CardEvent['type'] }) {
  if (type === 'card_created') {
    return (
      <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.4c.55 4.1 2.05 5.6 6.15 6.15-4.1.55-5.6 2.05-6.15 6.15-.55-4.1-2.05-5.6-6.15-6.15 4.1-.55 5.6-2.05 6.15-6.15Z"
          fill="currentColor"
          transform="translate(0 0.45)"
        />
      </svg>
    );
  }
  if (type === 'status_changed') {
    return (
      <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.4 5.3h10.8m0 0-2.7-2.7m2.7 2.7-2.7 2.7"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M13.6 10.7H2.8m0 0 2.7-2.7m-2.7 2.7 2.7 2.7"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (type === 'card_updated') {
    return (
      <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M11.35 1.85a1.85 1.85 0 0 1 2.62 2.62l-7.55 7.55-3.82 1.08 1.08-3.82 7.67-7.43Z" fill="currentColor" />
        <path
          d="M9.75 3.45l2.8 2.8"
          stroke="var(--audit-coin-cutout, #f2ebe0)"
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (type === 'output_added') {
    return (
      <svg className="audit-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M20.6 11.7 12.3 20a5.25 5.25 0 0 1-7.42-7.42l9.1-9.1a3.5 3.5 0 0 1 4.95 4.95l-9.1 9.1a1.75 1.75 0 0 1-2.48-2.48l8.15-8.15"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (type === 'revision_reverted') {
    return (
      <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.9 6.2h6.3a3.7 3.7 0 1 1 0 7.4H5.8"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M5.4 3.5 2.6 6.2l2.8 2.7"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (type === 'agent_start_requested') {
    return <Play size={13} className="audit-glyph" aria-hidden="true" />;
  }
  if (type === 'agent_retry_requested') {
    return <RotateCw size={14} className="audit-glyph" aria-hidden="true" />;
  }
  if (type === 'card_clarify_requested') {
    return <ListTree size={14} className="audit-glyph" aria-hidden="true" />;
  }
  if (type === 'decision_created') {
    return <CircleHelp size={14} className="audit-glyph" aria-hidden="true" />;
  }
  if (type === 'decision_resolved') {
    return <CircleCheck size={14} className="audit-glyph" aria-hidden="true" />;
  }
  return (
    <svg className="audit-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.4 1.75h5.2l3.65 3.65v5.2l-3.65 3.65H5.4L1.75 10.6V5.4L5.4 1.75Z" fill="currentColor" />
    </svg>
  );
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
            <span className="audit-head-coin" aria-hidden="true">
              <AuditHistoryIcon />
            </span>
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
                            <span className={`mini-status ${toStatus ?? 'open'}`}>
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
                        {ev.type === 'agent_start_requested' && (
                          <span className="audit-desc">
                            {t('card.audit.startRequested', { name: String(ev.data.agentName ?? 'Agent') })}
                            {note && <span className="audit-note"> · {note}</span>}
                          </span>
                        )}
                        {ev.type === 'agent_stop_requested' && (
                          <span className="audit-desc">
                            {t('card.audit.stopRequested', { name: String(ev.data.agentName ?? 'Agent') })}
                          </span>
                        )}
                        {ev.type === 'agent_retry_requested' && (
                          <span className="audit-desc">
                            {t('card.audit.retryRequested', { name: String(ev.data.agentName ?? 'Agent') })}
                          </span>
                        )}
                        {ev.type === 'card_clarify_requested' && (
                          <span className="audit-desc">
                            {t('card.audit.clarifyRequested', { name: String(ev.data.agentName ?? 'Agent') })}
                            {note && <span className="audit-note"> · {note}</span>}
                          </span>
                        )}
                        {ev.type === 'decision_created' && (
                          <span className="audit-desc">
                            {t('card.audit.decisionCreated')}
                            {typeof ev.data.question === 'string' && ev.data.question && (
                              <span className="audit-note"> · {ev.data.question}</span>
                            )}
                          </span>
                        )}
                        {ev.type === 'decision_resolved' && (
                          <span className="audit-desc">
                            {t('card.audit.decisionResolved')}
                            {typeof ev.data.selectedOptionLabel === 'string' && ev.data.selectedOptionLabel && (
                              <>
                                {' '}
                                <strong>{ev.data.selectedOptionLabel}</strong>
                              </>
                            )}
                            {note && <span className="audit-note"> · {note}</span>}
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
