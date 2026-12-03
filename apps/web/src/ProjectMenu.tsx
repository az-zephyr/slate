import type { Project } from '@slate/contracts';
import { Check, ChevronDown, Folder, Plus, Settings } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface ProjectMenuProps {
  projects: Project[];
  currentProject: Project | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onEditProject: () => void;
}

/** Topbar project switcher dropdown containing project list, create project, and project settings. */
export function ProjectMenu({
  projects,
  currentProject,
  onSelectProject,
  onCreateProject,
  onEditProject,
}: ProjectMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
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
    <div className="project-menu-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`project-trigger ${open ? 'open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="切换或管理工作空间"
        onClick={() => setOpen(v => !v)}
      >
        <span className="project-trigger-name">{currentProject?.name ?? '看板'}</span>
        <ChevronDown size={14} className="ui-select-chevron" />
      </button>

      {open && (
        <div ref={menuRef} role="menu" aria-label="工作空间菜单" className="dropdown-panel project-menu-panel">
          <div className="dropdown-section-label">切换工作空间</div>
          <div className="dropdown-list">
            {projects.map(p => {
              const isSelected = currentProject?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  className={`dropdown-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    onSelectProject(p.id);
                    setOpen(false);
                  }}
                >
                  <span className="dropdown-item-left">
                    <Folder size={14} className="dropdown-item-icon" />
                    <span className="dropdown-item-text">{p.name}</span>
                  </span>
                  {isSelected && <Check size={14} className="ui-select-check" />}
                </button>
              );
            })}
          </div>

          <div className="dropdown-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="dropdown-item action"
            onClick={() => {
              setOpen(false);
              onCreateProject();
            }}
          >
            <span className="dropdown-item-left">
              <Plus size={14} className="dropdown-item-icon" />
              <span>新建工作空间</span>
            </span>
          </button>

          {currentProject && (
            <button
              type="button"
              role="menuitem"
              className="dropdown-item action"
              onClick={() => {
                setOpen(false);
                onEditProject();
              }}
            >
              <span className="dropdown-item-left">
                <Settings size={14} className="dropdown-item-icon" />
                <span>工作空间设置</span>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
