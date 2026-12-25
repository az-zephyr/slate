import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from './i18n';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  dotColor?: string;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  placeholder?: string;
  formatSelectedLabel?: (label: string) => string;
  disabled?: boolean;
  'aria-label'?: string;
}

export function Select<T extends string = string>({
  value,
  options,
  onChange,
  className = '',
  placeholder,
  formatSelectedLabel,
  disabled = false,
  'aria-label': ariaLabel,
}: SelectProps<T>) {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t('select.placeholder');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number; placeAbove: boolean } | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find(o => o.value === value) ?? null;
  const hasDescriptions = options.some(o => Boolean(o.description));

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const rowHeight = hasDescriptions ? 60 : 36;
      const estimatedHeight = Math.min(options.length * rowHeight + 12, hasDescriptions ? 320 : 260);
      const menuWidth = hasDescriptions ? Math.max(rect.width, 290) : Math.max(rect.width, 136);
      const spaceBelow = window.innerHeight - rect.bottom - 10;
      const placeAbove = spaceBelow < estimatedHeight && rect.top > estimatedHeight + 10;
      setMenuPos({
        top: placeAbove ? rect.top - 6 : rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(menuWidth, 160) - 8)),
        width: menuWidth,
        placeAbove,
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, options.length, hasDescriptions]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex(i => (i + 1) % Math.max(options.length, 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex(i => (i - 1 + Math.max(options.length, 1)) % Math.max(options.length, 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const opt = options[activeIndex];
        if (opt) {
          onChange(opt.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, options, activeIndex, onChange]);

  function toggle() {
    if (disabled) return;
    if (!open) {
      const idx = Math.max(
        0,
        options.findIndex(o => o.value === value),
      );
      setActiveIndex(idx);
      setOpen(true);
    } else {
      setOpen(false);
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        className={`ui-select-trigger ${open ? 'open' : ''} ${className}`.trim()}
        onClick={toggle}
        onKeyDown={e => {
          if (!open && !e.nativeEvent.isComposing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <span className="ui-select-value">
          {selected?.dotColor && <span className="ui-select-dot" style={{ backgroundColor: selected.dotColor }} />}
          <span className="ui-select-text">
            {selected ? (formatSelectedLabel?.(selected.label) ?? selected.label) : resolvedPlaceholder}
          </span>
        </span>
        <ChevronDown size={14} className="ui-select-chevron" />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            className={`ui-select-menu ${menuPos.placeAbove ? 'above' : 'below'} ${hasDescriptions ? 'rich' : ''}`.trim()}
            style={{
              top: menuPos.top,
              left: menuPos.left,
              minWidth: menuPos.width,
              maxWidth: hasDescriptions ? Math.min(340, window.innerWidth - 16) : undefined,
              transform: menuPos.placeAbove ? 'translateY(-100%)' : undefined,
            }}
            onMouseDown={e => e.stopPropagation()}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIndex;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`ui-select-option ${isSelected ? 'selected' : ''} ${isActive ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                >
                  <span className="ui-select-option-left">
                    {opt.dotColor && <span className="ui-select-dot" style={{ backgroundColor: opt.dotColor }} />}
                    <span className="ui-select-option-copy">
                      <span className="ui-select-option-label">{opt.label}</span>
                      {opt.description && <span className="ui-select-option-desc">{opt.description}</span>}
                    </span>
                  </span>
                  {isSelected && <Check size={14} className="ui-select-check" />}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
