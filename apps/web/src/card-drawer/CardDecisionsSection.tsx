import { type AgentInfo, type CardDecision, driverLabels } from '@slate/contracts';
import { Check, CheckCircle2, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DriverGlyph, shouldShowDriverBadge } from '../BrandMarks';
import { useI18n } from '../i18n';
import { formatEventTime, isAgentEligibleForProject } from './utils';

interface CardDecisionsSectionProps {
  projectId: string;
  agents: AgentInfo[];
  decisions: CardDecision[];
  pending: boolean;
  onResolve: (decisionId: string, payload: { optionId?: string; note?: string }) => Promise<boolean>;
  onDismiss: (decisionId: string) => Promise<void>;
}

/**
 * Renders pending human-in-the-loop decision cards with isolated option
 * selection and note draft state to avoid re-rendering the entire drawer.
 */
export function CardDecisionsSection({
  projectId,
  agents,
  decisions,
  pending,
  onResolve,
  onDismiss,
}: CardDecisionsSectionProps) {
  const { locale, t } = useI18n();
  const [selectedOptByDecision, setSelectedOptByDecision] = useState<Record<string, string>>({});
  const [noteByDecision, setNoteByDecision] = useState<Record<string, string>>({});

  const pendingDecisions = useMemo(() => decisions.filter(d => d.status === 'pending'), [decisions]);
  const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents]);

  if (pendingDecisions.length === 0) return null;

  async function handleResolve(decision: CardDecision, selectedId: string, trimmedNote: string) {
    if (!selectedId && !trimmedNote) return;
    const ok = await onResolve(decision.id, {
      ...(selectedId ? { optionId: selectedId } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
    });
    if (ok) {
      setNoteByDecision(prev => ({ ...prev, [decision.id]: '' }));
    }
  }

  return (
    <section className="decisions-stack" aria-label={t('card.decisions.aria')}>
      {pendingDecisions.map(d => {
        const defaultOpt = d.options.find(o => o.recommended) ?? d.options[0];
        const selectedId = selectedOptByDecision[d.id] ?? defaultOpt?.id ?? '';
        const note = noteByDecision[d.id] ?? '';
        const trimmedNote = note.trim();
        const canSubmit = Boolean(selectedId || trimmedNote);
        const canWakeAgent = isAgentEligibleForProject(agentById.get(d.agentId), projectId);

        return (
          <div key={d.id} className="decision-card">
            <div className="decision-card-head">
              <div className="decision-card-meta">
                <span className="decision-pill">{t('board.pendingDecision')}</span>
                <DriverGlyph variant={d.driver} size={13} />
                <strong>{d.agentName}</strong>
                {shouldShowDriverBadge(d.agentName, d.driver) && (
                  <span className="driver-badge xs">{driverLabels[d.driver]}</span>
                )}
                <time className="muted xs">{formatEventTime(d.createdAt, locale)}</time>
              </div>
              <button type="button" className="btn ghost xs" disabled={pending} onClick={() => void onDismiss(d.id)}>
                {t('card.decisions.dismiss')}
              </button>
            </div>

            <p className="decision-question">{d.question}</p>
            {d.context && <p className="decision-context">{d.context}</p>}

            {d.options.length > 0 && (
              <div className="decision-options" role="radiogroup" aria-label={d.question}>
                {d.options.map(opt => {
                  const active = selectedId === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`decision-option-btn ${active ? 'selected' : ''}`}
                      onClick={() => setSelectedOptByDecision(prev => ({ ...prev, [d.id]: opt.id }))}
                    >
                      <span className="decision-radio" aria-hidden="true" />
                      <span className="decision-option-body">
                        <span className="decision-option-title">
                          <span>{opt.label}</span>
                          {opt.recommended && (
                            <span className="decision-rec-tag">{t('card.decisions.recommended')}</span>
                          )}
                        </span>
                        {opt.description && <span className="decision-option-desc">{opt.description}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="decision-foot">
              <input
                value={note}
                onChange={e => setNoteByDecision(prev => ({ ...prev, [d.id]: e.target.value }))}
                onKeyDown={e => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit && !pending) {
                    e.preventDefault();
                    void handleResolve(d, selectedId, trimmedNote);
                  }
                }}
                placeholder={
                  d.options.length > 0
                    ? t('card.decisions.notePlaceholderOptional')
                    : t('card.decisions.notePlaceholderReply')
                }
              />
              <button
                type="button"
                className="btn primary small"
                disabled={pending || !canSubmit}
                onClick={() => void handleResolve(d, selectedId, trimmedNote)}
              >
                {canWakeAgent
                  ? t('card.decisions.confirmWake', { name: d.agentName })
                  : t('card.decisions.confirmPaused', { name: d.agentName })}
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

interface CardResolvedDecisionsSectionProps {
  decisions: CardDecision[];
}

export function CardResolvedDecisionsSection({ decisions }: CardResolvedDecisionsSectionProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);

  const resolvedDecisions = useMemo(() => decisions.filter(d => d.status === 'resolved'), [decisions]);
  if (resolvedDecisions.length === 0) return null;

  const latest = resolvedDecisions[resolvedDecisions.length - 1];
  const latestSummary = latest?.selectedOptionLabel || latest?.responseNote || '';

  return (
    <section className={`resolved-decisions${open ? ' is-open' : ''}`} aria-label={t('card.decisions.resolvedTitle')}>
      <button
        type="button"
        className="resolved-decisions-toggle"
        aria-expanded={open}
        aria-label={t('card.decisions.resolvedToggle', { count: resolvedDecisions.length })}
        onClick={() => setOpen(v => !v)}
      >
        <span className="resolved-decisions-lead">
          <CheckCircle2 size={14} className="resolved-decisions-check" aria-hidden="true" />
          <span className="resolved-decisions-title">{t('card.decisions.resolvedTitle')}</span>
          <span className="pill-count">{resolvedDecisions.length}</span>
        </span>
        {!open && latestSummary && <span className="resolved-decisions-preview">{latestSummary}</span>}
        <ChevronRight size={14} className={`resolved-decisions-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="resolved-decisions-list">
          {resolvedDecisions.map(d => (
            <div key={d.id} className="resolved-decision-item">
              <div className="resolved-decision-head">
                <span className="resolved-decision-question">{d.question}</span>
                <span className="resolved-decision-meta">
                  <DriverGlyph variant={d.driver} size={12} />
                  <span>{d.agentName}</span>
                  <time>{formatEventTime(d.resolvedAt ?? d.createdAt, locale)}</time>
                </span>
              </div>
              {(d.selectedOptionLabel || d.responseNote) && (
                <div className="resolved-decision-outcome">
                  {d.selectedOptionLabel && (
                    <span className="resolved-decision-choice-wrap">
                      <Check size={12} className="resolved-decision-choice-icon" aria-hidden="true" />
                      <span className="resolved-decision-choice">{d.selectedOptionLabel}</span>
                    </span>
                  )}
                  {d.responseNote && <p className="resolved-decision-note">{d.responseNote}</p>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
