import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CARD_RUN_STEP_BATCH_MAX,
  type CardAttachment,
  type CardDecision,
  type CardDetail,
  type CardEvent,
  type CardOutput,
  type CardParticipant,
  type CardRunStepInput,
  type CardSummary,
  type DriverType,
  type ProcessingClearInput,
  type Project,
} from '@slate/contracts';
import type { BoardApi } from './api.js';
import type { CliDriver } from './drivers/index.js';
import { atomicJson, resolveUserPath } from './local.js';
import { CardSessions, type SessionBinding } from './sessions.js';
import { type PreparedWorkspace, prepareCardWorkspace } from './workspace.js';

export const DEFAULT_MAX_CONCURRENCY = 5;
export const MAX_ALLOWED_CONCURRENCY = 16;
export const CARD_FETCH_EVENT_LIMIT = 50;
const MAX_INITIAL_HISTORY_EVENTS = 30;
const MAX_INLINE_CHILDREN = 20;
const VERSION_MUTATION_EVENT_TYPES = new Set(['card_updated', 'status_changed', 'output_added']);
const STRIPPED_EVENT_DATA_KEYS = new Set(['mentions', 'targetActorIds', 'routingReason']);

export function parseMaxConcurrency(raw: string | number | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_MAX_CONCURRENCY;
  const parsed = typeof raw === 'number' ? raw : Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ALLOWED_CONCURRENCY) {
    throw new Error(`并发数必须是 1～${MAX_ALLOWED_CONCURRENCY} 之间的整数`);
  }
  return parsed;
}

export type Job = { event: CardEvent; phase: 'queued' | 'running' | 'recover' | 'done' };
export interface LoopState {
  version: 2;
  agentId: string;
  cursor: string;
  jobs: Job[];
}

export function isTargetedToAgent(event: CardEvent, agentId: string): boolean {
  if (event.actorKind !== 'human') return false;
  const targets = Array.isArray(event.data.targetActorIds) ? (event.data.targetActorIds as string[]) : [];
  return targets.includes(agentId);
}

function formatAttachmentLines(attachments: CardAttachment[] | undefined, heading: string): string[] {
  if (!attachments || attachments.length === 0) return [];
  return [
    heading,
    ...attachments.map(
      (a, idx) =>
        `${idx + 1}. [${a.kind === 'image' ? '图片' : '文件'}] ${a.filename}（${a.mimeType}，${a.sizeBytes} bytes）-> ${a.localPath}`,
    ),
  ];
}

function resolveEventAttachments(card: CardDetail, event: CardEvent): CardAttachment[] {
  const hydrated = card.events.find(e => e.id === event.id)?.attachments;
  if (hydrated && hydrated.length > 0) return hydrated;
  return event.attachments ?? [];
}

function resolveEventsAttachments(card: CardDetail, events: CardEvent[]): CardAttachment[] {
  const seen = new Set<string>();
  const out: CardAttachment[] = [];
  for (const event of events) {
    for (const att of resolveEventAttachments(card, event)) {
      if (seen.has(att.id)) continue;
      seen.add(att.id);
      out.push(att);
    }
  }
  return out;
}

function collectImagePaths(attachments: CardAttachment[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of attachments) {
    if (a.kind !== 'image' || !a.localPath || seen.has(a.localPath)) continue;
    if (!existsSync(a.localPath)) continue;
    seen.add(a.localPath);
    out.push(a.localPath);
  }
  return out;
}

