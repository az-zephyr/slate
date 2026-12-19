import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CARD_RUN_STEP_BATCH_MAX,
  type CardEvent,
  type CardRunStepInput,
  type ProcessingClearInput,
  type Project,
} from '@slate/contracts';
import { type BoardApi, BoardApiError } from './api.js';
import type { CliDriver } from './drivers/index.js';
import { atomicJson } from './local.js';
import { buildPrompt, findExistingParticipantWorktree } from './prompt.js';
import { CardSessions, type SessionBinding } from './sessions.js';
import { type PreparedWorkspace, prepareCardWorkspace } from './workspace.js';

const DEFAULT_MAX_CONCURRENCY = 5;
const MAX_ALLOWED_CONCURRENCY = 16;
export const CARD_FETCH_EVENT_LIMIT = 50;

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
  if (event.actorKind === 'agent' && event.actorId === agentId) return false;
  const targets = Array.isArray(event.data.targetActorIds) ? (event.data.targetActorIds as string[]) : [];
  return targets.includes(agentId);
}

function isTerminalCardError(err: unknown): boolean {
  if (err instanceof BoardApiError) {
    return err.status === 404 || err.status === 403;
  }
  return err instanceof Error && /^看板 API (404|403):/.test(err.message);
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
    this.sessions = new CardSessions(options.sessionsFile, msg => this.log(msg));
  }

  setAgentName(name: string) {
    const trimmed = name.trim();
    if (trimmed && trimmed !== this.options.agentName) {
      this.options.agentName = trimmed;
    }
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
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        this.log(
          `事件游标文件（${this.options.cursorFile}）损坏或不兼容，已重置监听状态：${err instanceof Error ? err.message : String(err)}`,
        );
      }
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
      const batch = this.state.jobs.filter(j => j.phase === nextJob.phase && j.event.cardId === cardId);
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
      if (isTerminalCardError(err)) {
        this.log(
          `卡片 ${run.cardId.slice(0, 8)} 已不存在或无权访问，放弃本轮排队任务：${err instanceof Error ? err.message : String(err)}`,
        );
        for (const j of run.jobs) j.phase = 'done';
        for (const j of this.state.jobs) {
          if (j.event.cardId === run.cardId) j.phase = 'done';
        }
        this.deferredWorkDirs.delete(run.cardId);
      } else {
        this.log(`处理异常：${err instanceof Error ? err.message : String(err)}`);
        for (const j of run.jobs) j.phase = 'done';
        run.jobs.at(-1)!.phase = 'recover';
      }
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
      if (
        ![
          'card_created',
          'comment',
          'status_changed',
          'agent_retry_requested',
          'card_clarify_requested',
          'decision_resolved',
        ].includes(ev.type)
      ) {
        continue;
      }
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
      const latestRecoverJob = jobs.at(-1)!;
      const summary = '上次执行意外中断，未自动重跑';
      await this.api.comment(
        card.id,
        `检测到上次执行意外中断，已保留工作目录文件，未自动重跑。如需继续请直接 @${this.options.agentName}。`,
        latestRecoverJob.event.id,
      );
      await this.api
        .processingClear(card.id, {
          eventId: latestRecoverJob.event.id,
          outcome: 'stopped',
          summary,
        })
        .catch(err => {
          this.log(`清理中断恢复状态失败：${err instanceof Error ? err.message : String(err)}`);
        });
      for (const j of jobs) j.phase = 'done';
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
    let workspace: PreparedWorkspace;
    try {
      workspace = await preparer({
        project,
        cardId: card.id,
        agentId: this.options.agentId,
        driver: this.driver.type,
        credentialFile: this.options.credentialFile,
        runId: latestJob.event.id,
      });
    } catch (err) {
      const reason = (err instanceof Error ? err.message : String(err)).trim().slice(0, 280) || '准备执行工作区失败';
      this.log(`准备工作区失败 card=${card.id.slice(0, 8)}：${reason}`);
      await this.api
        .comment(card.id, `准备工作区失败（${reason}），请检查项目目录与 Git 状态后重试。`, latestJob.event.id)
        .catch(e => this.log(`写入工作区失败评论异常：${e instanceof Error ? e.message : String(e)}`));
      await this.api
        .processingClear(card.id, { eventId: latestJob.event.id, outcome: 'failed', summary: reason })
        .catch(e => this.log(`清理失败状态异常：${e instanceof Error ? e.message : String(e)}`));
      for (const j of pendingJobs) j.phase = 'done';
      await this.save();
      return 'completed';
    }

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

    const existingWorktree = findExistingParticipantWorktree(card.participants, workspace);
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
      await flushSteps().catch(err => {
        this.log(`上报执行步骤失败：${err instanceof Error ? err.message : String(err)}`);
      });
      await this.api.processingClear(card.id, clearPayload).catch(err => {
        this.log(`上报卡片执行终态失败：${err instanceof Error ? err.message : String(err)}`);
      });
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
