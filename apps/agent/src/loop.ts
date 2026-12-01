import { readFile } from 'node:fs/promises';
import type { CardDetail, CardEvent, DriverType, Project } from '@slate/contracts';
import type { BoardApi } from './api.js';
import type { CliDriver } from './drivers/index.js';
import { atomicJson } from './local.js';
import { CardSessions, type SessionBinding } from './sessions.js';
import { type PreparedWorkspace, prepareCardWorkspace } from './workspace.js';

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

export function buildPrompt(options: {
  agentName: string;
  driver: DriverType;
  card: CardDetail;
  event: CardEvent;
  workspace: PreparedWorkspace;
  binding?: SessionBinding;
}) {
  const { agentName, driver, card, event, workspace, binding } = options;
  const siblings = card.participants
    .filter(p => p.agentName !== agentName)
    .map(p => ({
      name: p.agentName,
      driver: p.driver,
      state: p.state,
      workDir: p.workDir,
      branch: p.branch,
      activityText: p.activityText,
    }));

  const commonHeader = [
    `你是 Slate 看板协作者「${agentName}」（驱动：${driver}）。`,
    `请阅读并遵循协作说明：${workspace.skillPath}，使用 PATH 上的 \`slate\` CLI 直接编辑卡片正文/清单、切换状态、挂载产出和发表评论。`,
    `你的当前专属工作目录：${workspace.workDir}${workspace.branch ? `（Git 分支：${workspace.branch}）` : ''}。`,
    ...(siblings.length
      ? [`同卡并行/历史协作者（你可以只读查看对方目录或分支，不要直接修改对方工作区）：${JSON.stringify(siblings)}`]
      : []),
  ];

  if (binding) {
    const lastSeq = BigInt(binding.lastEventSeq);
    const addedEvents = card.events.filter(e => e.id !== event.id && BigInt(e.serverSeq) > lastSeq);
    return [
      ...commonHeader,
      '这是同一张卡片的继续；如记忆与当前卡片正文/状态不一致，以以下最新卡片数据为准。',
      `本次触发事件：${JSON.stringify(event)}`,
      `卡片最新内容：${JSON.stringify({
        id: card.id,
        title: card.title,
        status: card.status,
        priority: card.priority,
        tags: card.tags,
        body: card.body,
        checklist: card.checklist,
        outputs: card.outputs,
        version: card.version,
      })}`,
      `自上次以来的新增活动：${JSON.stringify(addedEvents)}`,
    ].join('\n');
  }

  return [
    ...commonHeader,
    `当前完整卡片数据（JSON）：${JSON.stringify(card)}`,
    `本次触发事件（JSON）：${JSON.stringify(event)}`,
  ].join('\n');
}

export class AgentLoop {
  state!: LoopState;
  onIdle?: () => void;
  loginBlocked = false;
  get busy() {
    return !!this.active;
  }

  private active?: { job: Job; controller: AbortController; promise: Promise<void> };
  private stopped = false;
  private saves = Promise.resolve();
  private readonly sessions: CardSessions;

