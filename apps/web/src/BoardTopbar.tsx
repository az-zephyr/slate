import type { AgentInfo, Project } from '@slate/contracts';
import { Globe, Plus, Search, SquareTerminal, X } from 'lucide-react';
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
  const { locale, toggleLocale, t } = useI18n();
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
            className="assistant-trigger has-tooltip"
            data-tooltip={locale === 'zh-CN' ? t('locale.switchToEn') : t('locale.switchToZh')}
            aria-label={locale === 'zh-CN' ? t('locale.switchToEn') : t('locale.switchToZh')}
            onClick={toggleLocale}
          >
            <Globe size={13} />
            <span className="assistant-trigger-label">{t('locale.buttonLabel')}</span>
          </button>
          <button
            type="button"
            className={`agent-pill has-tooltip ${authIssueAgents.length ? 'danger' : runningAgents.length ? 'accent' : onlineAgents.length ? 'success' : 'neutral'}`}
            data-tooltip={t('topbar.manageAgentsTooltip')}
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
              ? t('topbar.agentsAuthIssue', { count: authIssueAgents.length })
              : runningAgents.length > 0
                ? t('topbar.agentsRunning', { count: runningAgents.length })
                : t('topbar.agentsOnline', { count: onlineAgents.length })}
          </button>
          <button
            type="button"
            className={`assistant-trigger has-tooltip ${assistantOpen ? 'active' : ''}`}
            data-tooltip={t('topbar.assistantTooltip')}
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
