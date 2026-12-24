import { z } from 'zod';
import { CARD_MAX_ATTACHMENTS, type CardAttachment, type CardOutput, COMMENT_MAX_ATTACHMENTS } from './attachments.ts';
import type { CardParticipant } from './runs.ts';
import {
  type CardColor,
  type CardStatus,
  cardColorSchema,
  cardStatusSchema,
  type DriverType,
  longText,
  optionalShortText,
  type Priority,
  prioritySchema,
  shortText,
  tagSchema,
} from './shared.ts';

export const checklistItemSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(500),
    done: z.boolean().default(false),
    updatedBy: z.string().trim().max(200).optional(),
  })
  .strict();
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const checklistSchema = z
  .array(checklistItemSchema)
  .max(100)
  .refine(items => new Set(items.map(i => i.id)).size === items.length, 'Checklist item IDs must be unique');

export const cardPlacementPointSchema = z
  .object({
    x: z.number().finite().min(0).max(100_000),
    y: z.number().finite().min(0).max(100_000),
  })
  .strict();
export type CardPlacementPoint = z.infer<typeof cardPlacementPointSchema>;

export type CardWallPlacements = Partial<Record<CardStatus, CardPlacementPoint>>;

export const cardPlacementUpdateSchema = z
  .object({
    view: cardStatusSchema,
    point: cardPlacementPointSchema.nullable(),
  })
  .strict();
export type CardPlacementUpdateInput = z.infer<typeof cardPlacementUpdateSchema>;

export const CARD_MAX_PARTICIPANTS = 10;
export const COMMENT_MAX_MENTIONS = CARD_MAX_PARTICIPANTS;

export const cardCreateSchema = z
  .object({
    projectId: z.string().uuid(),
    parentId: z.string().uuid().nullable().optional(),
    defaultAgentId: z.string().uuid().nullable().optional(),
    title: shortText,
    body: longText.default(''),
    status: cardStatusSchema.default('open'),
    priority: prioritySchema.default('medium'),
    color: cardColorSchema.nullable().optional(),
    tags: z.array(tagSchema).max(20).default([]),
    checklist: checklistSchema.default([]),
    mentions: z.array(z.string().uuid()).max(COMMENT_MAX_MENTIONS).default([]),
    attachmentIds: z.array(z.string().uuid()).max(CARD_MAX_ATTACHMENTS).default([]),
    placement: cardPlacementPointSchema.nullable().optional(),
    autoStart: z.boolean().default(false),
  })
  .strict();
export type CardCreateInput = z.infer<typeof cardCreateSchema>;

export const checklistOpAddSchema = z
  .object({
    op: z.literal('add'),
    id: z.string().trim().min(1).max(64).optional(),
    text: z.string().trim().min(1).max(500),
    done: z.boolean().default(false),
  })
  .strict();

export const checklistOpUpdateSchema = z
  .object({
    op: z.literal('update'),
    id: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(500).optional(),
    done: z.boolean().optional(),
  })
  .strict();

export const checklistOpRemoveSchema = z
  .object({
    op: z.literal('remove'),
    id: z.string().trim().min(1).max(64),
  })
  .strict();

export const checklistOpSchema = z
  .discriminatedUnion('op', [checklistOpAddSchema, checklistOpUpdateSchema, checklistOpRemoveSchema])
  .superRefine((op, ctx) => {
    if (op.op === 'update' && op.text === undefined && op.done === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'update operation requires at least one of text or done',
      });
    }
  });
export type ChecklistOp = z.infer<typeof checklistOpSchema>;

export const cardUpdateSchema = z
  .object({
    title: shortText.optional(),
    body: longText.optional(),
    priority: prioritySchema.optional(),
    color: cardColorSchema.nullable().optional(),
    tags: z.array(tagSchema).max(20).optional(),
    checklist: checklistSchema.optional(),
    checklistOps: z.array(checklistOpSchema).min(1).max(50).optional(),
    expectedVersion: z.number().int().min(1).optional(),
    parentId: z.string().uuid().nullable().optional(),
    defaultAgentId: z.string().uuid().nullable().optional(),
    position: z.number().int().min(0).optional(),
    summary: optionalShortText.optional(),
  })
  .strict()
  .refine(v => !(v.checklist !== undefined && v.checklistOps !== undefined), {
    message:
      'checklist and checklistOps cannot be provided together; use one (checklistOps is recommended for concurrent updates)',
    path: ['checklistOps'],
  });
export type CardUpdateInput = z.infer<typeof cardUpdateSchema>;

