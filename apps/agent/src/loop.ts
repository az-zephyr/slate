import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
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

function formatActorLabel(actorKind: 'human' | 'agent', actorName: string): string {
  if (actorKind === 'human') {
    const trimmed = actorName.trim();
    return !trimmed || trimmed === '我' ? '用户' : trimmed;
  }
  return actorName;
}

function formatAttachmentBullet(a: CardAttachment, indent = ''): string {
  return `${indent}- [${a.kind === 'image' ? '图片' : '文件'}] ${a.filename}（${a.mimeType}，${a.sizeBytes} bytes）-> ${a.localPath}`;
}

function resolveEventAttachments(card: CardDetail, event: CardEvent): CardAttachment[] {
  const hydrated = card.events.find(e => e.id === event.id)?.attachments;
  if (hydrated && hydrated.length > 0) return hydrated;
  return event.attachments ?? [];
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

function formatTriggerEventText(card: CardDetail, ev: CardEvent, indent = ''): string {
  const atts = resolveEventAttachments(card, ev);
  const attLines = atts.map(a => formatAttachmentBullet(a, indent));

  if (ev.type === 'comment') {
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
    const head = text || (attLines.length > 0 ? '发送了以下附件：' : '发表了评论');
    return [head, ...attLines].join('\n');
  }

  if (ev.type === 'status_changed') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const toStatus = typeof ev.data.toStatus === 'string' ? ev.data.toStatus : card.status;
    if (toStatus === 'doing') {
      const base = '用户已将此任务移入「进行中」并指派给你开始执行';
      return note ? `${base}：${note}` : `${base}。`;
    }
    return `用户将卡片状态调整为 ${toStatus}${note ? `：${note}` : '。'}`;
  }

  if (ev.type === 'card_created') {
    return '用户新建了任务卡片并指派给你开始执行。';
  }

  return `${formatActorLabel(ev.actorKind, ev.actorName)} 触发了事件（${ev.type}）。`;
}

function formatTriggerSection(card: CardDetail, triggerEvents: CardEvent[]): string {
  if (triggerEvents.length === 1) {
    return formatTriggerEventText(card, triggerEvents[0]!);
  }
  const items = triggerEvents.map((ev, idx) => {
    const body = formatTriggerEventText(card, ev, '   ');
    const [firstLine, ...rest] = body.split('\n');
    return [`${idx + 1}. ${firstLine}`, ...rest.map(l => (l.startsWith('   ') ? l : `   ${l}`))].join('\n');
  });
  return [`连续发来 ${triggerEvents.length} 条消息，请一并处理：`, '', ...items].join('\n');
}

function formatTimelineEvent(ev: CardEvent, cardAttachmentsById: Map<string, CardAttachment>): string {
  const actor = formatActorLabel(ev.actorKind, ev.actorName);

  if (ev.type === 'comment') {
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
    const attLines = (ev.attachments ?? []).map(a => formatAttachmentBullet(a, '  '));
    if (text) {
      const firstLine = `- ${actor}：${text.replace(/\n+/g, '\n  ')}`;
      return [firstLine, ...attLines].join('\n');
    }
    return [`- ${actor} 发送了附件：`, ...attLines].join('\n');
  }

  if (ev.type === 'card_updated') {
    const summary =
      typeof ev.data.summary === 'string' && ev.data.summary.trim() ? ev.data.summary.trim() : '更新了卡片';
    if (ev.data.attachmentAction === 'added' && typeof ev.data.attachmentId === 'string') {
      const att = cardAttachmentsById.get(ev.data.attachmentId);
      return att ? `- ${actor} ${summary} -> ${att.localPath}` : `- ${actor} ${summary}`;
    }
    const fields = Array.isArray(ev.data.changedFields)
      ? ev.data.changedFields.filter((f): f is string => typeof f === 'string' && f !== 'attachments')
      : [];
    const meta: string[] = [];
    if (fields.length > 0) meta.push(fields.join(', '));
    if (typeof ev.data.version === 'number') meta.push(`v${ev.data.version}`);
    return meta.length > 0 ? `- ${actor} ${summary}（${meta.join(' · ')}）` : `- ${actor} ${summary}`;
  }

  if (ev.type === 'status_changed') {
    const from = typeof ev.data.fromStatus === 'string' ? ev.data.fromStatus : '';
    const to = typeof ev.data.toStatus === 'string' ? ev.data.toStatus : '';
    const note = typeof ev.data.note === 'string' && ev.data.note.trim() ? `：${ev.data.note.trim()}` : '';
    const transition = from && to ? `将状态从 ${from} 改为 ${to}` : `变更了状态（${to || '未知'}）`;
    return `- ${actor} ${transition}${note}`;
  }

  if (ev.type === 'output_added') {
    const output =
      ev.data.output && typeof ev.data.output === 'object' ? (ev.data.output as Partial<CardOutput>) : null;
    const label = output?.label ?? '产出';
    const summary = output?.summary ? `（${output.summary}）` : '';
    const target = output?.attachment?.localPath ?? output?.path ?? output?.branch ?? output?.url ?? '';
    return `- ${actor} 添加了产出「${label}」${summary}${target ? ` -> ${target}` : ''}`;
  }

  if (ev.type === 'card_created') {
    return `- ${actor} 创建了卡片`;
  }

  if (ev.type === 'agent_stop_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    return `- ${actor} 请求停止 ${target}`;
  }

  return `- ${actor}（${ev.type}）`;
}

