import { type DriverType, driverLabels } from '@slate/contracts';

export type MarkVariant = DriverType | 'human' | 'agents';

interface DriverGlyphProps {
  variant: MarkVariant;
  size?: number;
}

export function DriverGlyph({ variant, size = 14 }: DriverGlyphProps) {
  if (variant === 'antigravity') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 2.2L13.4 11.8H10.2L8 7.6L5.8 11.8H2.6L8 2.2Z" fill="var(--accent)" />
        <path d="M5.4 13.4L8 10.6L10.6 13.4H5.4Z" fill="var(--mint)" />
      </svg>
    );
  }

  if (variant === 'claude-code') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <g transform="translate(2.5 0) skewX(-10)">
          <rect x="1.5" y="2.5" width="4.2" height="11" rx="1.4" fill="var(--citrus-cta)" />
          <rect x="7" y="2.5" width="4.2" height="5" rx="1.4" fill="var(--ink)" />
          <rect x="7" y="8.8" width="4.2" height="4.7" rx="1.4" fill="var(--lemon-bright)" />
        </g>
      </svg>
    );
  }

  if (variant === 'codex') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M6.4 3.4L2.6 8L6.4 12.6"
          stroke="var(--ink)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M9.6 3.4L13.4 8L9.6 12.6"
          stroke="var(--accent)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (variant === 'agents') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <g transform="translate(2.4 0) skewX(-12)">
          <rect x="1" y="2.5" width="3.6" height="11" rx="1.2" fill="var(--citrus-cta)" />
          <rect x="6" y="4.5" width="3.6" height="9" rx="1.2" fill="var(--accent)" />
          <rect x="11" y="6.5" width="3.2" height="7" rx="1.1" fill="var(--mint)" />
        </g>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="5" r="2.7" fill="var(--ink)" />
      <path
        d="M3 13.4C3 10.6 5.2 9 8 9C10.8 9 13 10.6 13 13.4C13 13.73 12.73 14 12.4 14H3.6C3.27 14 3 13.73 3 13.4Z"
        fill="var(--citrus-cta)"
      />
    </svg>
  );
}

interface ActorMarkProps {
  variant: MarkVariant;
  size?: 'sm' | 'md';
}

export function ActorMark({ variant, size = 'md' }: ActorMarkProps) {
  const glyphSize = size === 'sm' ? 12 : 14;
  return (
    <span className={`mark-tile ${size}`} aria-hidden="true">
      <DriverGlyph variant={variant} size={glyphSize} />
    </span>
  );
}

/**
 * Only show a secondary driver tag when the agent's custom display name differs
 * from its underlying driver label (e.g. "前端助手" + "Codex"), avoiding noisy
 * "Antigravity [Antigravity]" duplication.
 */
export function shouldShowDriverBadge(actorName: string, driver: DriverType | undefined): driver is DriverType {
  if (!driver) return false;
  return actorName.trim().toLowerCase() !== driverLabels[driver].toLowerCase();
}
