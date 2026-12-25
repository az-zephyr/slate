import { z } from 'zod';
import { type DriverType, driverTypeSchema, httpUrlSchema, pathText, shortText } from './shared.ts';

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

export const AGENT_DEFAULT_NAME_POOL = [
  'Amber',
  'Ash',
  'Aspen',
  'Atlas',
  'Bay',
  'Birch',
  'Brook',
  'Cedar',
  'Clay',
  'Cloud',
  'Cove',
  'Dawn',
  'Dew',
  'Dune',
  'Dusk',
  'Echo',
  'Elm',
  'Fern',
  'Flint',
  'Frost',
  'Gale',
  'Glen',
  'Grove',
  'Halo',
  'Haze',
  'Heath',
  'Ivy',
  'Larch',
  'Lark',
  'Leaf',
  'Lyra',
  'Mist',
  'Moss',
  'Nova',
  'Oak',
  'Onyx',
  'Opal',
  'Orion',
  'Peak',
  'Pine',
  'Quartz',
  'Rain',
  'Reed',
  'Ridge',
  'River',
  'Sage',
  'Sky',
  'Sol',
  'Tide',
  'Vega',
] as const;

export const agentEffortSchema = z.enum(['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export type AgentEffort = z.infer<typeof agentEffortSchema>;

const optionalConfigText = z
  .string()
  .trim()
  .max(200)
  .transform(v => (v === '' ? undefined : v))
  .optional();

export const agentConfigSchema = z
  .object({
    model: optionalConfigText,
    effort: z
      .union([agentEffortSchema, z.literal('')])
      .transform(v => (v === '' ? undefined : v))
      .optional(),
    provider: optionalConfigText,
  })
  .strict();

export interface AgentConfig {
  model?: string;
  effort?: AgentEffort;
  provider?: string;
}

export const agentRegisterSchema = z
  .object({
    name: shortText.optional(),
    driver: driverTypeSchema,
    authMode: authModeSchema.optional(),
    projectId: z.string().uuid().nullable().optional(),
    config: agentConfigSchema.optional(),
  })
  .strict();
export type AgentRegisterInput = z.infer<typeof agentRegisterSchema>;

export const agentUpdateSchema = z
  .object({
    name: shortText.optional(),
    enabled: z.boolean().optional(),
    projectId: z.string().uuid().nullable().optional(),
    config: agentConfigSchema.optional(),
  })
  .strict();
export type AgentUpdateInput = z.infer<typeof agentUpdateSchema>;

export const agentSpawnSchema = z
  .object({
    driver: driverTypeSchema.optional(),
    name: shortText.optional(),
    projectId: z.string().uuid().nullable().optional(),
    config: agentConfigSchema.optional(),
  })
  .strict();
export type AgentSpawnInput = z.infer<typeof agentSpawnSchema>;

export interface AgentDriverModelOption {
  id: string;
  label?: string;
  provider?: string;
}

export interface AgentDriversResponse {
  installed: DriverType[];
  all: DriverType[];
  totalAgents: number;
  maxAgentsTotal: number;
}

export interface AgentDriverModelsResponse {
  driver: DriverType;
  supported: boolean;
  models: AgentDriverModelOption[];
  error?: string;
}

export interface AgentSpawnResult {
  agent: AgentInfo;
  started: boolean;
  message?: string;
}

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
  config: AgentConfig;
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
  agentName?: string;
  agentConfig?: AgentConfig;
  pendingLoginRequest: Pick<
    AgentLoginRequest,
    'id' | 'status' | 'expiresAt' | 'message' | 'createdAt' | 'updatedAt'
  > | null;
}

export interface AgentRedetectFailure {
  driver: DriverType;
  message: string;
}

export interface AgentRedetectInstanceRef {
  agentId?: string;
  name: string;
  driver: DriverType;
}

export interface AgentRedetectInstanceFailure extends AgentRedetectInstanceRef {
  message: string;
}

export interface AgentRedetectInstancesSummary {
  reconnected: AgentRedetectInstanceRef[];
  created: AgentRedetectInstanceRef[];
  alreadyRunning: AgentRedetectInstanceRef[];
  pending: AgentRedetectInstanceRef[];
  failed: AgentRedetectInstanceFailure[];
}

export interface AgentRedetectResult {
  detected: DriverType[];
  started: DriverType[];
  alreadyRunning: DriverType[];
  pending: DriverType[];
  failed: AgentRedetectFailure[];
  instances?: AgentRedetectInstancesSummary;
}

export interface AgentIdentity {
  id: string;
  name: string;
  driver: DriverType;
  authMode: AuthMode;
  projectId: string | null;
  enabled: boolean;
  config: AgentConfig;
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