export const cardStatusChangeSchema = z
  .object({
    status: cardStatusSchema,
    position: z.number().int().min(0).optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
export type CardStatusChangeInput = z.infer<typeof cardStatusChangeSchema>;

export const cardClarifySchema = z
  .object({
    agentId: z.string().uuid().optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
export type CardClarifyInput = z.infer<typeof cardClarifySchema>;

export const cardStartSchema = z
  .object({
    agentId: z.string().uuid().optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
export type CardStartInput = z.infer<typeof cardStartSchema>;

export const cardParticipantAddSchema = z
  .object({
    agentId: z.string().uuid(),
  })
  .strict();
export type CardParticipantAddInput = z.infer<typeof cardParticipantAddSchema>;

const commentReplyRefSchema = z.union([
  z.string().uuid(),
  z
    .string()
    .trim()
    .regex(/^#?[1-9]\d{0,17}$/, 'Expected comment UUID or sequence number (e.g. #42)'),
  z.number().int().positive().transform(String),
]);

export const commentCreateSchema = z
  .object({
    text: z.string().trim().max(20000).default(''),
    mentions: z.array(z.string().uuid()).max(COMMENT_MAX_MENTIONS).default([]),
    attachmentIds: z.array(z.string().uuid()).max(COMMENT_MAX_ATTACHMENTS).default([]),
    replyTo: commentReplyRefSchema.optional(),
    relatesTo: z.string().uuid().optional(),
  })
  .strict()
  .refine(v => v.text.length > 0 || v.attachmentIds.length > 0, 'Provide comment text or attach at least one file');
export type CommentCreateInput = z.infer<typeof commentCreateSchema>;

export interface CardSummary {
  id: string;
  projectId: string;
  projectName: string;
  parentId: string | null;
  defaultAgentId: string | null;
  title: string;
  bodyPreview: string;
  status: CardStatus;
  priority: Priority;
  color: CardColor | null;
  tags: string[];
  checklistTotal: number;
  checklistDone: number;
  outputCount: number;
  attachmentCount: number;
  commentCount: number;
  agentCommentCount?: number;
  latestAgentCommentSeq?: string | null;
  unreadAgentCommentCount?: number;
  pendingDecisionCount: number;
  position: number;
  wallPlacements?: CardWallPlacements;
  version: number;
  participants: CardParticipant[];
  archivedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const decisionOptionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).optional(),
    recommended: z.boolean().default(false),
  })
  .strict();
export type DecisionOption = z.infer<typeof decisionOptionSchema>;

export const cardDecisionCreateSchema = z
  .object({
    question: z.string().trim().min(1).max(2000),
    context: z.string().trim().max(2000).optional(),
    options: z
      .array(decisionOptionSchema)
      .min(2)
      .max(6)
      .refine(opts => new Set(opts.map(o => o.id)).size === opts.length, 'Decision option IDs must be unique')
      .optional(),
  })
  .strict();
export type CardDecisionCreateInput = z.infer<typeof cardDecisionCreateSchema>;

export const cardDecisionResolveSchema = z
  .object({
    optionId: z.string().trim().min(1).max(64).optional(),
    note: z.string().trim().max(4000).optional(),
    wakeAgent: z.boolean().default(true),
  })
  .strict()
  .refine(v => Boolean(v.optionId || v.note?.trim()), 'Select an option or provide a reply');
export type CardDecisionResolveInput = z.infer<typeof cardDecisionResolveSchema>;

export interface CardDecision {
  id: string;
  cardId: string;
  agentId: string;
  agentName: string;
  driver: DriverType;
  question: string;
  context: string | null;
  options: DecisionOption[];
  status: 'pending' | 'resolved' | 'dismissed';
  selectedOptionId: string | null;
  selectedOptionLabel: string | null;
  responseNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  hint?: string;
}

export interface CardRevision {
  id: string;
  cardId: string;
  version: number;
  actorKind: 'human' | 'agent';
  actorId: string;
  actorName: string;
  summary: string;
  beforeSnapshot: Record<string, unknown>;
  afterSnapshot: Record<string, unknown>;
  createdAt: string;
}

export type RoutingReason =
  | 'mention'
  | 'reply'
  | 'sole_participant'
  | 'default_agent'
  | 'start'
  | 'stop'
  | 'retry'
  | 'none';

export type CardEventType =
  | 'card_created'
  | 'comment'
  | 'card_updated'
  | 'status_changed'
  | 'output_added'
  | 'revision_reverted'
  | 'agent_start_requested'
  | 'agent_stop_requested'
  | 'agent_retry_requested'
  | 'card_clarify_requested'
  | 'decision_created'
  | 'decision_resolved';

export type ActorResponseStatus = 'pending' | 'processing' | 'responded' | 'no_write' | 'failed' | 'stopped';

export interface EventTargetResponse {
  agentId: string;
  agentName: string;
  driver?: DriverType;
  status: ActorResponseStatus;
  summary?: string;
}

export interface CardEvent {
  id: string;
  serverSeq: string;
  projectId: string;
  cardId: string;
  type: CardEventType;
  actorKind: 'human' | 'agent';
  actorId: string;
  actorName: string;
  data: Record<string, unknown>;
  attachments?: CardAttachment[];
  responses?: EventTargetResponse[];
  createdAt: string;
}

export interface CardParentSummary {
  id: string;
  title: string;
  status: CardStatus;
}

export interface CardDetail extends CardSummary {
  body: string;
  checklist: ChecklistItem[];
  outputs: CardOutput[];
  attachments: CardAttachment[];
  decisions: CardDecision[];
  parent?: CardParentSummary | null;
  children: CardSummary[];
  events: CardEvent[];
  revisions: CardRevision[];
  eventsTruncated?: boolean;
  totalEventCount?: number;
  revisionsOmitted?: boolean;
  createdByKind: 'human' | 'agent';
  createdById: string;
  createdByName: string;
}

export interface StatusChangeResult {
  changed: boolean;
  card: CardSummary;
  currentStatus: CardStatus;
  lastStatusChange?: {
    actorName: string;
    at: string;
    note?: string;
  };
  recentOutputs?: CardOutput[];
  hint?: string;
}

export interface EventPage {
  events: CardEvent[];
  nextCursor: string;
  hasMore: boolean;
}