function formatOutputBullet(o: CardOutput): string {
  const target = o.attachment?.localPath ?? o.path ?? o.url ?? '';
  const extras: string[] = [];
  if (o.branch) extras.push(`branch=${o.branch}`);
  if (o.actorName) extras.push(`by ${formatActorLabel(o.actorKind, o.actorName)}`);
  const meta = extras.length > 0 ? `（${extras.join('，')}）` : '';
  const summary = o.summary ? ` — ${o.summary}` : '';
  return `- ${o.label}${meta}${summary}${target ? ` -> ${target}` : ''}`;
}

function formatDecisionBullet(d: CardDecision): string {
  const opts = d.options.length > 0 ? `（选项：${d.options.map(o => `${o.id}:${o.label}`).join(' / ')}）` : '';
  const ctx = d.context ? `\n  背景：${d.context}` : '';
  return `- [${d.id}] ${d.question}${opts}${ctx}`;
}

function formatChildBullet(c: CardSummary): string {
  const extra: string[] = [`${c.checklistDone}/${c.checklistTotal}`];
  if (c.pendingDecisionCount > 0) extra.push(`待确认 ${c.pendingDecisionCount}`);
  extra.push(`id=${c.id}`);
  return `- [${c.status}] ${c.title}（${extra.join('，')}）`;
}

