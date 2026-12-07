import type { AgentInfo, Project } from '@slate/contracts';
import { Plus, Search, SquareTerminal, X } from 'lucide-react';
import { FilterPopover } from './FilterPopover';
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
  const onlineAgents = agents.filter(a => a.online);
  const authIssueAgents = agents.filter(a => a.online && ['expired', 'logged_out', 'error'].includes(a.loginState));
  const runningAgents = agents.filter(a => a.activeCards.length > 0);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand-mark">
          <svg className="brand-slabs" width="11" height="22" viewBox="0 0 11 22" fill="none" aria-hidden="true">
            <rect x="0" y="4" width="6.5" height="14" rx="2" transform="skewX(-14)" fill="var(--citrus-cta)" />
            <rect x="7.5" y="7" width="4" height="11" rx="1.5" transform="skewX(-14)" fill="var(--accent)" />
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
              placeholder="搜索任务…"
              aria-label="搜索标题、正文或标签"
            />
            {search && (
              <button type="button" className="search-clear" aria-label="清空搜索" onClick={onClearSearch}>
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
            data-tooltip="管理本机 Agent"
            onClick={onOpenAgents}
          >
            <span
              className={
                runningAgents.length
                  ? 'pulse-dot'
                  : `dot tiny ${authIssueAgents.length ? 'danger' : onlineAgents.length ? 'success' : 'warning'}`
              }
            />
            {authIssueAgents.length > 0
              ? `${authIssueAgents.length} 个 Agent 登录失效`
              : runningAgents.length > 0
                ? `${runningAgents.length} 个 Agent 执行中`
                : `${onlineAgents.length} 个 Agent 在线`}
          </button>
          <button
            type="button"
            className={`assistant-trigger has-tooltip ${assistantOpen ? 'active' : ''}`}
            data-tooltip="空间助手 (⌘K)"
            aria-pressed={assistantOpen}
            onClick={onToggleAssistant}
          >
            <SquareTerminal size={14} />
            <span className="assistant-trigger-label">助手</span>
          </button>
          <button type="button" className="btn primary small" onClick={onCreateCard}>
            <Plus size={15} /> 新建任务
          </button>
        </div>
      </div>
    </header>
  );
}
