import type { CardGitSummary } from '@slate/contracts';
import { Check, FileDiff, GitBranch } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { getCardGitSummary } from '../api';
import { useI18n } from '../i18n';
import { GitDiffModal } from './GitDiffModal';
import { summarizeGitLineStats } from './git-diff-utils';

export interface CardGitHandle {
  dismissDiff: () => boolean;
}

interface CardGitSectionProps {
  cardId: string;
  refreshTick: number;
  onQuoteFile: (snippet: string) => void;
}

export const CardGitSection = forwardRef<CardGitHandle, CardGitSectionProps>(function CardGitSection(
  { cardId, refreshTick, onQuoteFile },
  ref,
) {
  const { t } = useI18n();
  const [summary, setSummary] = useState<CardGitSummary | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    void refreshTick;
    const controller = new AbortController();
    void getCardGitSummary(cardId, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setSummary(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cardId, refreshTick]);

  useImperativeHandle(
    ref,
    () => ({
      dismissDiff() {
        if (!modalOpen) return false;
        setModalOpen(false);
        return true;
      },
    }),
    [modalOpen],
  );

  if (!summary?.available) return null;

  const extraUntracked = Math.max(0, summary.untrackedTotal - summary.files.filter(f => f.status === '?').length);
  const totalFiles = summary.files.length + extraUntracked;
  const stats = summarizeGitLineStats(summary.files);
  const isMergedClean = summary.merged && totalFiles === 0;

  return (
    <>
      <section className="clean-section compact-block">
        <div className="git-summary-bar">
          <div className="git-inline-row">
            <h3>{t('card.git.title')}</h3>
            {summary.branch && (
              <span className="branch-chip">
                <GitBranch size={11} /> {summary.branch}
              </span>
            )}
            {isMergedClean ? (
              <span className="git-merged-badge">
                <Check size={11} aria-hidden="true" />
                {summary.baseBranch ? t('card.git.mergedInto', { base: summary.baseBranch }) : t('card.git.merged')}
              </span>
            ) : (
              <>
                {summary.baseBranch && <span className="git-mono-muted">→ {summary.baseBranch}</span>}
                {(summary.commitsAhead > 0 || summary.commitsBehind > 0) && (
                  <span className="git-stat">
                    {summary.commitsAhead > 0 && <span className="is-add">+{summary.commitsAhead}</span>}
                    {summary.commitsBehind > 0 && <span className="is-warn">-{summary.commitsBehind}</span>}
                  </span>
                )}
                <span className="git-mono-muted">
                  {totalFiles > 0 ? t('card.git.totalFilesSummary', { count: totalFiles }) : t('card.git.noChangesYet')}
                </span>
                {(stats.additions > 0 || stats.deletions > 0) && (
                  <span className="git-stat">
                    {stats.additions > 0 && <span className="is-add">+{stats.additions}</span>}
                    {stats.deletions > 0 && <span className="is-del">-{stats.deletions}</span>}
                  </span>
                )}
              </>
            )}
          </div>
          {summary.files.length > 0 && (
            <button type="button" className="btn ghost xs" onClick={() => setModalOpen(true)}>
              <FileDiff size={13} aria-hidden="true" />
              {t('card.git.viewDiff')}
            </button>
          )}
        </div>
      </section>

      {modalOpen && (
        <GitDiffModal cardId={cardId} summary={summary} onQuoteFile={onQuoteFile} onClose={() => setModalOpen(false)} />
      )}
    </>
  );
});