  constructor(
    private readonly api: Pick<BoardApi, 'events' | 'card' | 'project' | 'comment' | 'processing' | 'processingClear'>,
    private readonly driver: CliDriver,
    private readonly options: {
      agentId: string;
      agentName: string;
      credentialFile: string;
      cursorFile: string;
      sessionsFile: string;
      recordsDir: string;
      cardId?: string;
      workspacePreparer?: typeof prepareCardWorkspace;
      onAuthChanged?: () => void;
      log?: (msg: string) => void;
    },
  ) {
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

  abortCard(cardId: string) {
    if (this.active && this.active.job.event.cardId === cardId) {
      this.log(`收到停止指令，中止卡片 ${cardId.slice(0, 8)} 的执行`);
      this.active.controller.abort();
    }
  }

  async tick(): Promise<boolean> {
    const page = await this.api.events(this.state.cursor);
    for (const ev of page.events) {
      if (this.options.cardId && ev.cardId !== this.options.cardId) continue;
      if (!isTargetedToAgent(ev, this.options.agentId)) continue;
      if (ev.type === 'agent_stop_requested') {
        this.abortCard(ev.cardId);
        continue;
      }
      if (!['card_created', 'comment'].includes(ev.type)) continue;
      if (this.state.jobs.some(j => j.event.id === ev.id)) continue;
      this.state.jobs.push({ event: ev, phase: 'queued' });
    }
    this.state.cursor = page.nextCursor;
    await this.save();

    if (!this.active && !this.stopped && !this.loginBlocked) {
      const job = this.state.jobs.find(j => j.phase === 'queued' || j.phase === 'recover');
      if (job) {
        const controller = new AbortController();
        const promise = this.handle(job, controller.signal)
          .catch(err => {
            this.log(`处理异常：${err instanceof Error ? err.message : String(err)}`);
            job.phase = 'recover';
          })
          .finally(() => {
            this.active = undefined;
            this.onIdle?.();
          });
        this.active = { job, controller, promise };
      }
    }
    return page.hasMore;
  }

  private async handle(job: Job, signal: AbortSignal) {
    const card = await this.api.card(job.event.cardId);
    if (job.phase === 'recover') {
      await this.api.comment(
        card.id,
        `检测到上次执行意外中断，已保留工作目录文件，未自动重跑。如需继续请直接 @${this.options.agentName}。`,
        job.event.id,
      );
      job.phase = 'done';
      await this.save();
      return;
    }

    const binding = this.sessions.get(card.id);
    if (binding && BigInt(job.event.serverSeq) <= BigInt(binding.lastEventSeq)) {
      job.phase = 'done';
      await this.save();
      return;
    }

    job.phase = 'running';
    await this.save();

    const project: Project = await this.api.project(card.projectId);
    const preparer = this.options.workspacePreparer ?? prepareCardWorkspace;
    const workspace = await preparer({
      project,
      cardId: card.id,
      agentId: this.options.agentId,
      driver: this.driver.type,
      credentialFile: this.options.credentialFile,
      runId: job.event.id,
    });

    let latestActivity = '正在阅读卡片并准备执行…';
    let lastPush = 0;
    const pushActivity = (text: string, force = false) => {
      latestActivity = text.slice(0, 280);
      const now = Date.now();
      if (!force && now - lastPush < 3000) return;
      lastPush = now;
      void this.api
        .processing(card.id, {
          eventId: job.event.id,
          activityText: latestActivity,
          workDir: workspace.workDir,
          ...(workspace.branch ? { branch: workspace.branch } : {}),
        })
        .catch(() => {});
    };

    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      await this.api.processing(card.id, {
        eventId: job.event.id,
        activityText: latestActivity,
        workDir: workspace.workDir,
        ...(workspace.branch ? { branch: workspace.branch } : {}),
      });
      timer = setInterval(() => pushActivity(latestActivity, true), 30_000);

      const onSessionStarted = (sessionId: string) =>
        this.sessions.set(card.id, {
          sessionId,
          lastEventId: job.event.id,
          lastEventSeq: job.event.serverSeq,
          updatedAt: new Date().toISOString(),
        });

      const runOnce = (prev?: SessionBinding) =>
        this.driver.run({
          prompt: buildPrompt({
            agentName: this.options.agentName,
            driver: this.driver.type,
            card,
            event: job.event,
            workspace,
            binding: prev,
          }),
          workDir: workspace.workDir,
          binDir: workspace.binDir,
          signal,
          recordFile: `${this.options.recordsDir}/${this.options.agentId}-${job.event.id}.json`,
          sessionId: prev?.sessionId,
          skipPermissions: true,
          onSessionStarted,
          onActivity: text => pushActivity(text),
        });

      let result = await runOnce(binding);
      if (binding && result.resumeUnavailable && !signal.aborted) {
        this.log('无法恢复旧会话，改用完整卡片上下文新建会话');
        result = await runOnce(undefined);
      }

      this.log(`完成执行 card=${card.id.slice(0, 8)} exit=${result.outerExit} completed=${result.completed}`);

      if (result.authFailure) {
        this.options.onAuthChanged?.();
      }

      if (this.stopped && result.aborted) {
        job.phase = 'recover';
        await this.save();
        return;
      }
      if (result.aborted) {
        await this.api.comment(card.id, `已停止本轮执行（工作目录保留：${workspace.workDir}）。`, job.event.id);
      } else if (result.authFailure) {
        await this.api.comment(
          card.id,
          `登录状态已失效：${result.authFailure.loginMessage ?? '令牌已过期，请在本机重新登录'}。完成后可再次 @${this.options.agentName} 继续。`,
          job.event.id,
        );
      } else if (result.outerExit !== 0 || !result.completed) {
        await this.api.comment(
          card.id,
          `本轮 CLI 执行未正常完成（${result.errorMessage ?? `退出码 ${result.outerExit ?? 'signal'}`}），请检查本机环境后重试。`,
          job.event.id,
        );
      }
      job.phase = 'done';
      await this.save();
    } finally {
      if (timer) clearInterval(timer);
      await this.api.processingClear(card.id).catch(() => {});
    }
  }

  async stop() {
    this.stopped = true;
    this.active?.controller.abort();
    await this.active?.promise;
    await this.save();
  }
}
