import {
  type CardColor,
  type CardEvent,
  type CardRevision,
  type CardStatus,
  type ChecklistItem,
  cardColorLabels,
  cardStatusLabels,
  type Priority,
  priorityLabels,
} from '@slate/contracts';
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
import { formatEventTime } from './utils';

function AuditIcon({ type }: { type: CardEvent['type'] }) {
  if (type === 'card_created') return <Sparkles size={12} />;
  if (type === 'status_changed') return <ArrowRightLeft size={12} />;
  if (type === 'card_updated') return <Pencil size={12} />;
  if (type === 'output_added') return <Paperclip size={12} />;
  if (type === 'revision_reverted') return <RotateCcw size={12} />;
  return <StopCircle size={12} />;
}

function formatSnapshotField(snapshot: Record<string, unknown>, field: string): string {
  const val = snapshot[field];
  if (field === 'body') return typeof val === 'string' && val.trim() ? val : '（空）';
  if (field === 'title') return String(val ?? '');
  if (field === 'priority') return priorityLabels[val as Priority] ?? String(val ?? '');
  if (field === 'color') return val ? (cardColorLabels[val as CardColor] ?? String(val)) : '无颜色';
  if (field === 'tags') return Array.isArray(val) && val.length ? val.map(t => `#${t}`).join(' ') : '（无标签）';
  if (field === 'checklist') {
    const list = Array.isArray(val) ? (val as ChecklistItem[]) : [];
    return list.length ? list.map(i => `${i.done ? '[x]' : '[ ]'} ${i.text}`).join('\n') : '（空清单）';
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
    const text = fields.map(f => formatSnapshotField(rev.beforeSnapshot, f)).join('\n\n');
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
        aria-label="只读审计记录"
        onClick={e => e.stopPropagation()}
      >
        <header className="audit-modal-head">
          <div className="drawer-header-title">
            <History size={16} />
            <h3>审计记录</h3>
            <span className="pill-count">{auditEvents.length}</span>
          </div>
          <button
            type="button"
            className="icon-btn has-tooltip tooltip-right"
            data-tooltip="关闭 (Esc)"
            aria-label="关闭审计记录"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="audit-modal-body">
          {auditEvents.length === 0 ? (
            <p className="empty-state">暂无审计记录。</p>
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
                        {ev.type === 'card_created' && <span className="audit-desc">创建了卡片</span>}
                        {ev.type === 'status_changed' && (
                          <span className="audit-desc status-flow">
                            {fromStatus && (
                              <>
                                <span className={`mini-status ${fromStatus}`}>{cardStatusLabels[fromStatus]}</span>
                                <ArrowRight size={11} className="muted" />
                              </>
                            )}
                            <span className={`mini-status ${toStatus ?? 'todo'}`}>
                              {toStatus ? cardStatusLabels[toStatus] : String(ev.data.toStatus)}
                            </span>
                            {note && <span className="audit-note">· {note}</span>}
                          </span>
                        )}
                        {ev.type === 'card_updated' && (
                          <span className="audit-desc">{String(ev.data.summary ?? '更新了卡片')}</span>
                        )}
                        {ev.type === 'output_added' && (
                          <span className="audit-desc">
                            挂载了产出 <strong>「{outLabel ?? ''}」</strong>
                          </span>
                        )}
                        {ev.type === 'revision_reverted' && (
                          <span className="audit-desc">{String(ev.data.summary ?? '恢复了历史版本')}</span>
                        )}
                        {ev.type === 'agent_stop_requested' && (
                          <span className="audit-desc">请求停止 {String(ev.data.agentName ?? 'Agent')}</span>
                        )}
                        {rev && changedFields.length > 0 && (
                          <button
                            type="button"
                            className="audit-diff-toggle"
                            onClick={() => setOpenDiffIds(prev => ({ ...prev, [rev.id]: !prev[rev.id] }))}
                          >
                            <FileDiff size={11} />
                            {diffOpen ? '收起差异' : '查看差异'}
                          </button>
                        )}
                      </div>
                      <time className="audit-time">{formatEventTime(ev.createdAt)}</time>
                    </div>

                    {rev && diffOpen && (
                      <div className="audit-diff-box">
                        <div className="audit-diff-head">
                          <span>只读审计快照 · v{rev.version}</span>
                          <button
                            type="button"
                            className="btn ghost xs has-tooltip tooltip-right"
                            data-tooltip="复制修改前的内容以便手动编辑复用"
                            onClick={() => void copyOldContent(rev, changedFields)}
                          >
                            {copiedRevId === rev.id ? (
                              <>
                                <Check size={11} /> 已复制旧版
                              </>
                            ) : (
                              <>
                                <Copy size={11} /> 复制旧版
                              </>
                            )}
                          </button>
                        </div>
                        <div className="audit-diff-grid">
                          <div className="diff-col before">
                            <span className="diff-label">修改前</span>
                            <pre>{changedFields.map(f => formatSnapshotField(rev.beforeSnapshot, f)).join('\n')}</pre>
                          </div>
                          <div className="diff-col after">
                            <span className="diff-label">修改后</span>
                            <pre>{changedFields.map(f => formatSnapshotField(rev.afterSnapshot, f)).join('\n')}</pre>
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
