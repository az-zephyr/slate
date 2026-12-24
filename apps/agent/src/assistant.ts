import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { AgentConfig, ClaimedAssistantRunPayload } from '@slate/contracts';
import { type BoardApi, isCredentialInvalidError } from './api.js';
import { extractVisibleStreamState, parseAssistantOutput } from './assistant/parser.js';
import { buildAssistantPrompt } from './assistant/prompt.js';
import type { CliDriver } from './drivers/index.js';
import { local, resolveUserPath } from './local.js';
import { prepareAssistantReadOnlyCli } from './workspace.js';

export { extractVisibleStreamState, parseAssistantOutput } from './assistant/parser.js';
export { ASSISTANT_INLINE_CARD_LIMIT, buildAssistantPrompt } from './assistant/prompt.js';

export class AssistantRunner {
  private active?: { runId: string; controller: AbortController };
  private drainPromise?: Promise<void>;
  private dirty = false;
  private stopped = false;

  constructor(
    private readonly api: Pick<BoardApi, 'claimAssistantRun' | 'reportAssistantRunProgress'> &
      Partial<Pick<BoardApi, 'streamAssistantRun'>>,
    private readonly driver: CliDriver,
    private readonly options: {
      agentId: string;
      agentName: string;
      getAgentName?: () => string;
      getAgentConfig?: () => AgentConfig;
      recordsDir: string;
      credentialFile?: string;
      cliPreparer?: typeof prepareAssistantReadOnlyCli;
      onAuthChanged?: () => void;
      onCredentialInvalid?: () => void;
      log?: (msg: string) => void;
    },
  ) {}

  private get currentAgentName() {
    return this.options.getAgentName?.() ?? this.options.agentName;
  }

  private log(msg: string) {
    this.options.log?.(`[${this.currentAgentName}] ${msg}`);
  }

  trigger() {
    if (this.stopped) return;
    this.dirty = true;
    if (this.drainPromise) return;
    const loop = this.drain().finally(() => {
      if (this.drainPromise === loop) {
        this.drainPromise = undefined;
      }
      if (this.dirty && !this.stopped) {
        this.trigger();
      }
    });
    this.drainPromise = loop;
  }

  abortRun(runId: string) {
    if (this.active && this.active.runId === runId) {
      this.log(`收到取消指令，中止助手任务 ${runId.slice(0, 8)}`);
      this.active.controller.abort();
    }
  }

  private async reportTerminal(runId: string, body: Parameters<BoardApi['reportAssistantRunProgress']>[1]) {
    try {
      await this.api.reportAssistantRunProgress(runId, body);
    } catch (err) {
      this.log(`上报助手终态（${body.status}）失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async drain() {
    while (this.dirty && !this.stopped) {
      this.dirty = false;
      let claimed: ClaimedAssistantRunPayload | null = null;
      try {
        const res = await this.api.claimAssistantRun();
        claimed = res.claimed;
      } catch (err) {
        if (isCredentialInvalidError(err)) {
          this.options.onCredentialInvalid?.();
          return;
        }
        this.log(`拉取助手任务失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!claimed) return;

      if (this.stopped) {
        await this.reportTerminal(claimed.run.id, { status: 'cancelled', activityText: '已取消' });
        return;
      }

      const controller = new AbortController();
      this.active = { runId: claimed.run.id, controller };
      try {
        await this.execute(claimed, controller.signal);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.log(`助手任务执行异常：${message}`);
        await this.reportTerminal(
          claimed.run.id,
          controller.signal.aborted
            ? { status: 'cancelled', activityText: '已取消' }
            : {
                status: 'failed',
                activityText: '执行异常',
                errorMessage: message.trim().slice(0, 1000) || '助手任务执行发生未预期异常',
              },
        );
      } finally {
        if (this.active?.runId === claimed.run.id) {
          this.active = undefined;
        }
      }
      this.dirty = true;
    }
  }

