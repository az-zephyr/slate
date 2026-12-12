import type { AgentInfo, CardStatus, CardSummary, Project, ProjectAssistantRun } from '@slate/contracts';
import { useMemo } from 'react';
import { getCardStatusLabel, useI18n } from './i18n';
import { BOARD_COLUMNS } from './KanbanBoard';
import { PreferencesPopover } from './PreferencesPopover';
import { StatusBarProjectControls } from './StatusBarProjectControls';

export interface BoardStatusBarProps {
  currentProject: Project | null;
  agents: AgentInfo[];
  defaultAgent: AgentInfo | null;
  cards: CardSummary[];
  cardsByColumn: Record<CardStatus, CardSummary[]>;
  hasActiveFilter: boolean;
  includeArchived: boolean;
  createCardOpen: boolean;
  draftRun: ProjectAssistantRun | null;
  onUpdateRootPath: (rootPath: string) => Promise<void>;
  onUpdateDefaultAgent: (agentId: string) => Promise<void>;
  onOpenAgents: () => void;
  onOpenCard: (cardId: string) => void;
  onOpenCreateCard: () => void;
}

export function BoardStatusBar({
  currentProject,
  agents,
  defaultAgent,
  cards,
  cardsByColumn,
  hasActiveFilter,
  includeArchived,
  createCardOpen,
  draftRun,
  onUpdateRootPath,
  onUpdateDefaultAgent,
  onOpenAgents,
  onOpenCard,
  onOpenCreateCard,
}: BoardStatusBarProps) {
  const { t } = useI18n();
  const pendingDecisionCards = useMemo(() => cards.filter(c => c.pendingDecisionCount > 0), [cards]);
  const totalPendingDecisions = useMemo(
    () => pendingDecisionCards.reduce((sum, c) => sum + c.pendingDecisionCount, 0),
    [pendingDecisionCards],
  );

  const showDraftPill =
    !createCardOpen &&
    Boolean(draftRun) &&
    (draftRun!.status === 'queued' || draftRun!.status === 'running' || draftRun!.status === 'succeeded');

  return (
    <footer className="status-bar" role="contentinfo" aria-label={t('statusBar.ariaLabel')}>
      <div className="status-bar-left">
        <PreferencesPopover />
        {currentProject && <span className="status-bar-sep" aria-hidden="true" />}
        {currentProject && (
          <StatusBarProjectControls
            key={currentProject.id}
            project={currentProject}
            agents={agents}
            defaultAgent={defaultAgent}
            onUpdateRootPath={onUpdateRootPath}
            onUpdateDefaultAgent={onUpdateDefaultAgent}
            onOpenAgents={onOpenAgents}
          />
        )}
      </div>

      {(showDraftPill || pendingDecisionCards.length > 0) && (
        <div className="status-bar-center">
          {pendingDecisionCards.length > 0 && (
            <button
              type="button"
              className="status-decision-pill"
              onClick={() => onOpenCard(pendingDecisionCards[0]!.id)}
            >
              <span className="dot tiny warning" />
              <span>{t('statusBar.pendingDecisions', { count: totalPendingDecisions })}</span>
            </button>
          )}
          {showDraftPill && draftRun && (
            <button type="button" className="status-ai-pill" onClick={onOpenCreateCard}>
              <span className={draftRun.status === 'succeeded' ? 'dot tiny accent' : 'pulse-dot'} />
              <span>
                {draftRun.status === 'succeeded'
                  ? t('statusBar.draftReady', { count: draftRun.result?.drafts.length ?? 1 })
                  : t('statusBar.draftGenerating', { agentName: draftRun.agentName })}
              </span>
            </button>
          )}
        </div>
      )}

      <div className="status-bar-right">
        <div className="status-counts">
          {BOARD_COLUMNS.map(col => (
            <span key={col.id} className="status-stat-item">
              <span className={`status-dot tiny ${col.id}`} />
              <span>
                {getCardStatusLabel(t, col.id)} {cardsByColumn[col.id].length}
              </span>
            </span>
          ))}
        </div>
        <span className="status-bar-sep" aria-hidden="true" />
        <span className="status-stat-total">
          {hasActiveFilter
            ? t('statusBar.filteredTotal', { count: cards.length })
            : includeArchived
              ? t('statusBar.archivedTotal', { count: cards.length })
              : t('statusBar.total', { count: cards.length })}
        </span>
      </div>
    </footer>
  );
}
