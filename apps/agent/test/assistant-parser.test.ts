import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assistantRunResultSchema,
  type CardSummary,
  type ClaimedAssistantRunPayload,
  type ProjectAssistantRun,
} from '@slate/contracts';
import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_INLINE_CARD_LIMIT,
  AssistantRunner,
  buildAssistantPrompt,
  extractVisibleStreamState,
  parseAssistantOutput,
} from '../src/assistant.js';
import type { CliDriver } from '../src/drivers/index.js';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const CARD_A_ID = '33333333-3333-4333-8333-333333333333';
const CARD_B_ID = '33333333-3333-4333-8333-333333333334';

function makeCard(overrides: Partial<CardSummary> & { id: string; title: string }): CardSummary {
  const now = new Date().toISOString();
  return {
    projectId: PROJECT_ID,
    projectName: 'Slate',
    parentId: null,
    defaultAgentId: null,
    bodyPreview: '',
    status: 'todo',
    priority: 'medium',
    color: null,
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
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePayload(options: {
  kind: 'card_draft' | 'assistant_chat';
  prompt: string;
  preset?: ProjectAssistantRun['preset'];
  cards?: CardSummary[];
}): ClaimedAssistantRunPayload {
  const now = new Date().toISOString();
  return {
    run: {
      id: '66666666-6666-4666-8666-666666666666',
      projectId: PROJECT_ID,
      threadId: '77777777-7777-4777-8777-777777777777',
      agentId: AGENT_ID,
      agentName: 'Codex',
      driver: 'codex',
      kind: options.kind,
      preset: options.preset ?? null,
      prompt: options.prompt,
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
      id: PROJECT_ID,
      name: 'Slate',
      description: '',
      rootPath: '',
      defaultAgentId: AGENT_ID,
      parallelMode: 'auto',
      createdAt: now,
    },
    cards: options.cards ?? [],
    agents: [{ id: AGENT_ID, name: 'Codex', driver: 'codex', online: true, enabled: true }],
    attachments: [],
  };
}

describe('Assistant Prompt & Output Sanitization', () => {
  it('builds single-card-first assistant prompts and sanitizes structured JSON output', async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'wb-assistant-test-'));
    try {
      const payload = makePayload({
        kind: 'card_draft',
        prompt: '补齐登录弹窗与 401 拦截单测',
        cards: [
          makeCard({
            id: CARD_A_ID,
            title: '重构鉴权模块',
            bodyPreview: '统一 token 校验',
            status: 'doing',
            priority: 'high',
            color: null,
            tags: ['鉴权'],
            checklistTotal: 2,
            checklistDone: 1,
          }),
        ],
      });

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
                duplicateOfCardId: CARD_A_ID,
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
      expect(parsed.drafts[0]!.suggestedAgentIds).toEqual([AGENT_ID]);
      expect(parsed.drafts[0]!.duplicateOfCardId).toBe(CARD_A_ID);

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
        { agentId: AGENT_ID, agentName: 'Codex', recordsDir: tmp },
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
    const longId = 'x'.repeat(64);
    const payload = makePayload({
      kind: 'assistant_chat',
      preset: 'cleanup',
      prompt: '清理看板',
      cards: [
        makeCard({ id: CARD_A_ID, title: '卡片 A', status: 'done' }),
        makeCard({ id: CARD_B_ID, title: '卡片 B', priority: 'low', position: 1 }),
      ],
    });

    const raw = [
      '发现若干待整理项。',
      '```slate-json',
      JSON.stringify({
        cardRefs: [
          { cardId: CARD_A_ID, title: '卡片 A', status: 'done' },
          { cardId: CARD_A_ID, title: '卡片 A 重复', status: 'done' },
        ],
        proposals: [
          {
            id: 'p-1',
            type: 'archive_card',
            cardId: '00000000-0000-4000-8000-000000000099',
            summary: '无效项应被丢弃',
          },
          { id: 'p-1', type: 'archive_card', cardId: CARD_A_ID, summary: '归档卡片 A' },
          { type: 'update_card', cardId: CARD_B_ID, summary: '提高卡片 B 优先级', patch: { priority: 'high' } },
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

  it('includes on-demand workspace inspection guidance only when readWorkspace is enabled with rootPath', () => {
    const now = new Date().toISOString();
    const agentId = '11111111-1111-4111-8111-111111111111';
    const projectId = '44444444-4444-4444-8444-444444444444';
    const basePayload: ClaimedAssistantRunPayload = {
      run: {
        id: '66666666-6666-4666-8666-666666666677',
        projectId,
        threadId: '77777777-7777-4777-8777-777777777777',
        agentId,
        agentName: 'Claude',
        driver: 'claude-code',
        kind: 'assistant_chat',
        preset: 'risk',
        prompt: '排查风险',
        options: { includeExistingCards: true, readWorkspace: true, allowMultipleCards: true },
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
        rootPath: '/tmp/slate-repo',
        defaultAgentId: agentId,
        parallelMode: 'auto',
        createdAt: now,
      },
      cards: [],
      agents: [{ id: agentId, name: 'Claude', driver: 'claude-code', online: true, enabled: true }],
      attachments: [],
    };

    const withWorkspace = buildAssistantPrompt(basePayload, 'Claude', 'claude-code');
    expect(withWorkspace).toContain('已开启只读工作区（/tmp/slate-repo）');
    expect(withWorkspace).toContain('按需只读抽查');
    expect(withWorkspace).toContain('避免无意义全仓盲扫拖慢响应');

    const withoutWorkspace = buildAssistantPrompt(
      {
        ...basePayload,
        run: { ...basePayload.run, options: { ...basePayload.run.options, readWorkspace: false } },
      },
      'Claude',
      'claude-code',
    );
    expect(withoutWorkspace).toContain('本轮不需要扫描代码仓库');

    const missingWorkspace = buildAssistantPrompt(basePayload, 'Claude', 'claude-code', undefined, {
      workspaceAvailable: false,
    });
    expect(missingWorkspace).not.toContain('已开启只读工作区');
    expect(missingWorkspace).toContain('当前不存在或不可访问');
  });

  it('handles broken fenced JSON fallbacks without fabricating empty card_draft results', () => {
    // Corrupted trailing fence falls back to an earlier valid fenced block
    const earlierValid = parseAssistantOutput(
      [
        '已整理草稿。',
        '```json',
        JSON.stringify({ drafts: [{ title: '有效草稿', body: '来自首个合法块' }] }),
        '```',
        '```slate-json',
        '{"drafts": [{"title": "损坏的块"',
        '```',
      ].join('\n'),
      makePayload({ kind: 'card_draft', prompt: '补齐单测' }),
    );
    expect(earlierValid.drafts).toHaveLength(1);
    expect(earlierValid.drafts[0]!.title).toBe('有效草稿');
    expect(assistantRunResultSchema.safeParse(earlierValid).success).toBe(true);

    // Complete parse failure preserves plain text reply for chat and returns empty drafts for card_draft (never fabricates)
    const chatFallback = parseAssistantOutput(
      '当前无阻塞风险，可继续推进。',
      makePayload({ kind: 'assistant_chat', prompt: '排查风险' }),
    );
    expect(chatFallback).toEqual({ reply: '当前无阻塞风险，可继续推进。', cardRefs: [], drafts: [], proposals: [] });

    const emptyChat = parseAssistantOutput('   ', makePayload({ kind: 'assistant_chat', prompt: '排查风险' }));
    expect(emptyChat).toEqual({ reply: '', cardRefs: [], drafts: [], proposals: [] });

    const draftNoJson = parseAssistantOutput(
      '纯文本回复，没有 JSON 块。',
      makePayload({ kind: 'card_draft', prompt: '补齐 parser 边界测试。更多细节在后面' }),
    );
    expect(draftNoJson.drafts).toEqual([]);
    expect(draftNoJson.reply).toBe('纯文本回复，没有 JSON 块。');

    // Valid JSON with empty drafts stays empty so AssistantRunner fails fast instead of fabricating a fake card
    const emptyDrafts = parseAssistantOutput(
      '这是一段整理说明。\n```slate-json\n{"drafts": []}\n```',
      makePayload({ kind: 'card_draft', prompt: '优化看板加载速度' }),
    );
    expect(emptyDrafts.drafts).toEqual([]);
    expect(emptyDrafts.reply).toBe('这是一段整理说明。');
  });

  it('filters empty update_card patches, caps long fallback summaries, and sanitizes draft fields', () => {
    const longTitle = '长'.repeat(200);
    const payload = makePayload({
      kind: 'assistant_chat',
      preset: 'cleanup',
      prompt: '整理卡片',
      cards: [makeCard({ id: CARD_A_ID, title: longTitle, tags: ['旧标签'] })],
    });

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
          { id: 'empty-patch', type: 'update_card', cardId: CARD_A_ID, patch: {} },
          {
            id: 'invalid-patch',
            type: 'update_card',
            cardId: CARD_A_ID,
            patch: { title: '   ', priority: 'urgent', status: 'archived' },
          },
          { id: 'valid-patch', type: 'update_card', cardId: CARD_A_ID, patch: { priority: 'high' } },
          { id: 'long-archive', type: 'archive_card', cardId: CARD_A_ID },
          { id: 'long-create', type: 'create_card', draft: { title: longTitle } },
        ],
      }),
      '```',
    ].join('\n');

    const result = parseAssistantOutput(raw, payload);

    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({
      title: '合规草稿',
      status: 'todo',
      priority: 'medium',
      parentId: null,
      duplicateOfCardId: null,
    });
    expect(result.drafts[0]!.duplicateReason).toBeUndefined();

    expect(result.proposals.map(p => p.id)).toEqual(['valid-patch', 'long-archive', 'long-create']);
    expect(result.proposals.every(p => p.summary.length > 0 && p.summary.length <= 200)).toBe(true);
    expect(assistantRunResultSchema.safeParse(result).success).toBe(true);
  });

  it('progressively loads large boards with priority index and omits full card list on resume', () => {
    const manyCards = Array.from({ length: ASSISTANT_INLINE_CARD_LIMIT + 5 }, (_, idx) => {
      const isDoing = idx === ASSISTANT_INLINE_CARD_LIMIT + 3;
      const isReview = idx === ASSISTANT_INLINE_CARD_LIMIT + 4;
      const status = isDoing ? 'doing' : isReview ? 'review' : idx < 25 ? 'done' : 'todo';
      return makeCard({
        id: `33333333-3333-4333-8333-${String(idx + 1).padStart(12, '0')}`,
        title: `卡片-${idx + 1}`,
        bodyPreview: `很长的预览文本-${idx + 1}`,
        status,
        updatedAt: `2026-12-08T10:${String(idx).padStart(2, '0')}:00.000Z`,
      });
    });

    const payload = makePayload({
      kind: 'assistant_chat',
      prompt: '总结目前进行中的风险',
      cards: manyCards,
    });

    const largePrompt = buildAssistantPrompt(payload, 'Codex', 'codex', undefined, { hasReadOnlyCli: true });
    expect(largePrompt).toContain(`共 ${manyCards.length} 张`);
    expect(largePrompt).toContain(`仅展示优先关注的 ${ASSISTANT_INLINE_CARD_LIMIT} 张精简索引（省略其余 5 张）`);
    expect(largePrompt).toContain('slate list --status/--search/--tag/--limit/--offset');
    // High-priority active cards (doing/review) are included, while oldest done cards & bodyPreview are omitted
    expect(largePrompt).toContain(`卡片-${ASSISTANT_INLINE_CARD_LIMIT + 4}`);
    expect(largePrompt).toContain(`卡片-${ASSISTANT_INLINE_CARD_LIMIT + 5}`);
    expect(largePrompt).not.toContain('很长的预览文本-1');
    expect(largePrompt).not.toContain('"卡片-1"');

    const resumePrompt = buildAssistantPrompt(payload, 'Codex', 'codex', undefined, {
      hasReadOnlyCli: true,
      isResume: true,
    });
    expect(resumePrompt).toContain('这是同一助手会话的续跑');
    expect(resumePrompt).toContain(`共 ${manyCards.length} 张`);
    expect(resumePrompt).not.toContain('优先卡片索引');
    expect(resumePrompt).not.toContain(`卡片-${ASSISTANT_INLINE_CARD_LIMIT + 4}`);

    // All drivers (including Antigravity) share read-only slate CLI guidance and concise non-execution rule
    const agyLargePrompt = buildAssistantPrompt(payload, 'Antigravity', 'antigravity', undefined, {
      hasReadOnlyCli: true,
    });
    expect(agyLargePrompt).toContain('slate list --status/--search/--tag/--limit/--offset');
    expect(agyLargePrompt).toContain('仅起草卡片或提案，不要直接动手实现任务');
  });
});
