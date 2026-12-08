import path from 'node:path';
import type { CardAttachment, CardDetail, CardEvent, Project } from '@slate/contracts';
import type { CliDriver, DriverRunResult } from '../src/drivers/index.js';
import type { AgentLoop } from '../src/loop.js';

export const TEST_AGENT_ID = '11111111-1111-4111-8111-111111111111';
export const TEST_OTHER_AGENT_ID = '22222222-2222-4222-8222-222222222222';
export const TEST_CARD_ID = '33333333-3333-4333-8333-333333333333';
export const TEST_PROJECT_ID = '44444444-4444-4444-8444-444444444444';

export type AgentLoopOptions = ConstructorParameters<typeof AgentLoop>[2];

export function makeTestProject(rootPath: string, overrides: Partial<Project> = {}): Project {
  return {
    id: TEST_PROJECT_ID,
    name: '测试项目',
    description: '',
    rootPath,
    defaultAgentId: null,
    parallelMode: 'isolated_dir',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

export function makeTestCard(overrides: Partial<CardDetail> = {}): CardDetail {
  const now = new Date().toISOString();
  const body = overrides.body ?? '正文';
  return {
    id: TEST_CARD_ID,
    projectId: TEST_PROJECT_ID,
    projectName: '测试项目',
    parentId: null,
    defaultAgentId: null,
    title: '测试卡片',
    body,
    bodyPreview: body,
    status: 'doing',
    priority: 'medium',
    color: null,
    tags: [],
    checklist: [],
    checklistTotal: 0,
    checklistDone: 0,
    outputs: [],
    outputCount: 0,
    attachments: [],
    attachmentCount: 0,
    commentCount: 1,
    pendingDecisionCount: 0,
    decisions: [],
    position: 0,
    version: 1,
    participants: [],
    children: [],
    events: [],
    revisions: [],
    createdByKind: 'human',
    createdById: 'local-user',
    createdByName: '我',
    archivedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function makeCommentEvent(options: {
  id: string;
  serverSeq: string;
  text: string;
  targetActorIds?: string[];
  attachments?: CardAttachment[];
  projectId?: string;
  cardId?: string;
  createdAt?: string;
}): CardEvent {
  return {
    id: options.id,
    serverSeq: options.serverSeq,
    projectId: options.projectId ?? TEST_PROJECT_ID,
    cardId: options.cardId ?? TEST_CARD_ID,
    type: 'comment',
    actorKind: 'human',
    actorId: 'local-user',
    actorName: '我',
    data: {
      text: options.text,
      targetActorIds: options.targetActorIds ?? [TEST_AGENT_ID],
    },
    ...(options.attachments ? { attachments: options.attachments } : {}),
    createdAt: options.createdAt ?? new Date().toISOString(),
  };
}

export function makeTestDriver(run: CliDriver['run'], overrides: Partial<Omit<CliDriver, 'run'>> = {}): CliDriver {
  const type = overrides.type ?? 'codex';
  const defaultBinary = type === 'antigravity' ? '/usr/local/bin/agy' : `/usr/local/bin/${type}`;
  return {
    type,
    authMode: type === 'antigravity' ? 'local_session' : 'device_flow',
    binaryPath: () => defaultBinary,
    checkAuth: async () => ({ loginState: 'logged_in' }),
    ...overrides,
    run,
  };
}

export function makeSuccessResult(driver: CliDriver['type'], sessionId: string, finalOutput?: string): DriverRunResult {
  return {
    driver,
    sessionId,
    outerExit: 0,
    signal: null,
    completed: true,
    aborted: false,
    ...(finalOutput !== undefined ? { finalOutput } : {}),
  };
}

export function makeLoopOptions(
  tmp: string,
  overrides: Partial<AgentLoopOptions> & { workDir?: () => string } = {},
): AgentLoopOptions {
  const { workDir, ...rest } = overrides;
  return {
    agentId: TEST_AGENT_ID,
    agentName: 'Codex',
    credentialFile: path.join(tmp, 'cred.json'),
    cursorFile: path.join(tmp, 'cursor.json'),
    sessionsFile: path.join(tmp, 'sessions.json'),
    recordsDir: path.join(tmp, 'records'),
    workspacePreparer: async () => ({
      workDir: workDir ? workDir() : tmp,
      branch: null,
      binDir: tmp,
      skillPath: path.join(tmp, 'SKILL.md'),
      runtimeConfigFile: path.join(tmp, 'runtime.json'),
    }),
    ...rest,
  };
}
