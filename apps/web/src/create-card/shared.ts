import {
  type AgentInfo,
  type AssistantCardDraft,
  type CardAttachment,
  type CardStatus,
  driverLabels,
  type Priority,
} from '@slate/contracts';
import { uploadAttachment } from '../api';

export const COLUMNS: { id: CardStatus; label: string; dotColor: string }[] = [
  { id: 'todo', label: '待办', dotColor: '#2563eb' },
  { id: 'doing', label: '进行中', dotColor: '#ff6b35' },
  { id: 'review', label: '待验收', dotColor: '#eab308' },
  { id: 'done', label: '已完成', dotColor: '#06d6a0' },
];

export const PRIORITY_OPTIONS: { value: Priority; label: string; dotColor: string }[] = [
  { value: 'high', label: '高优先', dotColor: '#ff5a1f' },
  { value: 'medium', label: '中优先', dotColor: '#2563eb' },
  { value: 'low', label: '低优先', dotColor: '#06d6a0' },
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

export function toEditableDraft(draft: AssistantCardDraft, fallbackAgentId: string | null): EditableDraft {
  const defaultAgentId = draft.suggestedAgentIds[0] ?? fallbackAgentId;
  return {
    id: createDraftClientId('draft'),
    checked: true,
    title: draft.title,
    body: draft.body,
    status: 'todo',
    priority: draft.priority,
    tagsText: draft.tags.join(' '),
    checklist: draft.checklist.map(text => ({ id: createDraftClientId('check'), text })),
    defaultAgentId,
    parentId: draft.parentId ?? null,
    duplicateOfCardId: draft.duplicateOfCardId ?? null,
    duplicateReason: draft.duplicateReason,
  };
}

export async function cloneAttachmentsForProject(projectId: string, source: CardAttachment[]): Promise<string[]> {
  const clonedIds: string[] = [];
  for (const att of source) {
    const res = await fetch(att.url);
    if (!res.ok) continue;
    const blob = await res.blob();
    const file = new File([blob], att.filename, { type: att.mimeType || blob.type || 'application/octet-stream' });
    const uploaded = await uploadAttachment({ projectId, file, filename: att.filename });
    clonedIds.push(uploaded.id);
  }
  return clonedIds;
}
