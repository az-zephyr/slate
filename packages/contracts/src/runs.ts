import { z } from 'zod';
import { type DriverType, pathText } from './shared.ts';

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
