import type { AgentInfo, CardStatus, CardSummary, Project, ProjectAssistantRun } from '@slate/contracts';
import { useMemo } from 'react';
import { BOARD_COLUMNS } from './KanbanBoard';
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
  onUpdateDefaultAgent: (agentId: string | null) => Promise<void>;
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
    <footer className="status-bar" role="contentinfo" aria-label="工作空间与看板状态栏">
      <div className="status-bar-left">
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
              <span>{totalPendingDecisions} 项待确认 · 点击处理</span>
            </button>
          )}
          {showDraftPill && draftRun && (
            <button type="button" className="status-ai-pill" onClick={onOpenCreateCard}>
              <span className={draftRun.status === 'succeeded' ? 'dot tiny accent' : 'pulse-dot'} />
              <span>
                {draftRun.status === 'succeeded'
                  ? `AI 建卡草稿已就绪（${draftRun.result?.drafts.length ?? 1} 张）· 点击核对`
                  : `${draftRun.agentName} 正在整理建卡草稿…`}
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
                {col.label} {cardsByColumn[col.id].length}
              </span>
            </span>
          ))}
        </div>
        <span className="status-bar-sep" aria-hidden="true" />
        <span className="status-stat-total">
          {hasActiveFilter
            ? `筛选 ${cards.length} 项`
            : includeArchived
              ? `共 ${cards.length} 项（含归档）`
              : `共 ${cards.length} 项任务`}
        </span>
      </div>
    </footer>
  );
}
