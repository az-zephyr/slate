import { z } from 'zod';

export const cardStatusSchema = z.enum(['todo', 'doing', 'review', 'done']);
export type CardStatus = z.infer<typeof cardStatusSchema>;
export const cardStatusLabels: Record<CardStatus, string> = {
  todo: '待办',
  doing: '进行中',
  review: '待验收',
  done: '已完成',
};

export const agentAllowedStatusSchema = z.enum(['todo', 'doing', 'review']);
export type AgentAllowedStatus = z.infer<typeof agentAllowedStatusSchema>;

export const prioritySchema = z.enum(['high', 'medium', 'low']);
export type Priority = z.infer<typeof prioritySchema>;
export const priorityLabels: Record<Priority, string> = {
  high: '高优先',
  medium: '中优先',
  low: '低优先',
};

export const CARD_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export const cardColorSchema = z.enum(CARD_COLORS);
export type CardColor = z.infer<typeof cardColorSchema>;
export const cardColorLabels: Record<CardColor, string> = {
  red: '红色',
  orange: '橙色',
  yellow: '黄色',
  green: '绿色',
  blue: '蓝色',
  purple: '紫色',
  gray: '灰色',
};

export const driverTypeSchema = z.enum(['codex', 'claude-code', 'antigravity']);
export type DriverType = z.infer<typeof driverTypeSchema>;
export const driverLabels: Record<DriverType, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
};

export const authModeSchema = z.enum(['device_flow', 'local_session', 'api_key', 'none']);
export type AuthMode = z.infer<typeof authModeSchema>;

export const loginStateSchema = z.enum(['unknown', 'logged_in', 'logged_out', 'expired', 'error']);
export type LoginState = z.infer<typeof loginStateSchema>;

export const loginRequestStatusSchema = z.enum([
  'pending',
  'starting',
  'waiting_user',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
]);
export type LoginRequestStatus = z.infer<typeof loginRequestStatusSchema>;

export const parallelModeSchema = z.enum(['auto', 'worktree', 'isolated_dir', 'shared']);
export type ParallelMode = z.infer<typeof parallelModeSchema>;

const shortText = z.string().trim().min(1).max(200);
const optionalShortText = z.string().trim().max(200).default('');
const tagSchema = z.string().trim().min(1).max(40);
const pathText = z.string().trim().max(1000);
const longText = z.string().trim().max(50000);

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

const httpUrlSchema = (max: number) =>
  z
    .string()
    .trim()
    .url()
    .max(max)
    .refine(v => /^https?:\/\//i.test(v), 'Only http/https URLs are supported');

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const CARD_MAX_ATTACHMENTS = 20;
export const COMMENT_MAX_ATTACHMENTS = 10;

export const IMAGE_ATTACHMENT_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const IMAGE_ATTACHMENT_ACCEPT = IMAGE_ATTACHMENT_MIME_TYPES.join(',');

export const attachmentKindSchema = z.enum(['image', 'file']);
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;

export const attachmentCloneSchema = z
  .object({
    projectId: z.string().uuid(),
    attachmentIds: z.array(z.string().uuid()).min(1).max(CARD_MAX_ATTACHMENTS),
  })
  .strict();
export type AttachmentCloneInput = z.infer<typeof attachmentCloneSchema>;

export interface CardAttachment {
  id: string;
  projectId: string;
  cardId: string | null;
  eventId?: string | null;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  url: string;
  localPath: string;
  uploadedByKind: 'human' | 'agent';
  uploadedByName: string;
  createdAt: string;
}

export interface AttachmentPreview {
  attachmentId: string;
  filename: string;
  mimeType: string;
  localPath: string;
  content: string;
  truncated: boolean;
}

export const OUTPUT_CONTENT_MAX_CHARS = 200_000;

export const cardOutputInputSchema = z
  .object({
    label: shortText.optional(),
    path: pathText.optional(),
    branch: z.string().trim().max(200).optional(),
    summary: z.string().trim().max(2000).optional(),
    url: httpUrlSchema(2000).optional(),
    content: z.string().max(OUTPUT_CONTENT_MAX_CHARS).optional(),
    filename: z.string().trim().min(1).max(255).optional(),
    mimeType: z.string().trim().min(1).max(128).optional(),
    attachmentId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasIdentity = Boolean(
      val.label || val.filename || val.attachmentId || val.path?.trim() || val.branch?.trim() || val.url,
    );
    if (!hasIdentity) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['filename'],
        message: 'Provide at least one of filename, label, attachmentId, path, branch, or url',
      });
    }
    if (val.content !== undefined && val.attachmentId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content and attachmentId cannot be provided together',
      });
    }
    if (val.content !== undefined && val.content.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['content'],
        message: 'content cannot be empty',
      });
    }
    if (val.content === undefined && (val.filename !== undefined || val.mimeType !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [val.filename !== undefined ? 'filename' : 'mimeType'],
        message: 'filename / mimeType can only be used with content',
      });
    }
  });
export type CardOutputInput = z.infer<typeof cardOutputInputSchema>;

