import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardDetail, CardEvent, ClaimedAssistantRunPayload, Project, ProjectAssistantRun } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import { AssistantRunner, buildAssistantPrompt, parseAssistantOutput } from '../src/assistant.js';
import { agyArgs } from '../src/drivers/antigravity.js';
import { claudeArgs, parseClaudeAuthStatus } from '../src/drivers/claude-code.js';
import { codexArgs, parseCodexDeviceOutput, parseCodexLoginStatus } from '../src/drivers/codex.js';
import type { CliDriver } from '../src/drivers/index.js';
import { detectAuthFailure, findExecutable } from '../src/drivers/types.js';
import { AgentLoop, isTargetedToAgent } from '../src/loop.js';

describe('V2 Multi-CLI Agent Loop & Drivers', () => {
  it('builds valid headless args for codex, claude-code, and antigravity', () => {
    expect(codexArgs('/tmp/work', 'sess-1')).toContain('resume');
    expect(claudeArgs('sess-2')).toEqual(
      expect.arrayContaining(['-p', '--output-format', 'stream-json', '--resume', 'sess-2']),
    );
    expect(agyArgs('conv-3')).toEqual(
      expect.arrayContaining(['-p', '--output-format', 'stream-json', '--mode', 'auto', '--resume', 'conv-3']),
    );
    expect(parseCodexLoginStatus('Logged in as user', 0).loginState).toBe('logged_in');
    expect(parseCodexDeviceOutput('Open https://auth.openai.com/codex/device and enter ABCD-12345')).toEqual({
      verificationUri: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-12345',
    });
    expect(
      parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}\n', 0).loginState,
    ).toBe('logged_in');
    expect(parseClaudeAuthStatus('{"loggedIn":false}\n', 0).loginState).toBe('logged_out');
    expect(
      detectAuthFailure(
        'Please run /login · API Error: 401 OAuth access token has expired. Re-authenticate to continue.',
        'Claude Code',
        '请运行 /login',
      )?.loginState,
    ).toBe('expired');
  });

  it('routes events strictly by targetActorIds and executes targeted cards', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-agent-test-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const otherAgentId = '22222222-2222-4222-8222-222222222222';
      const cardId = '33333333-3333-4333-8333-333333333333';
      const projectId = '44444444-4444-4444-8444-444444444444';

      const evForOther: CardEvent = {
        id: '55555555-5555-4555-8555-555555555551',
        serverSeq: '1',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Claude 做一下', targetActorIds: [otherAgentId] },
        createdAt: new Date().toISOString(),
      };
      const evForMe: CardEvent = {
        id: '55555555-5555-4555-8555-555555555552',
        serverSeq: '2',
        projectId,
        cardId,
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '@Antigravity 写页面', targetActorIds: [agentId] },
        createdAt: new Date().toISOString(),
      };

      expect(isTargetedToAgent(evForOther, agentId)).toBe(false);
      expect(isTargetedToAgent(evForMe, agentId)).toBe(true);

      const runs: string[] = [];
      const driver: CliDriver = {
        type: 'antigravity',
        authMode: 'local_session',
        binaryPath: () => '/usr/local/bin/agy',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          runs.push(opts.prompt);
          await opts.onSessionStarted('conv-abc');
          return {
            driver: 'antigravity',
            sessionId: 'conv-abc',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
          };
        },
      };

      let eventsCall = 0;
      const project: Project = {
        id: projectId,
        name: '测试项目',
        description: '',
        rootPath: tmp,
        defaultAgentId: null,
        parallelMode: 'isolated_dir',
        createdAt: new Date().toISOString(),
      };
      const card: CardDetail = {
        id: cardId,
        projectId,
        projectName: project.name,
        parentId: null,
        title: '登录页重构',
        body: '初稿',
        bodyPreview: '初稿',
        status: 'todo',
        priority: 'medium',
        tags: [],
        checklist: [],
        checklistTotal: 0,
        checklistDone: 0,
        outputs: [],
        outputCount: 0,
        commentCount: 1,
        pendingDecisionCount: 0,
        decisions: [],
        position: 0,
        version: 1,
        participants: [],
        children: [],
        events: [evForMe],
        revisions: [],
        createdByKind: 'human',
        createdById: 'local-user',
        createdByName: '我',
        archivedAt: null,
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const loop = new AgentLoop(
        {
          events: async () => {
            eventsCall++;
            if (eventsCall === 1) return { events: [], nextCursor: '0', hasMore: false };
            if (eventsCall === 2) return { events: [evForOther, evForMe], nextCursor: '2', hasMore: false };
            return { events: [], nextCursor: '2', hasMore: false };
          },
          card: async () => card,
          project: async () => project,
          comment: async () => evForMe,
          processing: async () => ({ ok: true }),
          processingClear: async () => ({ ok: true }),
        },
        driver,
        {
          agentId,
          agentName: 'Antigravity',
          credentialFile: path.join(tmp, 'cred.json'),
          cursorFile: path.join(tmp, 'cursor.json'),
          sessionsFile: path.join(tmp, 'sessions.json'),
          recordsDir: path.join(tmp, 'runs'),
          workspacePreparer: async () => ({
            workDir: tmp,
            branch: null,
            binDir: tmp,
            skillPath: path.join(tmp, 'SKILL.md'),
            runtimeConfigFile: path.join(tmp, 'runtime.json'),
          }),
        },
      );

      await loop.init();
      await loop.tick();
      await loop.stop();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toContain('Antigravity');
      expect(runs[0]).toContain('写页面');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('builds single-card-first assistant prompts and sanitizes structured JSON output', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-test-'));
    try {
      const agentId = '11111111-1111-4111-8111-111111111111';
      const projectId = '44444444-4444-4444-8444-444444444444';
      const existingCardId = '33333333-3333-4333-8333-333333333333';
      const runId = '66666666-6666-4666-8666-666666666666';

      const payload: ClaimedAssistantRunPayload = {
        run: {
          id: runId,
          projectId,
          threadId: '77777777-7777-4777-8777-777777777777',
          agentId,
          agentName: 'Codex',
          driver: 'codex',
          kind: 'card_draft',
          preset: null,
          prompt: '补齐登录弹窗与 401 拦截单测',
          options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
          status: 'running',
          activityText: '',
          sessionId: null,
          result: null,
          appliedActionIds: [],
          errorMessage: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        project: {
          id: projectId,
          name: 'Slate',
          description: '',
          rootPath: '',
          defaultAgentId: agentId,
          parallelMode: 'auto',
          createdAt: new Date().toISOString(),
        },
        cards: [
          {
            id: existingCardId,
            projectId,
            projectName: 'Slate',
            parentId: null,
            title: '重构鉴权模块',
            bodyPreview: '统一 token 校验',
            status: 'doing',
            priority: 'high',
            tags: ['鉴权'],
            checklistTotal: 2,
            checklistDone: 1,
            outputCount: 0,
            commentCount: 0,
            pendingDecisionCount: 0,
            position: 0,
            version: 1,
            participants: [],
            archivedAt: null,
            completedAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
      };

      const prompt = buildAssistantPrompt(payload, 'Codex', 'codex');
      expect(prompt).toContain('单卡优先原则');
      expect(prompt).toContain('严禁 body 与 checklist 重复');
      expect(prompt).toContain('绝对不要修改任何本地文件');

      const parsed = parseAssistantOutput(
        '整理结果如下：\n```json\n' +
          JSON.stringify({
            reply: '已整理为 1 张带清单的卡片草稿。',
            drafts: [
              {
                title: '登录过期弹窗统一与 401 拦截',
                body: '收敛登录过期提示并补齐测试。',
                priority: 'high',
                tags: ['前端', '鉴权'],
                checklist: ['统一 401 拦截', '补齐单测'],
                suggestedAgentIds: ['@Codex', 'non-existent-id'],
                duplicateOfCardId: existingCardId,
                duplicateReason: '都涉及鉴权拦截',
              },
            ],
          }) +
          '\n```',
        payload,
      );
      expect(parsed.drafts).toHaveLength(1);
      expect(parsed.drafts[0]!.checklist).toEqual(['统一 401 拦截', '补齐单测']);
      expect(parsed.drafts[0]!.suggestedAgentIds).toEqual([agentId]);
      expect(parsed.drafts[0]!.duplicateOfCardId).toBe(existingCardId);

      // Verify AssistantRunner claims & reports succeeded run
      let claimedOnce = false;
      const reported: Array<{ status: string; hasResult: boolean }> = [];
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          await opts.onSessionStarted('sess-1');
          return {
            driver: 'codex',
            sessionId: 'sess-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput: JSON.stringify({
              reply: 'ok',
              drafts: [{ title: '单卡草稿', body: '正文', checklist: ['步骤 1'] }],
            }),
          };
        },
      };

      const runner = new AssistantRunner(
        {
          claimAssistantRun: async () => {
            if (claimedOnce) return { claimed: null };
            claimedOnce = true;
            return { claimed: payload };
          },
          reportAssistantRunProgress: async (_id, body) => {
            reported.push({ status: body.status, hasResult: Boolean(body.result) });
            return payload.run as ProjectAssistantRun;
          },
        },
        driver,
        { agentId, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await new Promise(resolve => setTimeout(resolve, 60));
      await runner.stop();
      expect(reported.some(r => r.status === 'succeeded' && r.hasResult)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('skips directories and non-executable files in findExecutable while resolving executable files and symlinks', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-exec-test-'));
    try {
      const dirCandidate = path.join(tmp, 'fake-cli-dir');
      mkdirSync(dirCandidate);

      const nonExecFile = path.join(tmp, 'not-exec');
      writeFileSync(nonExecFile, '#!/bin/sh\necho hi\n');
      chmodSync(nonExecFile, 0o644);

      const realBin = path.join(tmp, 'real-cli');
      writeFileSync(realBin, '#!/bin/sh\necho ok\n');
      chmodSync(realBin, 0o755);

      const symlinkBin = path.join(tmp, 'link-cli');
      symlinkSync(realBin, symlinkBin);

      expect(findExecutable([dirCandidate, nonExecFile], [])).toBeNull();
      expect(findExecutable([dirCandidate, nonExecFile, realBin], [])).toBe(realBin);
      expect(findExecutable([dirCandidate, symlinkBin], [])).toBe(symlinkBin);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
