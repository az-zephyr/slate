import type { AgentInfo, Project } from '@slate/contracts';
import { Plus, Search, SquareTerminal, X } from 'lucide-react';
import { FilterPopover } from './FilterPopover';
import { useI18n } from './i18n';
import { ProjectMenu } from './ProjectMenu';

export interface BoardTopbarProps {
  projects: Project[];
  currentProject: Project | null;
  agents: AgentInfo[];
  search: string;
  debouncedSearch: string;
  filterAgentId: string;
  includeArchived: boolean;
  assistantOpen: boolean;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onEditProject: () => void;
  onSearchChange: (value: string) => void;
  onClearSearch: () => void;
  onChangeFilterAgentId: (agentId: string) => void;
  onToggleArchived: () => void;
  onResetFilters: () => void;
  onOpenAgents: () => void;
  onToggleAssistant: () => void;
  onCreateCard: () => void;
}

export function BoardTopbar({
  projects,
  currentProject,
  agents,
  search,
  debouncedSearch,
  filterAgentId,
  includeArchived,
  assistantOpen,
  onSelectProject,
  onCreateProject,
  onEditProject,
  onSearchChange,
  onClearSearch,
  onChangeFilterAgentId,
  onToggleArchived,
  onResetFilters,
  onOpenAgents,
  onToggleAssistant,
  onCreateCard,
}: BoardTopbarProps) {
  const { t } = useI18n();
  const onlineAgents = agents.filter(a => a.online);
  const authIssueAgents = agents.filter(a => a.online && ['expired', 'logged_out', 'error'].includes(a.loginState));
  const runningAgents = agents.filter(a => a.activeCards.length > 0);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand-mark">
          <svg className="brand-slabs" width="16" height="18" viewBox="0 0 16 18" aria-hidden="true">
            <path
              d="M3.25 2.5L6.3 2C7.55 1.8 8.5 2.35 8.2 3.8L5.85 14C5.55 15.4 5 15.95 4.05 15.95Q2.7 15.95 2.55 14.25L1.4 4.85Q1.15 2.85 3.25 2.5Z"
              fill="var(--brand-orange)"
            />
            <path
              d="M11.25 5L12.75 5.2Q14.6 5.45 14.05 7.25L11.85 14.5Q11.35 16 9.8 16H8.5Q6.8 16 7.2 14.25L9.1 6.55Q9.5 4.75 11.25 5Z"
              fill="var(--brand-blue)"
            />
          </svg>
          <span className="brand-word">slate</span>
        </span>
        <span className="topbar-slash" aria-hidden="true">
          /
        </span>
        <ProjectMenu
          projects={projects}
          currentProject={currentProject}
          onSelectProject={onSelectProject}
          onCreateProject={onCreateProject}
          onEditProject={onEditProject}
        />
      </div>

      <div className="topbar-right">
        <div className="topbar-filters">
          <div className="search-box compact">
            <Search size={13} />
            <input
              value={search}
              onChange={e => onSearchChange(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                if (search || debouncedSearch) {
                  e.preventDefault();
                  e.stopPropagation();
                  onClearSearch();
                } else {
                  e.currentTarget.blur();
                }
              }}
              placeholder={t('topbar.searchPlaceholder')}
              aria-label={t('topbar.searchAriaLabel')}
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                aria-label={t('topbar.clearSearch')}
                onClick={onClearSearch}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <FilterPopover
            agents={agents}
            filterAgentId={filterAgentId}
            includeArchived={includeArchived}
            onChangeAgentId={onChangeFilterAgentId}
            onToggleArchived={onToggleArchived}
            onReset={onResetFilters}
          />
        </div>

        <span className="topbar-divider" aria-hidden="true" />

        <div className="topbar-actions">
          <button
            type="button"
            className={`agent-pill has-tooltip ${authIssueAgents.length ? 'danger' : runningAgents.length ? 'accent' : onlineAgents.length ? 'success' : 'neutral'}`}
            data-tooltip={t('topbar.manageAgentsTooltip')}
            onClick={onOpenAgents}
          >
            {authIssueAgents.length === 0 && runningAgents.length > 0 && (
              <span className="running-orbit-ring is-pill" aria-hidden="true" />
            )}
            <span
              className={
                runningAgents.length
                  ? 'pulse-dot'
                  : `dot tiny ${authIssueAgents.length ? 'danger' : onlineAgents.length ? 'success' : 'warning'}`
              }
            />
            {authIssueAgents.length > 0
              ? t('topbar.agentsAuthIssue', { count: authIssueAgents.length })
              : runningAgents.length > 0
                ? t('topbar.agentsRunning', { count: runningAgents.length })
                : t('topbar.agentsOnline', { count: onlineAgents.length })}
          </button>
          <button
            type="button"
            className={`assistant-trigger has-tooltip ${assistantOpen ? 'active' : ''}`}
            data-tooltip={t('topbar.assistantTooltip')}
            aria-label={t('topbar.assistantLabel')}
            aria-pressed={assistantOpen}
            onClick={onToggleAssistant}
          >
            <SquareTerminal size={14} />
            <span className="assistant-trigger-label">{t('topbar.assistantLabel')}</span>
          </button>
          <button type="button" className="btn primary small" onClick={onCreateCard}>
            <Plus size={15} /> {t('topbar.newCard')}
          </button>
        </div>
      </div>
    </header>
  );
}