export interface CardOutput {
  id: string;
  label: string;
  path?: string;
  branch?: string;
  summary?: string;
  url?: string;
  attachmentId?: string;
  attachment?: CardAttachment;
  actorKind: 'human' | 'agent';
  actorId: string;
  actorName: string;
  driver?: DriverType;
  createdAt: string;
}

export const projectCreateSchema = z
  .object({
    name: shortText,
    description: z.string().trim().max(2000).default(''),
    rootPath: pathText.default(''),
    defaultAgentId: z.string().uuid().nullable().optional(),
    parallelMode: parallelModeSchema.default('auto'),
  })
  .strict();
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export const projectUpdateSchema = z
  .object({
    name: shortText.optional(),
    description: z.string().trim().max(2000).optional(),
    rootPath: pathText.optional(),
    defaultAgentId: z.string().uuid().nullable().optional(),
    parallelMode: parallelModeSchema.optional(),
  })
  .strict();
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;

export interface Project {
  id: string;
  name: string;
  description: string;
  rootPath: string;
  defaultAgentId: string | null;
  parallelMode: ParallelMode;
  createdAt: string;
}

export const agentRegisterSchema = z
  .object({
    name: shortText,
    driver: driverTypeSchema,
    authMode: authModeSchema.optional(),
    projectId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type AgentRegisterInput = z.infer<typeof agentRegisterSchema>;

export const agentUpdateSchema = z
  .object({
    name: shortText.optional(),
    enabled: z.boolean().optional(),
    projectId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type AgentUpdateInput = z.infer<typeof agentUpdateSchema>;

export const agentPresenceReportSchema = z
  .object({
    adapterInstanceId: z.string().trim().min(1).max(80),
    hostLabel: z.string().trim().min(1).max(200),
    sseConnected: z.boolean(),
    lastEventCursor: z.string().regex(/^\d+$/),
    driver: driverTypeSchema.optional(),
    authMode: authModeSchema.optional(),
    loginState: loginStateSchema,
    loginMessage: z.string().trim().max(500).optional(),
  })
  .strict();
export type AgentPresenceReport = z.infer<typeof agentPresenceReportSchema>;

export const agentLoginProgressSchema = z
  .object({
    status: z.enum(['starting', 'waiting_user', 'succeeded', 'failed', 'cancelled', 'expired']),
    verificationUri: httpUrlSchema(500).optional(),
    userCode: z.string().trim().min(1).max(40).optional(),
    expiresAt: z.string().trim().datetime({ offset: true }).max(40).optional(),
    message: z.string().trim().max(500).optional(),
  })
  .strict();
export type AgentLoginProgress = z.infer<typeof agentLoginProgressSchema>;

export interface AgentLoginRequest {
  id: string;
  status: LoginRequestStatus;
  verificationUri?: string;
  userCode?: string;
  expiresAt: string;
  message?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentActiveCard {
  cardId: string;
  title: string;
  activityText: string;
  workDir: string | null;
  branch: string | null;
  leaseUntil: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  driver: DriverType;
  authMode: AuthMode;
  projectId: string | null;
  enabled: boolean;
  online: boolean;
  sseConnected: boolean;
  hostLabel: string | null;
  adapterInstanceId: string | null;
  lastHeartbeatAt: string | null;
  lastEventCursor: string | null;
  loginState: LoginState;
  loginMessage: string | null;
  loginReportedAt: string | null;
  activeCards: AgentActiveCard[];
  loginRequest: AgentLoginRequest | null;
  createdAt: string;
}

export interface AgentPresenceAck {
  ok: true;
  pendingLoginRequest: Pick<
    AgentLoginRequest,
    'id' | 'status' | 'expiresAt' | 'message' | 'createdAt' | 'updatedAt'
  > | null;
}

export interface AgentRedetectFailure {
  driver: DriverType;
  message: string;
}

export interface AgentRedetectResult {
  detected: DriverType[];
  started: DriverType[];
  alreadyRunning: DriverType[];
  pending: DriverType[];
  failed: AgentRedetectFailure[];
}

export const cardCreateSchema = z
  .object({
    projectId: z.string().uuid(),
    parentId: z.string().uuid().nullable().optional(),
    defaultAgentId: z.string().uuid().nullable().optional(),
    title: shortText,
    body: longText.default(''),
    status: cardStatusSchema.default('todo'),
    priority: prioritySchema.default('medium'),
    color: cardColorSchema.nullable().optional(),
    tags: z.array(tagSchema).max(20).default([]),
    checklist: checklistSchema.default([]),
    mentions: z.array(z.string().uuid()).max(10).default([]),
    attachmentIds: z.array(z.string().uuid()).max(CARD_MAX_ATTACHMENTS).default([]),
    skipDefaultAgent: z.boolean().default(false),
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

export const commentCreateSchema = z
  .object({
    text: z.string().trim().max(20000).default(''),
    mentions: z.array(z.string().uuid()).max(10).default([]),
    attachmentIds: z.array(z.string().uuid()).max(COMMENT_MAX_ATTACHMENTS).default([]),
    replyTo: z.string().uuid().optional(),
    relatesTo: z.string().uuid().optional(),
  })
  .strict()
  .refine(v => v.text.length > 0 || v.attachmentIds.length > 0, 'Provide comment text or attach at least one file');
export type CommentCreateInput = z.infer<typeof commentCreateSchema>;

export const participantOutcomeSchema = z.enum(['completed', 'no_write', 'failed', 'stopped']);
export type ParticipantOutcome = z.infer<typeof participantOutcomeSchema>;

export const cardRunStatusSchema = z.enum(['running', 'completed', 'no_write', 'failed', 'stopped']);
export type CardRunStatus = z.infer<typeof cardRunStatusSchema>;

export const cardRunStepKindSchema = z.enum(['slate', 'command', 'tool', 'message', 'status']);
export type CardRunStepKind = z.infer<typeof cardRunStepKindSchema>;

export const CARD_RUN_MAX_STEPS = 80;
export const CARD_RUN_STEP_BATCH_MAX = 20;

export const cardRunStepInputSchema = z
  .object({
    kind: cardRunStepKindSchema,
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().max(400).optional(),
    at: z.string().trim().datetime({ offset: true }).max(40).optional(),
  })
  .strict();
export type CardRunStepInput = z.infer<typeof cardRunStepInputSchema>;

export interface CardRunStep {
  seq: number;
  kind: CardRunStepKind;
  title: string;
  detail?: string;
  at: string;
}

export const cardRunStepsAppendSchema = z
  .object({
    runId: z.string().uuid(),
    eventId: z.string().uuid().optional(),
    steps: z.array(cardRunStepInputSchema).min(1).max(CARD_RUN_STEP_BATCH_MAX),
  })
  .strict();
export type CardRunStepsAppendInput = z.infer<typeof cardRunStepsAppendSchema>;

export interface CardAgentRun {
  id: string;
  projectId: string;
  cardId: string;
  agentId: string;
  agentName: string;
  driver: DriverType;
  triggerEventId: string | null;
  status: CardRunStatus;
  workDir: string | null;
  branch: string | null;
  summary: string | null;
  steps: CardRunStep[];
  stepCount: number;
  truncated: boolean;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
}

export interface CardRunStepStreamEvent {
  type: 'card_run_step';
  projectId: string;
  cardId: string;
  runId: string;
  agentId: string;
  agentName: string;
  driver: DriverType;
  status: CardRunStatus;
  workDir: string | null;
  branch: string | null;
  summary: string | null;
  stepCount: number;
  truncated: boolean;
  steps: CardRunStep[];
  startedAt: string;
  finishedAt: string | null;
}

export const processingReportSchema = z
  .object({
    runId: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    activityText: z.string().trim().max(300).default(''),
    workDir: pathText.optional(),
    branch: z.string().trim().max(200).optional(),
  })
  .strict();
export type ProcessingReportInput = z.infer<typeof processingReportSchema>;

export const processingClearSchema = z
  .object({
    runId: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    outcome: participantOutcomeSchema.optional(),
    summary: z.string().trim().max(300).optional(),
  })
  .strict();
export type ProcessingClearInput = z.infer<typeof processingClearSchema>;

export interface CardParticipant {
  agentId: string;
  agentName: string;
  driver: DriverType;
  state: 'idle' | 'running' | 'paused';
  processing: boolean;
  activityText: string;
  workDir: string | null;
  branch: string | null;
  lastOutcome: ParticipantOutcome | null;
  lastOutcomeEventId: string | null;
  lastOutcomeSummary: string | null;
  updatedAt: string;
}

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
  pendingDecisionCount: number;
  position: number;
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

export type RoutingReason = 'mention' | 'reply' | 'sole_participant' | 'default_agent' | 'stop' | 'none';

export type CardEventType =
  | 'card_created'
  | 'comment'
  | 'card_updated'
  | 'status_changed'
  | 'output_added'
  | 'revision_reverted'
  | 'agent_stop_requested';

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

export interface CardDetail extends CardSummary {
  body: string;
  checklist: ChecklistItem[];
  outputs: CardOutput[];
  attachments: CardAttachment[];
  decisions: CardDecision[];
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

export interface OutputPreview {
  outputId: string;
  label: string;
  path: string;
  filename?: string;
  mimeType?: string;
  localPath?: string;
  content: string;
  truncated: boolean;
}

export interface AgentIdentity {
  id: string;
  name: string;
  driver: DriverType;
  authMode: AuthMode;
  projectId: string | null;
  enabled: boolean;
}

// ============================================================
// Project Assistant & AI Card Drafting Contracts
// ============================================================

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

export const localDirectoryPickSchema = z
  .object({
    initialPath: pathText.optional(),
  })
  .strict();
export type LocalDirectoryPickInput = z.infer<typeof localDirectoryPickSchema>;

export interface LocalDirectoryPickResult {
  path: string | null;
  cancelled: boolean;
}
