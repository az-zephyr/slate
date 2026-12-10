import {
  type AgentInfo,
  type AssistantCardDraft,
  type CardAttachment,
  type CardColor,
  type CardStatus,
  driverLabels,
  type Priority,
} from '@slate/contracts';
import { cloneAttachments } from '../api';

export const COLUMNS: { id: CardStatus; dotColor: string }[] = [
  { id: 'todo', dotColor: '#2563eb' },
  { id: 'doing', dotColor: '#ff6b35' },
  { id: 'review', dotColor: '#eab308' },
  { id: 'done', dotColor: '#06d6a0' },
];

export const PRIORITY_OPTIONS: { value: Priority; dotColor: string }[] = [
  { value: 'high', dotColor: '#ff5a1f' },
  { value: 'medium', dotColor: '#2563eb' },
  { value: 'low', dotColor: '#06d6a0' },
];

export interface EditableChecklistItem {
  id: string;
  text: string;
}

export interface EditableDraft {
  id: string;
  checked: boolean;
  title: string;
  body: string;
  status: CardStatus;
  priority: Priority;
  color: CardColor | null;
  tagsText: string;
  checklist: EditableChecklistItem[];
  defaultAgentId: string | null;
  parentId: string | null;
  duplicateOfCardId: string | null;
  duplicateReason?: string;
}

let nextDraftClientId = 0;

export function createDraftClientId(prefix: string): string {
  nextDraftClientId += 1;
  return `${prefix}-${nextDraftClientId}`;
}

export function formatAgentChipLabel(agent: AgentInfo): string {
  const driverLabel = driverLabels[agent.driver];
  return driverLabel.toLowerCase() === agent.name.trim().toLowerCase() ? agent.name : `${agent.name} (${driverLabel})`;
}

export function parseTagsText(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map(s => s.trim())
        .filter(Boolean),
    ),
  );
}

export function toEditableDraft(
  draft: AssistantCardDraft,
  fallbackAgentId: string | null,
  eligibleAgentIds: ReadonlySet<string>,
): EditableDraft {
  const suggested = draft.suggestedAgentIds.find(id => eligibleAgentIds.has(id)) ?? null;
  const defaultAgentId = suggested ?? fallbackAgentId;
  return {
    id: createDraftClientId('draft'),
    checked: true,
    title: draft.title,
    body: draft.body,
    status: 'todo',
    priority: draft.priority,
    color: null,
    tagsText: draft.tags.join(' '),
    checklist: draft.checklist.map(text => ({ id: createDraftClientId('check'), text })),
    defaultAgentId,
    parentId: draft.parentId ?? null,
    duplicateOfCardId: draft.duplicateOfCardId ?? null,
    duplicateReason: draft.duplicateReason,
  };
}

export async function cloneAttachmentsForProject(projectId: string, source: CardAttachment[]): Promise<string[]> {
  const cloned = await cloneAttachments(
    projectId,
    source.map(att => att.id),
  );
  return cloned.map(att => att.id);
}