function isExistingDir(dirPath: string | null | undefined): dirPath is string {
  if (!dirPath) return false;
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function findSelfParticipant(
  participants: CardParticipant[],
  agentId: string | undefined,
  agentName: string,
): CardParticipant | undefined {
  return participants.find(p => (agentId ? p.agentId === agentId : p.agentName === agentName));
}

function findExistingParticipantWorktree(
  participants: CardParticipant[],
  workspace: PreparedWorkspace,
  identity: { agentId?: string; agentName: string },
): { workDir: string; branch: string } | null {
  if (workspace.branch) return null;
  const self = findSelfParticipant(participants, identity.agentId, identity.agentName);
  if (!self?.branch || !isExistingDir(self.workDir)) return null;
  return { workDir: self.workDir, branch: self.branch };
}

function compactAttachment(a: CardAttachment) {
  return {
    id: a.id,
    filename: a.filename,
    kind: a.kind,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    localPath: a.localPath,
  };
}

function compactOutput(o: CardOutput) {
  return {
    id: o.id,
    label: o.label,
    ...(o.path ? { path: o.path } : {}),
    ...(o.branch ? { branch: o.branch } : {}),
    ...(o.summary ? { summary: o.summary } : {}),
    ...(o.url ? { url: o.url } : {}),
    ...(o.attachment ? { attachment: compactAttachment(o.attachment) } : {}),
    actorName: o.actorName,
    createdAt: o.createdAt,
  };
}

function compactPendingDecisions(decisions: CardDecision[]) {
  return decisions
    .filter(d => d.status === 'pending')
    .map(d => ({
      id: d.id,
      agentName: d.agentName,
      question: d.question,
      ...(d.context ? { context: d.context } : {}),
      options: d.options,
      createdAt: d.createdAt,
    }));
}

function compactChildCard(c: CardSummary) {
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    priority: c.priority,
    tags: c.tags,
    checklist: `${c.checklistDone}/${c.checklistTotal}`,
    ...(c.pendingDecisionCount > 0 ? { pendingDecisions: c.pendingDecisionCount } : {}),
  };
}

