import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assistantRunResultSchema, type ClaimedAssistantRunPayload, type ProjectAssistantRun } from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import {
  AssistantRunner,
  buildAssistantPrompt,
  extractVisibleStreamState,
  parseAssistantOutput,
} from '../src/assistant.js';
import type { CliDriver } from '../src/drivers/index.js';

describe('Assistant Prompt & Output Sanitization', () => {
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
          attachmentIds: [],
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
            defaultAgentId: null,
            title: '重构鉴权模块',
            bodyPreview: '统一 token 校验',
            status: 'doing',
            priority: 'high',
            tags: ['鉴权'],
            checklistTotal: 2,
            checklistDone: 1,
            outputCount: 0,
            attachmentCount: 0,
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
        attachments: [],
      };

      const prompt = buildAssistantPrompt(payload, 'Codex', 'codex');
      expect(prompt).toContain('单卡优先原则');
      expect(prompt).toContain('严禁 body 与 checklist 重复');
      expect(prompt).toContain('绝对不要修改任何本地文件');
      expect(prompt).toContain('```slate-json');

      // Verify stream visibility extraction hides fences & raw JSON cleanly
      expect(extractVisibleStreamState('正在梳理需求，建议合并为一张卡。\n```sl')).toEqual({
        text: '正在梳理需求，建议合并为一张卡。',
        stage: 'streaming',
      });
      expect(extractVisibleStreamState('先输出中文说明。\n```slate-json\n{"drafts":[')).toEqual({
        text: '先输出中文说明。',
        stage: 'structuring',
      });
      expect(extractVisibleStreamState('{"drafts":[]}')).toEqual({
        text: '',
        stage: 'structuring',
      });

      const parsed = parseAssistantOutput(
        '已为你整理为 1 张带清单的卡片草稿。\n```slate-json\n' +
          JSON.stringify({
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
      expect(parsed.reply).toBe('已为你整理为 1 张带清单的卡片草稿。');
      expect(parsed.drafts).toHaveLength(1);
      expect(parsed.drafts[0]!.checklist).toEqual(['统一 401 拦截', '补齐单测']);
      expect(parsed.drafts[0]!.suggestedAgentIds).toEqual([agentId]);
      expect(parsed.drafts[0]!.duplicateOfCardId).toBe(existingCardId);

      // Verify AssistantRunner streams prose deltas & reports succeeded run
      let claimedOnce = false;
      const reported: Array<{ status: string; hasResult: boolean }> = [];
      const streamed: Array<{ text: string; stage: string }> = [];
      const driver: CliDriver = {
        type: 'codex',
        authMode: 'device_flow',
        binaryPath: () => '/usr/local/bin/codex',
        checkAuth: async () => ({ loginState: 'logged_in' }),
        run: async opts => {
          expect(opts.streamPartial).toBe(true);
          await opts.onSessionStarted('sess-1');
          opts.onDelta?.('正在整理为 1 张单卡');
          opts.onDelta?.('正在整理为 1 张单卡。\n```slate-json\n{"drafts":[');
          return {
            driver: 'codex',
            sessionId: 'sess-1',
            outerExit: 0,
            signal: null,
            completed: true,
            aborted: false,
            finalOutput:
              '正在整理为 1 张单卡。\n```slate-json\n' +
              JSON.stringify({
                drafts: [{ title: '单卡草稿', body: '正文', checklist: ['步骤 1'] }],
              }) +
              '\n```',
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
          streamAssistantRun: async (_id, body) => {
            streamed.push({ text: body.text, stage: body.stage });
            return { ok: true as const };
          },
        },
        driver,
        { agentId, agentName: 'Codex', recordsDir: tmp },
      );

      runner.trigger();
      await new Promise(resolve => setTimeout(resolve, 60));
      await runner.stop();
      expect(streamed.some(s => s.stage === 'streaming' && s.text.includes('正在整理为 1 张单卡'))).toBe(true);
      expect(streamed.some(s => s.stage === 'structuring' && !s.text.includes('slate-json'))).toBe(true);
      expect(reported.some(r => r.status === 'succeeded' && r.hasResult)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('deduplicates colliding and max-length LLM proposal IDs to satisfy assistantRunResultSchema', () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const projectId = '44444444-4444-4444-8444-444444444444';
    const cardA = '33333333-3333-4333-8333-333333333333';
    const cardB = '33333333-3333-4333-8333-333333333334';
    const longId = 'x'.repeat(64);
    const now = new Date().toISOString();

    const payload: ClaimedAssistantRunPayload = {
      run: {
        id: '66666666-6666-4666-8666-666666666666',
        projectId,
        threadId: '77777777-7777-4777-8777-777777777777',
        agentId,
        agentName: 'Codex',
        driver: 'codex',
        kind: 'assistant_chat',
        preset: 'cleanup',
        prompt: '清理看板',
        options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
        attachmentIds: [],
        status: 'running',
        activityText: '',
        sessionId: null,
        result: null,
        appliedActionIds: [],
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      },
      project: {
        id: projectId,
        name: 'Slate',
        description: '',
        rootPath: '',
        defaultAgentId: agentId,
        parallelMode: 'auto',
        createdAt: now,
      },
      cards: [
        {
          id: cardA,
          projectId,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: '卡片 A',
          bodyPreview: '',
          status: 'done',
          priority: 'medium',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 0,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: cardB,
          projectId,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: '卡片 B',
          bodyPreview: '',
          status: 'todo',
          priority: 'low',
          tags: [],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 1,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
      attachments: [],
    };

    const raw = [
      '发现若干待整理项。',
      '```slate-json',
      JSON.stringify({
        cardRefs: [
          { cardId: cardA, title: '卡片 A', status: 'done' },
          { cardId: cardA, title: '卡片 A 重复', status: 'done' },
        ],
        proposals: [
          {
            id: 'p-1',
            type: 'archive_card',
            cardId: '00000000-0000-4000-8000-000000000099',
            summary: '无效项应被丢弃',
          },
          { id: 'p-1', type: 'archive_card', cardId: cardA, summary: '归档卡片 A' },
          { type: 'update_card', cardId: cardB, summary: '提高卡片 B 优先级', patch: { priority: 'high' } },
          { id: 'p-1', type: 'create_card', summary: '新建跟进任务', draft: { title: '跟进任务' } },
          { id: longId, type: 'create_card', summary: '超长 ID 1', draft: { title: '超长 ID 任务 1' } },
          { id: longId, type: 'create_card', summary: '超长 ID 2', draft: { title: '超长 ID 任务 2' } },
        ],
      }),
      '```',
    ].join('\n');

    const result = parseAssistantOutput(raw, payload);
    expect(result.cardRefs).toHaveLength(1);
    expect(result.proposals.map(p => p.id)).toEqual(['p-1', 'p-2', 'p-1-2', longId, `${'x'.repeat(62)}-2`]);
    expect(result.proposals.every(p => p.id.length <= 64)).toBe(true);
    expect(assistantRunResultSchema.safeParse(result).success).toBe(true);
  });

  it('recovers from broken or unclosed fenced JSON and strips truncated slate-json trailers on fallback', () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const projectId = '44444444-4444-4444-8444-444444444444';
    const now = new Date().toISOString();

    const makePayload = (kind: 'card_draft' | 'assistant_chat', prompt: string): ClaimedAssistantRunPayload => ({
      run: {
        id: '66666666-6666-4666-8666-666666666666',
        projectId,
        threadId: '77777777-7777-4777-8777-777777777777',
        agentId,
        agentName: 'Codex',
        driver: 'codex',
        kind,
        preset: null,
        prompt,
        options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
        attachmentIds: [],
        status: 'running',
        activityText: '',
        sessionId: null,
        result: null,
        appliedActionIds: [],
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      },
      project: {
        id: projectId,
        name: 'Slate',
        description: '',
        rootPath: '',
        defaultAgentId: agentId,
        parallelMode: 'auto',
        createdAt: now,
      },
      cards: [],
      agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
      attachments: [],
    });

    // 1. Corrupted trailing fence falls back to an earlier valid fenced JSON block
    const fallbackToEarlierFence = parseAssistantOutput(
      [
        '已整理草稿。',
        '```json',
        JSON.stringify({ drafts: [{ title: '有效草稿', body: '来自首个合法块' }] }),
        '```',
        '```slate-json',
        '{"drafts": [{"title": "损坏的块"',
        '```',
      ].join('\n'),
      makePayload('card_draft', '补齐单测'),
    );
    expect(fallbackToEarlierFence.drafts).toHaveLength(1);
    expect(fallbackToEarlierFence.drafts[0]!.title).toBe('有效草稿');
    expect(assistantRunResultSchema.safeParse(fallbackToEarlierFence).success).toBe(true);

    // 2. Unclosed ```slate-json trailer still parses valid JSON even when prose contains braces
    const unclosedFence = parseAssistantOutput(
      '修改了 `{ "retry": 3 }` 配置后建议建卡。\n```slate-json\n{"drafts":[{"title":"收敛重试配置","body":"统一超时与重试上限"}]}',
      makePayload('card_draft', '收敛重试配置'),
    );
    expect(unclosedFence.reply).toBe('修改了 `{ "retry": 3 }` 配置后建议建卡。');
    expect(unclosedFence.drafts[0]?.title).toBe('收敛重试配置');
    expect(assistantRunResultSchema.safeParse(unclosedFence).success).toBe(true);

    // 3. Complete parse failure with truncated ```slate-json strips broken protocol block from prose fallback
    const truncatedChat = parseAssistantOutput(
      '当前无阻塞风险，可继续推进。\n```slate-json\n{"proposals":[{"id":"p1"',
      makePayload('assistant_chat', '排查风险'),
    );
    expect(truncatedChat.reply).toBe('当前无阻塞风险，可继续推进。');
    expect(truncatedChat.proposals).toEqual([]);
    expect(assistantRunResultSchema.safeParse(truncatedChat).success).toBe(true);

    const truncatedDraft = parseAssistantOutput(
      '建议补齐边界测试并验证回退。\n```slate-json\n{"drafts":[{"title":"截断',
      makePayload('card_draft', '\n\n补齐 parser 边界测试。更多细节在后面'),
    );
    expect(truncatedDraft.drafts).toHaveLength(1);
    expect(truncatedDraft.drafts[0]!.title).toBe('补齐 parser 边界测试');
    expect(truncatedDraft.drafts[0]!.body).toBe('建议补齐边界测试并验证回退。');
    expect(assistantRunResultSchema.safeParse(truncatedDraft).success).toBe(true);

    // 4. Truncated fence with no leading prose keeps raw trimmed output instead of returning empty
    const onlyBrokenFence = parseAssistantOutput(
      '```slate-json\n{"reply":"截断无正文',
      makePayload('assistant_chat', '测试'),
    );
    expect(onlyBrokenFence.reply).toBe('```slate-json\n{"reply":"截断无正文');
    expect(assistantRunResultSchema.safeParse(onlyBrokenFence).success).toBe(true);

    // 5. Valid JSON with empty drafts in card_draft mode synthesizes a fallback draft
    const emptyDrafts = parseAssistantOutput(
      '这是一段整理说明。\n```slate-json\n{"drafts": []}\n```',
      makePayload('card_draft', '优化看板加载速度'),
    );
    expect(emptyDrafts.drafts).toHaveLength(1);
    expect(emptyDrafts.drafts[0]!.title).toBe('优化看板加载速度');
    expect(emptyDrafts.drafts[0]!.body).toBe('这是一段整理说明。');
    expect(assistantRunResultSchema.safeParse(emptyDrafts).success).toBe(true);
  });

  it('filters invalid update_card patches, caps long fallback summaries, and sanitizes draft fields', () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const projectId = '44444444-4444-4444-8444-444444444444';
    const cardId = '33333333-3333-4333-8333-333333333333';
    const longTitle = '长'.repeat(200);
    const now = new Date().toISOString();

    const payload: ClaimedAssistantRunPayload = {
      run: {
        id: '66666666-6666-4666-8666-666666666666',
        projectId,
        threadId: '77777777-7777-4777-8777-777777777777',
        agentId,
        agentName: 'Codex',
        driver: 'codex',
        kind: 'assistant_chat',
        preset: 'cleanup',
        prompt: '整理卡片',
        options: { includeExistingCards: true, readWorkspace: false, allowMultipleCards: false },
        attachmentIds: [],
        status: 'running',
        activityText: '',
        sessionId: null,
        result: null,
        appliedActionIds: [],
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      },
      project: {
        id: projectId,
        name: 'Slate',
        description: '',
        rootPath: '',
        defaultAgentId: agentId,
        parallelMode: 'auto',
        createdAt: now,
      },
      cards: [
        {
          id: cardId,
          projectId,
          projectName: 'Slate',
          parentId: null,
          defaultAgentId: null,
          title: longTitle,
          bodyPreview: '',
          status: 'todo',
          priority: 'medium',
          tags: ['旧标签'],
          checklistTotal: 0,
          checklistDone: 0,
          outputCount: 0,
          attachmentCount: 0,
          commentCount: 0,
          pendingDecisionCount: 0,
          position: 0,
          version: 1,
          participants: [],
          archivedAt: null,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      agents: [{ id: agentId, name: 'Codex', driver: 'codex', online: true, enabled: true }],
      attachments: [],
    };

    const raw = [
      '已筛选有效提案。',
      '```slate-json',
      JSON.stringify({
        drafts: [
          { title: '   ', body: '空标题应被过滤' },
          {
            title: '合规草稿',
            status: 'done',
            priority: 'invalid',
            parentId: '00000000-0000-4000-8000-000000000099',
            duplicateOfCardId: '00000000-0000-4000-8000-000000000099',
            duplicateReason: '无效引用对应的原因不应保留',
          },
        ],
        proposals: [
          { id: 'empty-patch', type: 'update_card', cardId, patch: {} },
          {
            id: 'all-invalid-patch',
            type: 'update_card',
            cardId,
            patch: { title: '   ', priority: 'urgent', status: 'archived', tags: ['  ', 123] },
          },
          { id: 'clear-tags', type: 'update_card', cardId, patch: { tags: [] } },
          {
            id: 'dedup-tags',
            type: 'update_card',
            cardId,
            patch: { tags: ['前端', ' 前端 ', '鉴权', '  '] },
          },
          { id: 'long-archive', type: 'archive_card', cardId },
          { id: 'long-create', type: 'create_card', draft: { title: longTitle } },
        ],
      }),
      '```',
    ].join('\n');

    const result = parseAssistantOutput(raw, payload);

    // Draft sanitization boundaries
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({
      title: '合规草稿',
      status: 'todo',
      priority: 'medium',
      parentId: null,
      duplicateOfCardId: null,
    });
    expect(result.drafts[0]!.duplicateReason).toBeUndefined();

    // Empty / invalid update_card patches are dropped; explicit clear-tags & dedup-tags are preserved
    expect(result.proposals.map(p => p.id)).toEqual(['clear-tags', 'dedup-tags', 'long-archive', 'long-create']);
    expect(result.proposals[0]).toMatchObject({ type: 'update_card', patch: { tags: [] } });
    expect(result.proposals[1]).toMatchObject({ type: 'update_card', patch: { tags: ['前端', '鉴权'] } });

    // Auto-generated fallback summaries stay within shortText (<= 200 chars) even for 200-char titles
    expect(result.proposals.every(p => p.summary.length > 0 && p.summary.length <= 200)).toBe(true);
    expect(assistantRunResultSchema.safeParse(result).success).toBe(true);
  });
});
