import { CARD_COLORS, type CardColor } from '@slate/contracts';
import { Check, Palette } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getCardColorLabel, useI18n } from './i18n';

export const CARD_COLOR_SWATCHES: Record<CardColor, string> = {
  red: '#e11d48',
  orange: '#ff6b35',
  yellow: '#eab308',
  green: '#10b981',
  blue: '#2563eb',
  purple: '#8b5cf6',
  gray: '#64748b',
};

interface CardColorPickerProps {
  value: CardColor | null;
  onChange: (color: CardColor | null) => void;
  disabled?: boolean;
  compact?: boolean;
  'aria-label'?: string;
}

export function CardColorPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
  'aria-label': ariaLabel,
}: CardColorPickerProps) {
  const { t } = useI18n();
  const iconSize = compact ? 11 : 13;

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel ?? t('colorPicker.ariaLabel')}
      className={`card-color-picker ${compact ? 'compact' : ''}`.trim()}
    >
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        aria-label={t('color.none')}
        title={t('color.none')}
        disabled={disabled}
        className={`color-swatch none ${value === null ? 'selected' : ''}`}
        onClick={() => onChange(null)}
      >
        <span className="color-swatch-slash" aria-hidden="true" />
      </button>

      {CARD_COLORS.map(color => {
        const active = value === color;
        const label = getCardColorLabel(t, color);
        return (
          <button
            key={color}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            disabled={disabled}
            className={`color-swatch color-${color} ${active ? 'selected' : ''}`}
            style={{ backgroundColor: CARD_COLOR_SWATCHES[color] }}
            onClick={() => onChange(color)}
          >
            {active && <Check size={iconSize} strokeWidth={2.75} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

interface CardColorPopoverProps {
  value: CardColor | null;
  onChange: (color: CardColor | null) => void;
  disabled?: boolean;
  className?: string;
  variant?: 'icon' | 'strip';
}

export function CardColorPopover({
  value,
  onChange,
  disabled = false,
  className = '',
  variant = 'icon',
}: CardColorPopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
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

  const tooltip = value
    ? t('colorPicker.tooltipSelected', { color: getCardColorLabel(t, value) })
    : t('colorPicker.tooltipEmpty');

  const isStrip = variant === 'strip';

  return (
    <div
      className={`color-popover-wrap ${isStrip ? 'is-strip' : ''} ${open ? 'color-popover-open' : ''} ${className}`.trim()}
      onClick={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={
          isStrip
            ? `card-color-strip-trigger ${open ? 'active' : ''}`
            : `icon-btn color-popover-trigger ${open ? 'active' : 'has-tooltip'}`
        }
        title={isStrip ? tooltip : undefined}
        data-tooltip={!isStrip && !open ? tooltip : undefined}
        aria-label={tooltip}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        {!isStrip &&
          (value ? (
            <span className="color-trigger-dot" style={{ backgroundColor: CARD_COLOR_SWATCHES[value] }} />
          ) : (
            <Palette size={14} />
          ))}
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t('colorPicker.dialogAria')}
          className={`color-popover-panel ${isStrip ? 'is-strip-panel' : ''}`.trim()}
        >
          <CardColorPicker
            value={value}
            disabled={disabled}
            onChange={next => {
              setOpen(false);
              if (next !== value) onChange(next);
            }}
          />
        </div>
      )}
    </div>
  );
}
