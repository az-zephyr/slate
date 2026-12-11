import { z } from 'zod';
import { CARD_MAX_ATTACHMENTS, type CardAttachment } from './attachments.ts';
import type { CardSummary } from './cards.ts';
import type { AgentInfo, Project } from './projects.ts';
import {
  agentAllowedStatusSchema,
  cardStatusSchema,
  type DriverType,
  longText,
  prioritySchema,
  shortText,
  tagSchema,
} from './shared.ts';

export const assistantRunKindSchema = z.enum(['card_draft', 'assistant_chat']);
export type AssistantRunKind = z.infer<typeof assistantRunKindSchema>;

export const assistantPresetSchema = z.enum(['focus', 'risk', 'cleanup', 'summary']);
export type AssistantPreset = z.infer<typeof assistantPresetSchema>;

export const assistantRunStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export type AssistantRunStatus = z.infer<typeof assistantRunStatusSchema>;

export const assistantRunOptionsSchema = z
  .object({
    includeExistingCards: z.boolean().default(true),
    readWorkspace: z.boolean().default(true),
    allowMultipleCards: z.boolean().default(false),
  })
  .strict();
export type AssistantRunOptions = z.infer<typeof assistantRunOptionsSchema>;

export const assistantCardDraftSchema = z
  .object({
    title: shortText,
    body: longText.default(''),
    status: agentAllowedStatusSchema.default('todo'),
    priority: prioritySchema.default('medium'),
    tags: z.array(tagSchema).max(20).default([]),
    checklist: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
    suggestedAgentIds: z.array(z.string().uuid()).max(10).default([]),
    parentId: z.string().uuid().nullable().optional(),
    duplicateOfCardId: z.string().uuid().nullable().optional(),
    duplicateReason: z.string().trim().max(500).optional(),
  })
  .strict();
export type AssistantCardDraft = z.infer<typeof assistantCardDraftSchema>;

export const assistantCardRefSchema = z
  .object({
    cardId: z.string().uuid(),
    title: shortText,
    status: cardStatusSchema,
    note: z.string().trim().max(200).optional(),
  })
  .strict();
export type AssistantCardRef = z.infer<typeof assistantCardRefSchema>;

export const assistantProposalActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      id: z.string().trim().min(1).max(64),
      type: z.literal('create_card'),
      summary: shortText,
      draft: assistantCardDraftSchema,
      mentions: z.array(z.string().uuid()).max(10).default([]),
      skipDefaultAgent: z.boolean().default(false),
    })
    .strict(),
  z
    .object({
      id: z.string().trim().min(1).max(64),
      type: z.literal('update_card'),
      cardId: z.string().uuid(),
      cardTitle: shortText,
      summary: shortText,
      patch: z
        .object({
          title: shortText.optional(),
          priority: prioritySchema.optional(),
          tags: z.array(tagSchema).max(20).optional(),
          status: cardStatusSchema.optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      id: z.string().trim().min(1).max(64),
      type: z.literal('archive_card'),
      cardId: z.string().uuid(),
      cardTitle: shortText,
      summary: shortText,
    })
    .strict(),
]);
export type AssistantProposalAction = z.infer<typeof assistantProposalActionSchema>;

export const assistantRunResultSchema = z
  .object({
    reply: z.string().trim().max(50000).default(''),
    clarifyQuestion: z.string().trim().max(1000).optional(),
    splitSuggestion: z.string().trim().max(500).optional(),
    cardRefs: z
      .array(assistantCardRefSchema)
      .max(30)
      .refine(refs => new Set(refs.map(r => r.cardId)).size === refs.length, 'Referenced card IDs must be unique')
      .default([]),
    drafts: z.array(assistantCardDraftSchema).max(20).default([]),
    proposals: z
      .array(assistantProposalActionSchema)
      .max(30)
      .refine(items => new Set(items.map(i => i.id)).size === items.length, 'Proposal IDs must be unique')
      .default([]),
  })
  .strict();
export type AssistantRunResult = z.infer<typeof assistantRunResultSchema>;

export const assistantRunCreateSchema = z
  .object({
    projectId: z.string().uuid(),
    agentId: z.string().uuid(),
    kind: assistantRunKindSchema,
    prompt: z.string().trim().min(1).max(20000),
    threadId: z.string().uuid().optional(),
    preset: assistantPresetSchema.optional(),
    options: assistantRunOptionsSchema.optional(),
    attachmentIds: z.array(z.string().uuid()).max(CARD_MAX_ATTACHMENTS).default([]),
  })
  .strict();
export type AssistantRunCreateInput = z.infer<typeof assistantRunCreateSchema>;

export const assistantRunProgressSchema = z
  .object({
    status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
    activityText: z.string().trim().max(300).optional(),
    sessionId: z.string().trim().max(200).optional(),
    result: assistantRunResultSchema.optional(),
    errorMessage: z.string().trim().max(2000).optional(),
  })
  .strict();
export type AssistantRunProgressInput = z.infer<typeof assistantRunProgressSchema>;

export const assistantRunStreamSchema = z
  .object({
    text: z.string().max(50000),
    stage: z.enum(['streaming', 'structuring']).default('streaming'),
    activityText: z.string().trim().max(300).optional(),
  })
  .strict();
export type AssistantRunStreamInput = z.infer<typeof assistantRunStreamSchema>;

export interface AssistantStreamDelta {
  projectId: string;
  runId: string;
  threadId: string;
  kind: AssistantRunKind;
  text: string;
  stage: 'streaming' | 'structuring';
  activityText?: string;
}

export const assistantProposalApplySchema = z
  .object({
    actions: z.array(assistantProposalActionSchema).min(1).max(30),
  })
  .strict();
export type AssistantProposalApplyInput = z.infer<typeof assistantProposalApplySchema>;

export interface ProjectAssistantRun {
  id: string;
  projectId: string;
  threadId: string;
  agentId: string;
  agentName: string;
  driver: DriverType;
  kind: AssistantRunKind;
  preset: AssistantPreset | null;
  prompt: string;
  options: AssistantRunOptions;
  attachmentIds: string[];
  status: AssistantRunStatus;
  activityText: string;
  sessionId: string | null;
  result: AssistantRunResult | null;
  appliedActionIds: string[];
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimedAssistantRunPayload {
  run: ProjectAssistantRun;
  project: Project;
  cards: CardSummary[];
  agents: Pick<AgentInfo, 'id' | 'name' | 'driver' | 'online' | 'enabled'>[];
  attachments: CardAttachment[];
}

export interface AssistantProposalApplyResult {
  appliedIds: string[];
  createdCardIds: string[];
  updatedCardIds: string[];
  archivedCardIds: string[];
}
