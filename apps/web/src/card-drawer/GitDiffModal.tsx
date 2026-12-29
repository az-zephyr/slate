import type { CardGitFile, CardGitFileDiff, CardGitFileStatus, CardGitSummary } from '@slate/contracts';
import { FileCode2, GitBranch, MessageSquareQuote, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getCardGitFileDiff } from '../api';
import { useI18n } from '../i18n';
import { formatGitFileMentionSnippet, parseUnifiedDiff, splitGitFilePath } from './git-diff-utils';

function statusClass(status: CardGitFileStatus): string {
  if (status === 'A') return 'is-added';
  if (status === 'D') return 'is-deleted';
  if (status === 'R') return 'is-renamed';
  if (status === '?') return 'is-untracked';
  return 'is-modified';
}

function FileStat({ file }: { file: CardGitFile }) {
  const { t } = useI18n();
  if (file.binary) return <span className="git-stat is-muted">BIN</span>;
  if (file.status === '?') return <span className="git-stat is-muted">{t('card.git.untrackedShort')}</span>;
  return (
    <span className="git-stat">
      {file.additions !== null && file.additions > 0 && <span className="is-add">+{file.additions}</span>}
      {file.deletions !== null && file.deletions > 0 && <span className="is-del">-{file.deletions}</span>}
    </span>
  );
}

interface GitDiffModalProps {
  cardId: string;
  summary: CardGitSummary;
  onQuoteFile: (snippet: string) => void;
  onClose: () => void;
}

export function GitDiffModal({ cardId, summary, onQuoteFile, onClose }: GitDiffModalProps) {
  const { t } = useI18n();
  const [selectedPath, setSelectedPath] = useState<string | null>(summary.files[0]?.path ?? null);
  const [diffCache, setDiffCache] = useState<Record<string, CardGitFileDiff>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const cacheRef = useRef(diffCache);
  cacheRef.current = diffCache;

  const selectedFile = useMemo(
    () => (selectedPath ? summary.files.find(f => f.path === selectedPath) : undefined) ?? summary.files[0] ?? null,
    [summary.files, selectedPath],
  );
  const activeDiff = selectedFile ? (diffCache[selectedFile.path] ?? null) : null;

  useEffect(() => {
    if (!selectedFile) return;
    if (cacheRef.current[selectedFile.path]) {
      setLoading(false);
      setError('');
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void getCardGitFileDiff(cardId, selectedFile.path, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setDiffCache(prev => ({ ...prev, [selectedFile.path]: data }));
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('card.git.loadDiffFailed'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [cardId, selectedFile, t]);

  const parsedLines = useMemo(() => (activeDiff ? parseUnifiedDiff(activeDiff.diff) : []), [activeDiff]);
  const untrackedShown = summary.files.filter(f => f.status === '?').length;

  return createPortal(
    <div className="output-preview-overlay" onClick={onClose}>
      <div
        className="output-preview-modal git-diff-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('card.git.modalAria')}
        onClick={e => e.stopPropagation()}
      >
        <header className="output-preview-head">
          <div className="output-preview-title">
            <span className="output-preview-icon" aria-hidden="true">
              <GitBranch size={16} />
            </span>
            <div className="git-inline-row">
              <h3>{summary.branch ?? t('card.git.title')}</h3>
              {summary.baseBranch && <span className="git-mono-muted">→ {summary.baseBranch}</span>}
              {(summary.commitsAhead > 0 || summary.commitsBehind > 0) && (
                <span className="git-stat">
                  {summary.commitsAhead > 0 && <span className="is-add">+{summary.commitsAhead}</span>}
                  {summary.commitsBehind > 0 && <span className="is-warn">-{summary.commitsBehind}</span>}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn has-tooltip tooltip-right"
            data-tooltip={t('preview.closeTooltip')}
            aria-label={t('preview.closeAria')}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <div className="git-diff-workspace">
          <aside className="git-diff-sidebar" aria-label={t('card.git.fileListAria')}>
            {summary.untrackedTruncated && (
              <div className="git-notice-bar">
                {t('card.git.untrackedTruncated', { shown: untrackedShown, total: summary.untrackedTotal })}
              </div>
            )}
            {summary.files.map(file => {
              const { dir, name } = splitGitFilePath(file.path);
              return (
                <button
                  key={file.path}
                  type="button"
                  className={`git-diff-file-btn${selectedFile?.path === file.path ? ' active' : ''}`}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  onClick={() => setSelectedPath(file.path)}
                >
                  <span className={`git-status-badge ${statusClass(file.status)}`}>{file.status}</span>
                  <span className="git-file-name-wrap">
                    <span className="git-file-basename">{name}</span>
                    {dir && <span className="git-file-dir">{dir}</span>}
                  </span>
                  <FileStat file={file} />
                </button>
              );
            })}
          </aside>

          <div className="git-diff-viewer">
            {selectedFile && (
              <>
                <div className="git-diff-viewer-bar">
                  <div className="git-diff-viewer-path">
                    <FileCode2 size={14} aria-hidden="true" />
                    <span className="git-path-text" title={selectedFile.path}>
                      {selectedFile.oldPath ? `${selectedFile.oldPath} → ${selectedFile.path}` : selectedFile.path}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn xs git-quote-btn"
                    onClick={() => {
                      const snippet = formatGitFileMentionSnippet(selectedFile.path);
                      if (!snippet) return;
                      onClose();
                      onQuoteFile(snippet);
                    }}
                  >
                    <MessageSquareQuote size={12} aria-hidden="true" />
                    {t('card.git.quoteInComment')}
                  </button>
                </div>

                {activeDiff?.truncated && <div className="git-notice-bar">{t('card.git.diffTruncated')}</div>}

                <div className="git-diff-code-scroll">
                  {loading ? (
                    <div className="git-diff-empty">{t('common.loading')}</div>
                  ) : error ? (
                    <div className="git-diff-empty is-error">{error}</div>
                  ) : activeDiff?.binary ? (
                    <div className="git-diff-empty">{t('card.git.binaryNotice')}</div>
                  ) : parsedLines.length === 0 ? (
                    <div className="git-diff-empty">{t('card.git.emptyDiff')}</div>
                  ) : (
                    <table className="git-diff-table">
                      <tbody>
                        {parsedLines.map(line => (
                          <tr key={line.key} className={`git-diff-row kind-${line.kind}`}>
                            {line.kind === 'hunk' || line.kind === 'meta' ? (
                              <td className="git-diff-hunk-cell" colSpan={3}>
                                {line.text}
                              </td>
                            ) : (
                              <>
                                <td className="git-diff-lineno">{line.oldLine ?? ''}</td>
                                <td className="git-diff-lineno">{line.newLine ?? ''}</td>
                                <td className="git-diff-code">
                                  <span className="git-diff-sign" aria-hidden="true">
                                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                                  </span>
                                  <span>{line.text}</span>
                                </td>
                              </>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