function compactEventData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (STRIPPED_EVENT_DATA_KEYS.has(key)) continue;
    if (value === undefined) continue;
    if (key === 'mentionNames' && Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

function compactEvent(ev: CardEvent) {
  return {
    id: ev.id,
    serverSeq: ev.serverSeq,
    type: ev.type,
    actorKind: ev.actorKind,
    actorName: ev.actorName,
    data: compactEventData(ev.data),
    ...(ev.attachments && ev.attachments.length > 0 ? { attachments: ev.attachments.map(compactAttachment) } : {}),
    createdAt: ev.createdAt,
  };
}

function analyzeResumeDelta(
  card: CardDetail,
  binding: SessionBinding,
  identity: { agentId?: string; agentName: string },
) {
  const lastSeq = BigInt(binding.lastEventSeq);
  const sinceLastEvents = card.events.filter(e => BigInt(e.serverSeq) > lastSeq);
  const eventsGap = Boolean(
    card.eventsTruncated && (card.events.length === 0 || BigInt(card.events[0]!.serverSeq) > lastSeq + 1n),
  );

  const currentAttachments = card.attachments ?? [];
  const prevAttachmentIds = binding.lastAttachmentIds ? new Set(binding.lastAttachmentIds) : null;
  const addedCardAttachments = prevAttachmentIds ? currentAttachments.filter(a => !prevAttachmentIds.has(a.id)) : [];
  const attachmentsChanged =
    prevAttachmentIds === null ||
    currentAttachments.length !== prevAttachmentIds.size ||
    addedCardAttachments.length > 0;

  let hasExternalCardChange = false;
  if (binding.lastCardVersion === undefined || eventsGap) {
    hasExternalCardChange = true;
  } else if (card.version !== binding.lastCardVersion) {
    const mutationEvents = sinceLastEvents.filter(e => VERSION_MUTATION_EVENT_TYPES.has(e.type));
    const isSelf = (ev: CardEvent) =>
      identity.agentId ? ev.actorId === identity.agentId : ev.actorName === identity.agentName;
    if (mutationEvents.length === 0 || mutationEvents.some(ev => !isSelf(ev))) {
      hasExternalCardChange = true;
    }
  }

  return { sinceLastEvents, eventsGap, addedCardAttachments, attachmentsChanged, hasExternalCardChange };
}

export function buildPrompt(options: {
  agentName: string;
  driver: DriverType;
  card: CardDetail;
  event: CardEvent;
  coalescedEvents?: CardEvent[];
  workspace: PreparedWorkspace;
  binding?: SessionBinding;
  project?: Project;
  agentId?: string;
}) {
  const { agentName, driver, card, event, coalescedEvents, workspace, binding, project, agentId } = options;
  const triggerEvents = coalescedEvents && coalescedEvents.length > 0 ? coalescedEvents : [event];
  const triggerEventIds = new Set(triggerEvents.map(e => e.id));
  const selfParticipant = findSelfParticipant(card.participants, agentId, agentName);
  const siblings = card.participants
    .filter(p => p !== selfParticipant)
    .map(p => ({
      name: p.agentName,
      driver: p.driver,
      state: p.state,
      workDir: p.workDir,
      branch: p.branch,
      activityText: p.activityText,
    }));

  const projectRoot =
    workspace.projectRoot !== undefined
      ? workspace.projectRoot
      : project?.rootPath?.trim()
        ? resolveUserPath(project.rootPath)
        : null;
  const existingWorktree = findExistingParticipantWorktree(card.participants, workspace, { agentId, agentName });
  const gitAvailable = Boolean(workspace.gitAvailable);
  const worktreePromptLines: string[] = [];
  if (projectRoot && path.resolve(workspace.workDir) !== path.resolve(projectRoot)) {
    worktreePromptLines.push(`项目原目录（只读查阅/参考）：${projectRoot}。`);
  }
  if (existingWorktree) {
    worktreePromptLines.push(
      `你此前已为本卡创建过独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}），如需继续改代码请直接在该目录中操作。`,
    );
  } else if (gitAvailable && !workspace.branch && project?.parallelMode !== 'shared') {
    worktreePromptLines.push(
      '如本任务仅需调研、评审、写方案或产出文档，请直接只读查阅项目目录并在专属目录完成；如确实需要修改代码仓库文件并验证测试，可运行 slate worktree 申请独立 Git 分支与隔离目录。',
    );
  }

  const resumeDelta = binding ? analyzeResumeDelta(card, binding, { agentId, agentName }) : null;
  const eventAttachments = resolveEventsAttachments(card, triggerEvents);
  const eventAttachmentLines = formatAttachmentLines(
    eventAttachments,
    `本次触发评论附带以下 ${eventAttachments.length} 个新附件（请务必优先查看这些截图或文件）：`,
  );
  const cardAttachmentLines = binding
    ? formatAttachmentLines(
        resumeDelta?.addedCardAttachments,
        `本卡片资料区新增了以下 ${resumeDelta?.addedCardAttachments.length ?? 0} 个附件（请优先阅读或查看对应本机文件）：`,
      )
    : formatAttachmentLines(
        card.attachments,
        `本卡片附带以下 ${card.attachments?.length ?? 0} 个输入附件（请优先阅读或查看对应本机文件）：`,
      );
  const hasStartTransition = triggerEvents.some(e => e.type === 'status_changed');
  const commonHeader = [
    `你是 Slate 看板协作者「${agentName}」（驱动：${driver}）。`,
    `请阅读并遵循协作说明：${workspace.skillPath}，使用 PATH 上的 \`slate\` CLI 直接编辑卡片正文/清单、切换状态、挂载产出和发表评论。`,
    `你的当前专属工作目录：${workspace.workDir}${workspace.branch ? `（Git 分支：${workspace.branch}）` : ''}。`,
    ...worktreePromptLines,
    ...(hasStartTransition ? ['用户已将此任务移入「进行中」并指派给你开始执行，请阅读卡片内容与清单并推进完成。'] : []),
    ...eventAttachmentLines,
    ...cardAttachmentLines,
    ...(siblings.length
      ? [`同卡并行/历史协作者（你可以只读查看对方目录或分支，不要直接修改对方工作区）：${JSON.stringify(siblings)}`]
      : []),
  ];

  const hydratedEvents = triggerEvents.map(ev => {
    const atts = resolveEventAttachments(card, ev);
    return compactEvent(atts.length > 0 ? { ...ev, attachments: atts } : ev);
  });
  const triggerLine =
    hydratedEvents.length > 1
      ? `用户连续发来了 ${hydratedEvents.length} 条触发事件，已自动合并到本轮一次性处理（按时间顺序，JSON）：${JSON.stringify(hydratedEvents)}`
      : `本次触发事件${binding ? '' : '（JSON）'}：${JSON.stringify(hydratedEvents[0])}`;

  const compactChecklist = card.checklist.map(item => ({ id: item.id, text: item.text, done: item.done }));
  const pendingDecisions = compactPendingDecisions(card.decisions);

  if (binding && resumeDelta) {
    const addedEvents = resumeDelta.sinceLastEvents.filter(e => !triggerEventIds.has(e.id)).map(compactEvent);
    const lines = [
      ...commonHeader,
      '这是同一张卡片的继续；如记忆与当前卡片正文/状态不一致，以以下最新卡片数据为准。',
      triggerLine,
    ];

    if (!resumeDelta.hasExternalCardChange && !resumeDelta.attachmentsChanged) {
      lines.push(
        `卡片状态锚点（正文、产出与附件自上次会话以来未发生外部变更；如需核对完整正文/产出/历史请运行 slate read）：${JSON.stringify(
          {
            id: card.id,
            title: card.title,
            status: card.status,
            priority: card.priority,
            version: card.version,
            checklist: compactChecklist,
            ...(pendingDecisions.length > 0 ? { decisions: pendingDecisions } : {}),
          },
        )}`,
      );
    } else {
      lines.push(
        `卡片最新内容：${JSON.stringify({
          id: card.id,
          title: card.title,
          status: card.status,
          priority: card.priority,
          tags: card.tags,
          body: card.body,
          checklist: compactChecklist,
          outputs: card.outputs.map(compactOutput),
          attachments: (card.attachments ?? []).map(compactAttachment),
          ...(pendingDecisions.length > 0 ? { decisions: pendingDecisions } : {}),
          version: card.version,
        })}`,
      );
    }

    if (resumeDelta.eventsGap) {
      lines.push(
        `提示：自上次事件（seq=${binding.lastEventSeq}）以来本卡事件较多，部分较早新增事件已被截断，如需补齐请运行 \`slate events ${binding.lastEventSeq} 50\`。`,
      );
    }
    if (addedEvents.length > 0) {
      lines.push(`自上次以来的新增活动：${JSON.stringify(addedEvents)}`);
    }
    return lines.join('\n');
  }

  const historyEvents = card.events.filter(e => !triggerEventIds.has(e.id));
  let visibleHistory = historyEvents;
  let eventsTruncated = Boolean(card.eventsTruncated);
  if (historyEvents.length > MAX_INITIAL_HISTORY_EVENTS) {
    visibleHistory = historyEvents.slice(-MAX_INITIAL_HISTORY_EVENTS);
    eventsTruncated = true;
  }

  const childrenTotal = card.children.length;
  const visibleChildren = card.children.slice(0, MAX_INLINE_CHILDREN).map(compactChildCard);
  const childrenTruncated = childrenTotal > visibleChildren.length;

  const initialCardSnapshot = {
    id: card.id,
    ...(card.parentId ? { parentId: card.parentId } : {}),
    ...(card.defaultAgentId ? { defaultAgentId: card.defaultAgentId } : {}),
    title: card.title,
    status: card.status,
    priority: card.priority,
    tags: card.tags,
    body: card.body,
    checklist: compactChecklist,
    ...(card.outputs.length > 0 ? { outputs: card.outputs.map(compactOutput) } : {}),
    ...(pendingDecisions.length > 0 ? { decisions: pendingDecisions } : {}),
    ...(visibleChildren.length > 0
      ? {
          children: visibleChildren,
          ...(childrenTruncated ? { childrenTotal, childrenTruncated: true } : {}),
        }
      : {}),
    events: visibleHistory.map(compactEvent),
    version: card.version,
    updatedAt: card.updatedAt,
    revisionsOmitted: true,
    ...(eventsTruncated ? { eventsTruncated: true, totalEventCount: card.totalEventCount ?? card.events.length } : {}),
  };

  return [
    ...commonHeader,
    '说明：以下卡片快照已省略历史审计 revisions、已结束决策与触发事件重复内容；若需更早事件请用 `slate events` 分页拉取，若子卡已截断请用 `slate list --parent <cardId>` 查看。',
    `当前完整卡片数据（JSON）：${JSON.stringify(initialCardSnapshot)}`,
    triggerLine,
  ].join('\n');
}

interface ActiveCardRun {
  cardId: string;
  jobs: Job[];
  controller: AbortController;
  promise: Promise<void>;
  workDir?: string;
}

export class AgentLoop {
  state!: LoopState;
  onIdle?: () => void;
  loginBlocked = false;
  get busy() {
    return this.active.size > 0;
  }
  get activeCount() {
    return this.active.size;
  }

  private readonly maxConcurrency: number;
  private readonly active = new Map<string, ActiveCardRun>();
  private readonly activeWorkDirs = new Set<string>();
  private readonly deferredWorkDirs = new Map<string, string>();
  private stopped = false;
  private saves = Promise.resolve();
  private readonly sessions: CardSessions;

  constructor(
    private readonly api: Pick<BoardApi, 'events' | 'card' | 'project' | 'comment' | 'processing' | 'processingClear'> &
      Partial<Pick<BoardApi, 'appendRunSteps'>>,
    private readonly driver: CliDriver,
    private readonly options: {
      agentId: string;
      agentName: string;
      credentialFile: string;
      cursorFile: string;
      sessionsFile: string;
      recordsDir: string;
      cardId?: string;
      maxConcurrency?: number;
      workspacePreparer?: (options: Parameters<typeof prepareCardWorkspace>[0]) => Promise<PreparedWorkspace>;
      onAuthChanged?: () => void;
      log?: (msg: string) => void;
    },
  ) {
    this.maxConcurrency = parseMaxConcurrency(options.maxConcurrency);
    this.sessions = new CardSessions(options.sessionsFile);
  }

  private log(msg: string) {
    this.options.log?.(`[${this.options.agentName}] ${msg}`);
  }

  async save() {
    const snapshot = structuredClone(this.state);
    this.saves = this.saves.catch(() => {}).then(() => atomicJson(this.options.cursorFile, snapshot));
    await this.saves;
  }

  async init() {
    await this.sessions.init();
    try {
      const parsed = JSON.parse(await readFile(this.options.cursorFile, 'utf8')) as LoopState;
      if (
        parsed.version !== 2 ||
        parsed.agentId !== this.options.agentId ||
        !/^\d+$/.test(parsed.cursor) ||
        !Array.isArray(parsed.jobs)
      ) {
        throw new Error('reset');
      }
      this.state = parsed;
      for (const job of this.state.jobs) {
        if (job.phase === 'running') job.phase = 'recover';
      }
    } catch {
      this.state = { version: 2, agentId: this.options.agentId, cursor: '0', jobs: [] };
      if (!this.options.cardId) {
        let more = true;
        while (more) {
          const page = await this.api.events(this.state.cursor);
          this.state.cursor = page.nextCursor;
          more = page.hasMore;
        }
        this.log(`首次启动，从当前事件游标 ${this.state.cursor} 开始监听`);
      }
    }
    await this.save();
  }

  abortCard(cardId: string, upToSeq?: string) {
    let cancelledQueued = 0;
    for (const job of this.state.jobs) {
      if (job.phase !== 'queued' || job.event.cardId !== cardId) continue;
      if (upToSeq !== undefined && BigInt(job.event.serverSeq) > BigInt(upToSeq)) continue;
      job.phase = 'done';
      cancelledQueued += 1;
    }
    const hasRemainingQueued = this.state.jobs.some(j => j.phase === 'queued' && j.event.cardId === cardId);
    if (!hasRemainingQueued) {
      this.deferredWorkDirs.delete(cardId);
    }
    if (cancelledQueued > 0) {
      this.log(`收到停止指令，取消卡片 ${cardId.slice(0, 8)} 的 ${cancelledQueued} 条排队事件`);
    }
    const activeRun = this.active.get(cardId);
    if (activeRun) {
      this.log(`收到停止指令，中止卡片 ${cardId.slice(0, 8)} 的执行`);
      activeRun.controller.abort();
    }
  }

  private releaseWorkDir(workDirKey: string) {
    this.activeWorkDirs.delete(workDirKey);
    for (const [cardId, blockedDir] of this.deferredWorkDirs) {
      if (blockedDir === workDirKey) {
        this.deferredWorkDirs.delete(cardId);
      }
    }
  }

  private findNextRunnableJob(): Job | undefined {
    for (const job of this.state.jobs) {
      if (job.phase !== 'queued' && job.phase !== 'recover') continue;
      const cardId = job.event.cardId;
      if (this.active.has(cardId)) continue;
      const blockedDir = this.deferredWorkDirs.get(cardId);
      if (blockedDir) {
        if (this.activeWorkDirs.has(blockedDir)) continue;
        this.deferredWorkDirs.delete(cardId);
      }
      return job;
    }
    return undefined;
  }

  private dispatch() {
    while (this.active.size < this.maxConcurrency && !this.stopped && !this.loginBlocked) {
      const nextJob = this.findNextRunnableJob();
      if (!nextJob) break;
      const cardId = nextJob.event.cardId;
      const batch =
        nextJob.phase === 'queued'
          ? this.state.jobs.filter(j => j.phase === 'queued' && j.event.cardId === cardId)
          : [nextJob];
      const run: ActiveCardRun = {
        cardId,
        jobs: batch,
        controller: new AbortController(),
        promise: Promise.resolve(),
      };
      this.active.set(cardId, run);
      run.promise = this.runCard(run);
    }
  }

  private async runCard(run: ActiveCardRun) {
    let deferred = false;
    try {
      const outcome = await this.handle(run, run.controller.signal);
      deferred = outcome === 'deferred';
    } catch (err) {
      this.log(`处理异常：${err instanceof Error ? err.message : String(err)}`);
      for (const j of run.jobs) j.phase = 'done';
      run.jobs.at(-1)!.phase = 'recover';
      await this.save().catch(() => {});
    } finally {
      this.active.delete(run.cardId);
      if (run.workDir) {
        this.releaseWorkDir(run.workDir);
      }
      if (deferred) {
        this.dispatch();
      } else {
        this.onIdle?.();
      }
    }
  }

  async tick(): Promise<boolean> {
    const page = await this.api.events(this.state.cursor);
    for (const ev of page.events) {
      if (this.options.cardId && ev.cardId !== this.options.cardId) continue;
      if (!isTargetedToAgent(ev, this.options.agentId)) continue;
      if (ev.type === 'agent_stop_requested') {
        this.abortCard(ev.cardId, ev.serverSeq);
        continue;
      }
      if (!['card_created', 'comment', 'status_changed'].includes(ev.type)) continue;
      if (this.state.jobs.some(j => j.event.id === ev.id)) continue;
      this.state.jobs.push({ event: ev, phase: 'queued' });
    }
    this.state.cursor = page.nextCursor;
    await this.save();

    this.dispatch();
    return page.hasMore;
  }

  private async handle(run: ActiveCardRun, signal: AbortSignal): Promise<'completed' | 'deferred'> {
    const jobs = run.jobs;
    const firstJob = jobs[0]!;
    const card = await this.api.card(firstJob.event.cardId, {
      includeRevisions: false,
      eventLimit: CARD_FETCH_EVENT_LIMIT,
    });
    if (firstJob.phase === 'recover') {
      await this.api.comment(
        card.id,
        `检测到上次执行意外中断，已保留工作目录文件，未自动重跑。如需继续请直接 @${this.options.agentName}。`,
        firstJob.event.id,
      );
      firstJob.phase = 'done';
      await this.save();
      return 'completed';
    }

    const binding = this.sessions.get(card.id);
    const pendingJobs: Job[] = [];
    for (const j of jobs) {
      if (binding && BigInt(j.event.serverSeq) <= BigInt(binding.lastEventSeq)) {
        j.phase = 'done';
      } else {
        pendingJobs.push(j);
      }
    }
    if (pendingJobs.length === 0) {
      await this.save();
      return 'completed';
    }

    const latestJob = pendingJobs.at(-1)!;
    const coalescedEvents = pendingJobs.map(j => j.event);
    const coalescedEventIds = new Set(coalescedEvents.map(e => e.id));

    const project: Project = await this.api.project(card.projectId);
    const preparer = this.options.workspacePreparer ?? prepareCardWorkspace;
    const workspace = await preparer({
      project,
      cardId: card.id,
      agentId: this.options.agentId,
      driver: this.driver.type,
      credentialFile: this.options.credentialFile,
      runId: latestJob.event.id,
    });

    if (signal.aborted) {
      if (!this.stopped) {
        for (const j of pendingJobs) j.phase = 'done';
        await this.save();
        await this.api.comment(card.id, `已停止本轮执行（工作目录保留：${workspace.workDir}）。`, latestJob.event.id);
      }
      return 'completed';
    }

    const workDirKey = path.resolve(workspace.workDir);
    if (this.activeWorkDirs.has(workDirKey)) {
      this.deferredWorkDirs.set(card.id, workDirKey);
      this.log(`工作目录 ${workspace.workDir} 正被其他卡片占用，卡片 ${card.id.slice(0, 8)} 暂缓排队`);
      return 'deferred';
    }

    this.deferredWorkDirs.delete(card.id);
    this.activeWorkDirs.add(workDirKey);
    run.workDir = workDirKey;

    if (pendingJobs.length > 1) {
      this.log(`合并卡片 ${card.id.slice(0, 8)} 的 ${pendingJobs.length} 条连续排队事件为 1 轮执行`);
    }

    for (const j of pendingJobs) j.phase = 'running';
    await this.save();

    const existingWorktree = findExistingParticipantWorktree(card.participants, workspace, {
      agentId: this.options.agentId,
      agentName: this.options.agentName,
    });
    const reportedWorkDir = existingWorktree?.workDir ?? workspace.workDir;
    const reportedBranch = workspace.branch ?? existingWorktree?.branch ?? undefined;

    const runId = randomUUID();
    let latestActivity = '正在阅读卡片并准备执行…';
    let lastPush = 0;
    const pushActivity = (text: string, force = false) => {
      latestActivity = text.slice(0, 280);
      const now = Date.now();
      if (!force && now - lastPush < 3000) return;
      lastPush = now;
      void this.api
        .processing(card.id, {
          runId,
          eventId: latestJob.event.id,
          activityText: latestActivity,
        })
        .catch(() => {});
    };

    const pendingSteps: CardRunStepInput[] = [];
    let lastStepSignature = '';
    let stepFlushTimer: ReturnType<typeof setTimeout> | undefined;
    let stepFlushes = Promise.resolve();
    const flushSteps = () => {
      if (stepFlushTimer) {
        clearTimeout(stepFlushTimer);
        stepFlushTimer = undefined;
      }
      if (!this.api.appendRunSteps || pendingSteps.length === 0) return stepFlushes;
      const chunks: CardRunStepInput[][] = [];
      while (pendingSteps.length > 0) {
        chunks.push(pendingSteps.splice(0, CARD_RUN_STEP_BATCH_MAX));
      }
      const append = this.api.appendRunSteps.bind(this.api);
      for (const steps of chunks) {
        stepFlushes = stepFlushes
          .catch(() => {})
          .then(() => append(card.id, { runId, eventId: latestJob.event.id, steps }).then(() => undefined));
      }
      return stepFlushes;
    };
    const pushStep = (step: CardRunStepInput) => {
      if (!this.api.appendRunSteps) return;
      const title = step.title.trim().slice(0, 200);
      if (!title) return;
      const detail = step.detail?.trim().slice(0, 400);
      const sig = `${step.kind}|${title}|${detail ?? ''}`;
      if (sig === lastStepSignature) return;
      lastStepSignature = sig;
      pendingSteps.push({
        kind: step.kind,
        title,
        ...(detail ? { detail } : {}),
        at: step.at ?? new Date().toISOString(),
      });
      if (pendingSteps.length >= 8) {
        void flushSteps();
      } else if (!stepFlushTimer) {
        stepFlushTimer = setTimeout(() => {
          void flushSteps();
        }, 500);
      }
    };

    let timer: ReturnType<typeof setInterval> | undefined;
    let clearPayload: ProcessingClearInput = {
      runId,
      eventId: latestJob.event.id,
      outcome: 'failed',
      summary: '执行过程发生异常',
    };
    try {
      await this.api.processing(card.id, {
        runId,
        eventId: latestJob.event.id,
        activityText: latestActivity,
        workDir: reportedWorkDir,
        ...(reportedBranch ? { branch: reportedBranch } : {}),
      });
      timer = setInterval(() => pushActivity(latestActivity, true), 30_000);

      const onSessionStarted = (sessionId: string) =>
        this.sessions.set(card.id, {
          sessionId,
          lastEventId: latestJob.event.id,
          lastEventSeq: latestJob.event.serverSeq,
          workDir: workspace.workDir,
          lastCardVersion: card.version,
          lastAttachmentIds: (card.attachments ?? []).map(a => a.id),
          updatedAt: new Date().toISOString(),
        });

      const reusableBinding = binding && binding.workDir === workspace.workDir ? binding : undefined;
      if (binding && !reusableBinding) {
        this.log(
          `工作目录已变更（${binding.workDir ?? '未记录'} -> ${workspace.workDir}），放弃旧会话并改用完整卡片上下文新建会话`,
        );
      }

      pushStep({
        kind: 'status',
        title: reusableBinding ? '续跑卡片会话' : '开始执行本轮任务',
        detail: reportedBranch ? `${reportedBranch} · ${reportedWorkDir}` : reportedWorkDir,
      });

      const eventAttachments = resolveEventsAttachments(card, coalescedEvents);

      const runOnce = (prev?: SessionBinding) => {
        const prevAttachmentIds = prev?.lastAttachmentIds ? new Set(prev.lastAttachmentIds) : null;
        const addedCardAttachments = prevAttachmentIds
          ? (card.attachments ?? []).filter(a => !prevAttachmentIds.has(a.id))
          : [];
        const addedEventAttachments = prev
          ? card.events
              .filter(e => !coalescedEventIds.has(e.id) && BigInt(e.serverSeq) > BigInt(prev.lastEventSeq))
              .flatMap(e => e.attachments ?? [])
          : [];
        const imagePaths = prev
          ? collectImagePaths([...addedCardAttachments, ...addedEventAttachments, ...eventAttachments])
          : collectImagePaths([...(card.attachments ?? []), ...eventAttachments]);
        return this.driver.run({
          prompt: buildPrompt({
            agentName: this.options.agentName,
            driver: this.driver.type,
            card,
            event: latestJob.event,
            coalescedEvents,
            workspace,
            binding: prev,
            project,
            agentId: this.options.agentId,
          }),
          workDir: workspace.workDir,
          binDir: workspace.binDir,
          signal,
          recordFile: `${this.options.recordsDir}/${this.options.agentId}-${latestJob.event.id}.json`,
          sessionId: prev?.sessionId,
          ...(imagePaths.length > 0 ? { imagePaths } : {}),
          skipPermissions: true,
          onSessionStarted,
          onActivity: text => pushActivity(text),
          onStep: step => pushStep(step),
        });
      };

      let result = await runOnce(reusableBinding);
      if (reusableBinding && result.resumeUnavailable && !signal.aborted) {
        this.log('无法恢复旧会话，改用完整卡片上下文新建会话');
        pushStep({ kind: 'status', title: '旧会话不可恢复，改用完整卡片上下文新建会话' });
        result = await runOnce(undefined);
      }

      this.log(`完成执行 card=${card.id.slice(0, 8)} exit=${result.outerExit} completed=${result.completed}`);

      if (result.authFailure) {
        this.options.onAuthChanged?.();
      }

      if (this.stopped && result.aborted) {
        clearPayload = {
          runId,
          eventId: latestJob.event.id,
          outcome: 'stopped',
          summary: '接入进程退出，本轮执行已中断',
        };
        for (const j of pendingJobs) j.phase = 'done';
        latestJob.phase = 'recover';
        await this.save();
        return 'completed';
      }
      if (result.aborted) {
        clearPayload = { runId, eventId: latestJob.event.id, outcome: 'stopped', summary: '已停止本轮执行' };
        await this.api.comment(card.id, `已停止本轮执行（工作目录保留：${workspace.workDir}）。`, latestJob.event.id);
      } else if (result.authFailure) {
        const msg = (result.authFailure.loginMessage ?? '令牌已过期，请在本机重新登录').slice(0, 280);
        clearPayload = { runId, eventId: latestJob.event.id, outcome: 'failed', summary: msg };
        await this.api.comment(
          card.id,
          `登录状态已失效：${result.authFailure.loginMessage ?? '令牌已过期，请在本机重新登录'}。完成后可再次 @${this.options.agentName} 继续。`,
          latestJob.event.id,
        );
      } else if (result.outerExit !== 0 || !result.completed) {
        const reason = (result.errorMessage ?? `退出码 ${result.outerExit ?? 'signal'}`).slice(0, 280);
        clearPayload = { runId, eventId: latestJob.event.id, outcome: 'failed', summary: reason };
        await this.api.comment(
          card.id,
          `本轮 CLI 执行未正常完成（${result.errorMessage ?? `退出码 ${result.outerExit ?? 'signal'}`}），请检查本机环境后重试。`,
          latestJob.event.id,
        );
      } else {
        clearPayload = { runId, eventId: latestJob.event.id, outcome: 'completed' };
      }
      for (const j of pendingJobs) j.phase = 'done';
      await this.save();
      return 'completed';
    } finally {
      if (timer) clearInterval(timer);
      await flushSteps().catch(() => {});
      await this.api.processingClear(card.id, clearPayload).catch(() => {});
    }
  }

  async stop() {
    this.stopped = true;
    const running = [...this.active.values()];
    for (const run of running) {
      run.controller.abort();
    }
    await Promise.allSettled(running.map(run => run.promise));
    await this.save();
  }
}
