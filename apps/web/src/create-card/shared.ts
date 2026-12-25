import { type AgentInfo, type CardStatus, driverLabels, type Priority } from '@slate/contracts';

export const COLUMNS: { id: CardStatus; dotColor: string }[] = [
  { id: 'open', dotColor: 'var(--accent)' },
  { id: 'done', dotColor: 'var(--mint)' },
];

export const PRIORITY_OPTIONS: { value: Priority; dotColor: string }[] = [
  { value: 'high', dotColor: 'var(--citrus-cta)' },
  { value: 'medium', dotColor: 'var(--accent)' },
  { value: 'low', dotColor: 'var(--mint)' },
];

export function formatAgentChipLabel(agent: AgentInfo): string {
  const driverLabel = driverLabels[agent.driver];
  return driverLabel.toLowerCase() === agent.name.trim().toLowerCase() ? agent.name : `${agent.name} (${driverLabel})`;
}

export function parseTagsText(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map(s => s.trim().replace(/^#+/, ''))
        .filter(Boolean),
    ),
  );
}

const DERIVED_TITLE_MAX_CHARS = 48;

export function deriveTitleFromBody(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map(line =>
      line
        .trim()
        .replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)+/, '')
        .trim(),
    )
    .find(Boolean);
  if (!firstLine) return '';
  if (firstLine.length <= DERIVED_TITLE_MAX_CHARS) return firstLine;
  return `${firstLine.slice(0, DERIVED_TITLE_MAX_CHARS - 1).trimEnd()}…`;
}