function formatSiblingBullet(p: CardParticipant): string {
  const details: string[] = [p.driver, p.state];
  if (p.workDir) details.push(`目录 ${p.workDir}`);
  if (p.branch) details.push(`分支 ${p.branch}`);
  if (p.activityText) details.push(p.activityText);
  return `- ${p.agentName}（${details.join('，')}）`;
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
  const existingWorktree = findExistingParticipantWorktree(card.participants, workspace, { agentId, agentName });
  const cardAttachmentsById = new Map((card.attachments ?? []).map(a => [a.id, a]));
  const triggerBlock = formatTriggerSection(card, triggerEvents);

  if (binding) {
    const lastSeq = BigInt(binding.lastEventSeq);
    const sinceLastEvents = card.events.filter(e => BigInt(e.serverSeq) > lastSeq);
    const eventsGap = Boolean(
      card.eventsTruncated && (card.events.length === 0 || BigInt(card.events[0]!.serverSeq) > lastSeq + 1n),
    );
    const addedEvents = sinceLastEvents.filter(e => !triggerEventIds.has(e.id));

    const metaLines = [
      `卡片状态：${card.status} · v${card.version} · cardId=${card.id}（需核对最新内容可运行 \`slate read --events 0\`）`,
    ];
    if (existingWorktree) {
      metaLines.push(
        `你此前已为本卡创建过独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}），如需继续改代码请直接在该目录中操作。`,
      );
    }

    const sections: string[] = [triggerBlock, `---\n${metaLines.join('\n')}`];
    if (eventsGap) {
      sections.push(`更早动态已省略，需要时可运行 \`slate events ${binding.lastEventSeq} 50\` 补齐。`);
    }
    if (addedEvents.length > 0) {
      sections.push(`## 期间动态\n${addedEvents.map(ev => formatTimelineEvent(ev, cardAttachmentsById)).join('\n')}`);
    }
    return sections.join('\n\n');
  }

  const selfParticipant = findSelfParticipant(card.participants, agentId, agentName);
  const siblings = card.participants.filter(p => p !== selfParticipant);

  const projectRoot =
    workspace.projectRoot !== undefined
      ? workspace.projectRoot
      : project?.rootPath?.trim()
        ? resolveUserPath(project.rootPath)
        : null;
  const gitAvailable = Boolean(workspace.gitAvailable);

  const cardMetaLines = [
    `- 标题：${card.title}`,
    `- 状态：${card.status} | 优先级：${card.priority} | 版本：v${card.version} | ID：${card.id}`,
  ];
  if (card.tags.length > 0) cardMetaLines.push(`- 标签：${card.tags.map(t => `#${t}`).join(' ')}`);
  if (card.parentId) cardMetaLines.push(`- 父卡片：${card.parentId}`);
  if (card.defaultAgentId) cardMetaLines.push(`- 默认负责 Agent：${card.defaultAgentId}`);

  const sections: string[] = [triggerBlock, `---\n## 卡片信息\n${cardMetaLines.join('\n')}`];

  if (card.body.trim()) {
    sections.push(`## 任务正文\n${card.body.trim()}`);
  }

  if (card.checklist.length > 0) {
    const checklistLines = card.checklist.map(item => `- [${item.done ? 'x' : ' '}] [${item.id}] ${item.text}`);
    sections.push(`## 任务清单\n${checklistLines.join('\n')}`);
  }

  if (card.attachments && card.attachments.length > 0) {
    sections.push(`## 卡片附件\n${card.attachments.map(a => formatAttachmentBullet(a)).join('\n')}`);
  }

  if (card.outputs.length > 0) {
    sections.push(`## 已有产出\n${card.outputs.map(formatOutputBullet).join('\n')}`);
  }

  const pendingDecisions = card.decisions.filter(d => d.status === 'pending');
  if (pendingDecisions.length > 0) {
    sections.push(`## 待确认决策\n${pendingDecisions.map(formatDecisionBullet).join('\n')}`);
  }

  if (card.children.length > 0) {
    const visibleChildren = card.children.slice(0, MAX_INLINE_CHILDREN);
    const childrenHeading =
      card.children.length > visibleChildren.length
        ? `## 子卡片（共 ${card.children.length} 张，仅展示前 ${visibleChildren.length} 张；更多请运行 \`slate list --parent ${card.id}\`）`
        : '## 子卡片';
    sections.push(`${childrenHeading}\n${visibleChildren.map(formatChildBullet).join('\n')}`);
  }

  const historyEvents = card.events.filter(e => !triggerEventIds.has(e.id));
  let visibleHistory = historyEvents;
  let eventsTruncated = Boolean(card.eventsTruncated);
  if (historyEvents.length > MAX_INITIAL_HISTORY_EVENTS) {
    visibleHistory = historyEvents.slice(-MAX_INITIAL_HISTORY_EVENTS);
    eventsTruncated = true;
  }
  if (visibleHistory.length > 0 || eventsTruncated) {
    const totalCount = card.totalEventCount ?? card.events.length;
    const historyHeading = eventsTruncated
      ? `## 最近动态（共 ${totalCount} 条，仅展示最近 ${visibleHistory.length} 条；更早历史请运行 \`slate events\`）`
      : '## 最近动态';
    const historyBody = visibleHistory.map(ev => formatTimelineEvent(ev, cardAttachmentsById)).join('\n');
    sections.push(historyBody ? `${historyHeading}\n${historyBody}` : historyHeading);
  }

  const envLines = [
    `- 协作者：${agentName}（${driver}）`,
    `- 协作规范：${workspace.skillPath}（通过 PATH 上的 \`slate\` CLI 读写卡片；审计历史 revisions 默认省略）`,
    `- 工作目录：${workspace.workDir}${workspace.branch ? `（Git 分支：${workspace.branch}）` : ''}`,
  ];
  if (projectRoot && path.resolve(workspace.workDir) !== path.resolve(projectRoot)) {
    envLines.push(`- 项目原目录（只读查阅/参考）：${projectRoot}`);
  }
  if (existingWorktree) {
    envLines.push(
      `- 你此前已为本卡创建过独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}），如需继续改代码请直接在该目录中操作。`,
    );
  } else if (gitAvailable && !workspace.branch && project?.parallelMode !== 'shared') {
    envLines.push(
      '- 非改代码任务请直接只读查阅项目目录并在专属目录完成；如需修改代码仓库并跑测试，可运行 slate worktree 申请独立 Git 分支与隔离目录。',
    );
  }
  if (siblings.length > 0) {
    envLines.push(
      `- 同卡协作者（仅只读查看对方目录/分支，勿直接修改对方工作区）：\n${siblings.map(s => `  ${formatSiblingBullet(s)}`).join('\n')}`,
    );
  }
  sections.push(`## 协作环境\n${envLines.join('\n')}`);

  return sections.join('\n\n');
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

  private pruneDoneJobs() {
    const cursor = BigInt(this.state.cursor);
    this.state.jobs = this.state.jobs.filter(job => job.phase !== 'done' || BigInt(job.event.serverSeq) > cursor);
  }

  async save() {
    this.pruneDoneJobs();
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

      const runOnce = (prev?: SessionBinding) =>
        this.driver.run({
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
          skipPermissions: true,
          onSessionStarted,
          onActivity: text => pushActivity(text),
          onStep: step => pushStep(step),
        });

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
