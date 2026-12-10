import { type AgentInfo, driverLabels } from '@slate/contracts';
import { Archive, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from './i18n';
import { Select } from './Select';

interface FilterPopoverProps {
  agents: AgentInfo[];
  filterAgentId: string;
  includeArchived: boolean;
  onChangeAgentId: (agentId: string) => void;
  onToggleArchived: () => void;
  onReset: () => void;
}

/** Collapsible topbar filter popover for collaborator and archive visibility filters. */
export function FilterPopover({
  agents,
  filterAgentId,
  includeArchived,
  onChangeAgentId,
  onToggleArchived,
  onReset,
}: FilterPopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const selectedAgent = useMemo(
    () => (filterAgentId ? (agents.find(a => a.id === filterAgentId) ?? null) : null),
    [agents, filterAgentId],
  );

  const activeCount = (filterAgentId ? 1 : 0) + (includeArchived ? 1 : 0);

  const activeSummary = useMemo(() => {
    const parts: string[] = [];
    if (filterAgentId) parts.push(`@${selectedAgent?.name ?? t('app.collaborator')}`);
    if (includeArchived) parts.push(t('filter.includeArchivedShort'));
    return parts.join(' · ');
  }, [filterAgentId, selectedAgent, includeArchived, t]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        panelRef.current?.contains(target) ||
        (target instanceof Element && target.closest('.ui-select-menu'))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('.ui-select-menu, [aria-modal="true"]')) return;
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="filter-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`filter-trigger ${open ? 'open' : ''} ${activeCount > 0 ? 'has-active has-tooltip' : ''}`}
        data-tooltip={activeCount > 0 ? t('filter.activeTooltip', { summary: activeSummary }) : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          activeCount > 0 ? t('filter.activeAria', { count: activeCount, summary: activeSummary }) : t('filter.label')
        }
        onClick={() => setOpen(v => !v)}
      >
        <SlidersHorizontal size={13} />
        <span>{t('filter.label')}</span>
        {activeCount > 0 && (
          <>
            <span className="filter-active-summary">{activeSummary}</span>
            <span className="filter-active-count">{activeCount}</span>
          </>
        )}
      </button>

      {open && (
        <div ref={panelRef} role="dialog" aria-label={t('filter.dialogAria')} className="filter-popover-panel">
          <div className="filter-popover-head">
            <span>{t('filter.dialogAria')}</span>
            {activeCount > 0 && (
              <button type="button" className="text-link xs" onClick={onReset}>
                {t('filter.reset')}
              </button>
            )}
          </div>

          <div className="field">
            <span>{t('filter.collaborator')}</span>
            <Select
              aria-label={t('filter.byCollaboratorAria')}
              value={filterAgentId}
              onChange={onChangeAgentId}
              options={[
                { value: '', label: t('filter.allCollaborators') },
                ...agents.map(a => ({ value: a.id, label: `${a.name} (${driverLabels[a.driver]})` })),
              ]}
            />
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={includeArchived}
            className={`filter-switch-row ${includeArchived ? 'checked' : ''}`}
            onClick={onToggleArchived}
          >
            <span className="filter-switch-label">
              <Archive size={14} />
              <span>{t('filter.showArchived')}</span>
            </span>
            <span className="ui-switch" aria-hidden="true">
              <span className="ui-switch-thumb" />
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