  private async execute(payload: ClaimedAssistantRunPayload, signal: AbortSignal) {
    const { run, project } = payload;
    this.log(`开始处理项目助手任务 ${run.id.slice(0, 8)} (${run.kind})`);

    // Use read-only workspace when requested and valid; otherwise isolated empty dir.
    // When credentialFile is configured, expose a read-only `slate` CLI (list/read/events/agents only).
    const fallbackDir = path.join(local, 'assistant-sandbox', project.id);
    const attachmentsRootDir = path.join(fallbackDir, 'attachments');
    const emptyBinDir = path.join(local, 'assistant-empty-bin');
    await Promise.all([
      mkdir(attachmentsRootDir, { recursive: true, mode: 0o700 }),
      mkdir(emptyBinDir, { recursive: true, mode: 0o700 }),
    ]);

    let binDir = emptyBinDir;
    let hasReadOnlyCli = false;
    if (this.options.credentialFile) {
      const cliPreparer = this.options.cliPreparer ?? prepareAssistantReadOnlyCli;
      const prepared = await cliPreparer({
        projectId: project.id,
        agentId: this.options.agentId,
        credentialFile: this.options.credentialFile,
        runId: run.id,
      });
      binDir = prepared.binDir;
      hasReadOnlyCli = true;
    }

    const resolvedRoot = project.rootPath?.trim() ? resolveUserPath(project.rootPath) : '';
    if (run.options.readWorkspace && resolvedRoot && !existsSync(resolvedRoot)) {
      const errorMessage = `项目目录不存在或无法访问（${resolvedRoot}），请检查项目目录配置后重试`;
      this.log(errorMessage);
      await this.reportTerminal(run.id, {
        status: 'failed',
        activityText: '项目目录不可访问',
        errorMessage,
      });
      return;
    }
    const workDir = run.options.readWorkspace && resolvedRoot ? resolvedRoot : fallbackDir;

    // Stage read-only copies into an isolated run-scoped directory under .local/assistant-sandbox
    // so sandboxed CLIs can inspect attachments without polluting the real workspace (via --add-dir when needed).
    const rawAttachments = payload.attachments ?? [];
    let stagedDir: string | null = null;
    let streamTimer: ReturnType<typeof setTimeout> | undefined;
    let res: Awaited<ReturnType<CliDriver['run']>>;

    try {
      let effectiveAttachments = rawAttachments;
      if (rawAttachments.some(att => Boolean(att.localPath) && existsSync(att.localPath))) {
        const targetDir = path.join(attachmentsRootDir, run.id);
        stagedDir = targetDir;
        await mkdir(targetDir, { recursive: true, mode: 0o700 });
        effectiveAttachments = await Promise.all(
          rawAttachments.map(async (att, idx) => {
            if (!att.localPath || !existsSync(att.localPath)) return att;
            const safeName = `${idx + 1}-${att.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
            const stagedPath = path.join(targetDir, safeName);
            try {
              await copyFile(att.localPath, stagedPath);
              return { ...att, localPath: stagedPath };
            } catch (err) {
              throw new Error(`无法暂存附件「${att.filename}」：${err instanceof Error ? err.message : String(err)}`);
            }
          }),
        );
      }

      if (signal.aborted) {
        await this.reportTerminal(run.id, { status: 'cancelled', activityText: '已取消' });
        return;
      }

      // Always pass the stable project-level attachments root when running in the real workspace
      // so resumed sessions keep identical --add-dir flags across turns with/without attachments.
      const addDirs = workDir !== fallbackDir ? [attachmentsRootDir] : [];
      const recordFile = path.join(this.options.recordsDir, `assistant-${run.id}.json`);

      let lastPush = 0;
      const pushActivity = (text: string) => {
        const now = Date.now();
        if (now - lastPush < 2000) return;
        lastPush = now;
        void this.api
          .reportAssistantRunProgress(run.id, {
            status: 'running',
            activityText: text.slice(0, 280),
          })
          .catch(() => {});
      };

      let lastStreamPush = 0;
      let lastStreamPayload = '';
      let lastStreamStage: 'streaming' | 'structuring' | null = null;
      let pendingStream: { text: string; stage: 'streaming' | 'structuring'; activityText?: string } | null = null;

      const flushStream = () => {
        streamTimer = undefined;
        if (!pendingStream || !this.api.streamAssistantRun || signal.aborted) return;
        const next = pendingStream;
        pendingStream = null;
        const key = `${next.stage}:${next.text}`;
        if (key === lastStreamPayload) return;
        lastStreamPayload = key;
        lastStreamPush = Date.now();
        void this.api.streamAssistantRun(run.id, next).catch(() => {});
      };

      const pushDelta = (rawAccumulated: string) => {
        if (!this.api.streamAssistantRun || signal.aborted) return;
        const visible = extractVisibleStreamState(rawAccumulated);
        const activityText =
          visible.stage === 'structuring'
            ? run.kind === 'card_draft'
              ? '正在组装可编辑草稿与任务清单…'
              : '正在整理卡片引用与待确认提案…'
            : undefined;
        pendingStream = {
          text: visible.text,
          stage: visible.stage,
          ...(activityText ? { activityText } : {}),
        };
        const stageChanged = visible.stage !== lastStreamStage;
        lastStreamStage = visible.stage;
        const elapsed = Date.now() - lastStreamPush;
        if (stageChanged || elapsed >= 120) {
          if (streamTimer) clearTimeout(streamTimer);
          flushStream();
        } else if (!streamTimer) {
          streamTimer = setTimeout(flushStream, 120 - elapsed);
        }
      };

      const runOnce = (sessionId?: string) =>
        this.driver.run({
          prompt: buildAssistantPrompt(payload, this.currentAgentName, this.driver.type, effectiveAttachments, {
            hasReadOnlyCli,
            isResume: Boolean(sessionId),
          }),
          workDir,
          binDir,
          signal,
          recordFile,
          sessionId,
          config: this.options.getAgentConfig?.(),
          ...(addDirs.length > 0 ? { addDirs } : {}),
          skipPermissions: true,
          streamPartial: true,
          onSessionStarted: async sid => {
            await this.api.reportAssistantRunProgress(run.id, { status: 'running', sessionId: sid }).catch(() => {});
          },
          onActivity: pushActivity,
          onDelta: pushDelta,
        });

      res = await runOnce(run.sessionId ?? undefined);
      if (run.sessionId && res.resumeUnavailable && !signal.aborted) {
        res = await runOnce(undefined);
      }
    } finally {
      if (streamTimer) clearTimeout(streamTimer);
      if (stagedDir) await rm(stagedDir, { recursive: true, force: true }).catch(() => {});
    }

    if (res.authFailure) this.options.onAuthChanged?.();

    if (res.aborted || signal.aborted) {
      await this.reportTerminal(run.id, { status: 'cancelled', activityText: '已取消' });
      return;
    }

    if (res.authFailure) {
      await this.reportTerminal(run.id, {
        status: 'failed',
        activityText: '登录状态已失效',
        errorMessage: res.authFailure.loginMessage ?? '本机 CLI 登录已失效，请重新登录后重试',
      });
      return;
    }

    if (res.outerExit !== 0 || !res.completed) {
      await this.reportTerminal(run.id, {
        status: 'failed',
        activityText: '执行失败',
        errorMessage: res.errorMessage ?? `本地 CLI 退出异常（code=${res.outerExit ?? 'signal'}）`,
      });
      return;
    }

    const rawOutput = res.finalOutput?.trim() ?? '';
    if (!rawOutput) {
      await this.reportTerminal(run.id, {
        status: 'failed',
        activityText: '未返回有效内容',
        errorMessage: '本机 Agent 本轮已结束但未返回有效输出，请重试或切换其他 Agent',
      });
      return;
    }

    const parsed = parseAssistantOutput(rawOutput, payload);
    if (run.kind === 'card_draft' && parsed.drafts.length === 0 && !parsed.clarifyQuestion) {
      const preview = parsed.reply.replace(/\s+/g, ' ').slice(0, 240);
      await this.reportTerminal(run.id, {
        status: 'failed',
        activityText: '未生成有效草稿',
        errorMessage: preview
          ? `本机 Agent 未返回结构化卡片草稿，请重试或补充描述（原回复：${preview}）`
          : '本机 Agent 未返回结构化卡片草稿，请重试或切换其他 Agent',
      });
      return;
    }

    await this.api.reportAssistantRunProgress(run.id, {
      status: 'succeeded',
      activityText: run.kind === 'card_draft' ? (parsed.drafts.length > 0 ? '草稿已就绪' : '待补充澄清') : '分析完成',
      ...(res.sessionId ? { sessionId: res.sessionId } : {}),
      result: parsed,
    });
    this.log(
      `完成助手任务 ${run.id.slice(0, 8)} (drafts=${parsed.drafts.length}, proposals=${parsed.proposals.length})`,
    );
  }

  async stop() {
    this.stopped = true;
    this.active?.controller.abort();
    await this.drainPromise;
  }
}
