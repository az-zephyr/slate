import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentConfigSchema,
  agentLoginProgressSchema,
  agentPresenceReportSchema,
  agentRegisterSchema,
  agentSpawnSchema,
  agentUpdateSchema,
  assistantProposalApplySchema,
  assistantRunCreateSchema,
  assistantRunProgressSchema,
  assistantRunResultSchema,
  assistantRunStreamSchema,
  attachmentCloneSchema,
  CARD_COLORS,
  cardColorSchema,
  cardCreateSchema,
  cardDecisionCreateSchema,
  cardDecisionResolveSchema,
  cardOutputInputSchema,
  cardRunStepsAppendSchema,
  cardStatusChangeSchema,
  cardUpdateSchema,
  checklistSchema,
  commentCreateSchema,
  localDirectoryPickSchema,
  processingClearSchema,
  processingReportSchema,
  projectCreateSchema,
  projectUpdateSchema,
} from '../src/index.ts';

const VALID_UUID_1 = '00000000-0000-4000-8000-000000000001';
const VALID_UUID_2 = '00000000-0000-4000-8000-000000000002';

test('checklistSchema enforces unique item IDs after trimming and rejects overflow', () => {
  const valid = checklistSchema.safeParse([
    { id: ' c1 ', text: ' 第一项 ' },
    { id: 'c2', text: '第二项', done: true },
  ]);
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.deepEqual(valid.data, [
      { id: 'c1', text: '第一项', done: false },
      { id: 'c2', text: '第二项', done: true },
    ]);
  }

  const exactDup = checklistSchema.safeParse([
    { id: 'c1', text: '第一项' },
    { id: 'c1', text: '第二项' },
  ]);
  assert.equal(exactDup.success, false);
  if (!exactDup.success) {
    assert.match(exactDup.error.issues[0]?.message ?? '', /Checklist item IDs must be unique/);
  }

  const trimmedDup = checklistSchema.safeParse([
    { id: 'c1', text: '第一项' },
    { id: ' c1 ', text: '去空格后冲突' },
  ]);
  assert.equal(trimmedDup.success, false);

  const tooMany = checklistSchema.safeParse(
    Array.from({ length: 101 }, (_, idx) => ({ id: `c-${idx}`, text: `项 ${idx}` })),
  );
  assert.equal(tooMany.success, false);
});

test('cardCreateSchema and cardUpdateSchema reject duplicate checklist IDs and unknown keys', () => {
  const createDup = cardCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    title: '测试卡片',
    checklist: [
      { id: 'dup', text: '步骤一' },
      { id: ' dup ', text: '步骤二' },
    ],
  });
  assert.equal(createDup.success, false);

  const createOk = cardCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    title: '  新任务  ',
    checklist: [
      { id: 'a', text: '步骤一' },
      { id: 'b', text: '步骤二', done: true },
    ],
  });
  assert.equal(createOk.success, true);
  if (createOk.success) {
    assert.equal(createOk.data.title, '新任务');
    assert.equal(createOk.data.status, 'open');
    assert.equal(createOk.data.priority, 'medium');
    assert.equal(createOk.data.checklist.length, 2);
  }

  const updateDup = cardUpdateSchema.safeParse({
    checklist: [
      { id: 'x', text: '步骤一' },
      { id: 'x', text: '步骤二' },
    ],
  });
  assert.equal(updateDup.success, false);

  const updateUnknownKey = cardUpdateSchema.safeParse({
    title: '标题',
    extraField: true,
  });
  assert.equal(updateUnknownKey.success, false);
});

test('cardColorSchema, cardCreateSchema, and cardUpdateSchema validate preset card colors', () => {
  for (const color of CARD_COLORS) {
    assert.equal(cardColorSchema.safeParse(color).success, true);
    assert.equal(cardCreateSchema.safeParse({ projectId: VALID_UUID_1, title: '带色卡', color }).success, true);
    assert.equal(cardUpdateSchema.safeParse({ color }).success, true);
  }
  assert.equal(cardCreateSchema.safeParse({ projectId: VALID_UUID_1, title: '无色卡', color: null }).success, true);
  assert.equal(cardUpdateSchema.safeParse({ color: null }).success, true);

  for (const badColor of ['', 'pink', '#ff0000', 'RED']) {
    assert.equal(cardColorSchema.safeParse(badColor).success, false);
    assert.equal(
      cardCreateSchema.safeParse({ projectId: VALID_UUID_1, title: '非法色', color: badColor }).success,
      false,
    );
    assert.equal(cardUpdateSchema.safeParse({ color: badColor }).success, false);
  }
});

test('cardDecisionCreateSchema and cardDecisionResolveSchema validate options and resolution input', () => {
  const dupOptions = cardDecisionCreateSchema.safeParse({
    question: '选哪个方案？',
    options: [
      { id: 'opt-a', label: '方案 A' },
      { id: ' opt-a ', label: '方案 B' },
    ],
  });
  assert.equal(dupOptions.success, false);

  const singleOption = cardDecisionCreateSchema.safeParse({
    question: '只有一个选项？',
    options: [{ id: 'only', label: '唯一项' }],
  });
  assert.equal(singleOption.success, false);

  const validDecision = cardDecisionCreateSchema.safeParse({
    question: '请选择实现方式',
    options: [
      { id: 'a', label: '方案 A', recommended: true },
      { id: 'b', label: '方案 B' },
    ],
  });
  assert.equal(validDecision.success, true);

  const emptyResolve = cardDecisionResolveSchema.safeParse({ note: '   ' });
  assert.equal(emptyResolve.success, false);

  const optionResolve = cardDecisionResolveSchema.safeParse({ optionId: 'a' });
  assert.equal(optionResolve.success, true);
  if (optionResolve.success) {
    assert.equal(optionResolve.data.wakeAgent, true);
  }

  const noteResolve = cardDecisionResolveSchema.safeParse({ note: '先按现状保留', wakeAgent: false });
  assert.equal(noteResolve.success, true);
});

test('httpUrlSchema enforces http/https links for device login and card outputs', () => {
  for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'not-a-url']) {
    assert.equal(
      agentLoginProgressSchema.safeParse({ status: 'waiting_user', verificationUri: badUrl }).success,
      false,
      `login progress should reject ${badUrl}`,
    );
    assert.equal(
      cardOutputInputSchema.safeParse({ label: '产出', url: badUrl }).success,
      false,
      `card output should reject ${badUrl}`,
    );
  }

  const goodLogin = agentLoginProgressSchema.safeParse({
    status: 'waiting_user',
    verificationUri: '  https://auth.example.com/device  ',
    userCode: 'ABCD-1234',
  });
  assert.equal(goodLogin.success, true);
  if (goodLogin.success) {
    assert.equal(goodLogin.data.verificationUri, 'https://auth.example.com/device');
  }

  const goodOutput = cardOutputInputSchema.safeParse({
    label: '预览链接',
    url: 'http://127.0.0.1:5173/preview',
  });
  assert.equal(goodOutput.success, true);

  assert.equal(
    cardOutputInputSchema.safeParse({
      filename: '项目全景架构盘点.md',
      content: '# 概览',
      summary: '只读盘点',
    }).success,
    true,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      attachmentId: VALID_UUID_1,
    }).success,
    true,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      summary: '缺少文件名与标题',
    }).success,
    false,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '仅分支产出',
      branch: 'slate/3190a8f4',
      summary: '不应允许纯分支产出',
    }).success,
    false,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      path: 'docs/report.md',
      branch: 'slate/3190a8f4',
    }).success,
    true,
  );
});

test('agentPresenceReportSchema and assistant schemas enforce strict boundaries', () => {
  assert.equal(
    agentPresenceReportSchema.safeParse({
      adapterInstanceId: 'inst-1',
      hostLabel: 'macbook',
      sseConnected: true,
      lastEventCursor: 'abc',
      loginState: 'logged_in',
    }).success,
    false,
  );

  assert.equal(
    agentPresenceReportSchema.safeParse({
      adapterInstanceId: 'inst-1',
      hostLabel: 'macbook',
      sseConnected: true,
      lastEventCursor: '42',
      loginState: 'logged_in',
    }).success,
    true,
  );

  const runCreate = assistantRunCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    agentId: VALID_UUID_2,
    kind: 'assistant_chat',
    prompt: '总结风险',
    preset: 'risk',
  });
  assert.equal(runCreate.success, true);

  const runCreateWithEmptyOptions = assistantRunCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    agentId: VALID_UUID_2,
    kind: 'card_draft',
    prompt: '整理卡片',
    options: {},
  });
  assert.equal(runCreateWithEmptyOptions.success, true);
  if (runCreateWithEmptyOptions.success) {
    assert.deepEqual(runCreateWithEmptyOptions.data.options, {
      includeExistingCards: true,
      readWorkspace: true,
      allowMultipleCards: false,
    });
  }

  const runCreateReadWorkspaceFalse = assistantRunCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    agentId: VALID_UUID_2,
    kind: 'card_draft',
    prompt: '仅看板整理',
    options: { readWorkspace: false },
  });
  assert.equal(runCreateReadWorkspaceFalse.success, true);
  if (runCreateReadWorkspaceFalse.success) {
    assert.equal(runCreateReadWorkspaceFalse.data.options?.readWorkspace, false);
  }

  const streamDefault = assistantRunStreamSchema.safeParse({ text: '正在分析...' });
  assert.equal(streamDefault.success, true);
  if (streamDefault.success) {
    assert.equal(streamDefault.data.stage, 'streaming');
  }

  assert.equal(assistantProposalApplySchema.safeParse({ actions: [] }).success, false);
  assert.equal(
    assistantProposalApplySchema.safeParse({
      actions: [
        {
          id: 'act-1',
          type: 'update_card',
          cardId: VALID_UUID_1,
          cardTitle: '任务 A',
          summary: '提高优先级',
          patch: { priority: 'high' },
        },
      ],
    }).success,
    true,
  );
});

test('agentLoginProgressSchema enforces ISO-8601 expiresAt timestamps', () => {
  for (const badTs of ['not-a-date', '2026-12-02', '2026-13-45T99:99:99Z', '   ']) {
    assert.equal(
      agentLoginProgressSchema.safeParse({ status: 'waiting_user', expiresAt: badTs }).success,
      false,
      `should reject invalid expiresAt: ${badTs}`,
    );
  }

  for (const goodTs of ['2026-12-02T14:50:00.000Z', ' 2026-12-02T22:50:00+08:00 ']) {
    const parsed = agentLoginProgressSchema.safeParse({ status: 'waiting_user', expiresAt: goodTs });
    assert.equal(parsed.success, true, `should accept ISO-8601 expiresAt: ${goodTs}`);
    if (parsed.success) {
      assert.equal(parsed.data.expiresAt, goodTs.trim());
    }
  }
});

test('assistantRunResultSchema enforces unique proposal IDs and cardRef IDs', () => {
  const defaults = assistantRunResultSchema.safeParse({});
  assert.equal(defaults.success, true);
  if (defaults.success) {
    assert.deepEqual(defaults.data, { reply: '', cardRefs: [], drafts: [], proposals: [] });
  }

  const dupProposals = assistantRunResultSchema.safeParse({
    reply: '分析完成',
    proposals: [
      {
        id: 'p1',
        type: 'archive_card',
        cardId: VALID_UUID_1,
        cardTitle: '卡片 A',
        summary: '归档卡片 A',
      },
      {
        id: ' p1 ',
        type: 'archive_card',
        cardId: VALID_UUID_2,
        cardTitle: '卡片 B',
        summary: '归档卡片 B',
      },
    ],
  });
  assert.equal(dupProposals.success, false);
  if (!dupProposals.success) {
    assert.match(dupProposals.error.issues[0]?.message ?? '', /Proposal IDs must be unique/);
  }

  const dupRefs = assistantRunResultSchema.safeParse({
    reply: '分析完成',
    cardRefs: [
      { cardId: VALID_UUID_1, title: '卡片 A', status: 'open' },
      { cardId: VALID_UUID_1, title: '卡片 A 重复', status: 'open' },
    ],
  });
  assert.equal(dupRefs.success, false);
  if (!dupRefs.success) {
    assert.match(dupRefs.error.issues[0]?.message ?? '', /Referenced card IDs must be unique/);
  }

  const validProgress = assistantRunProgressSchema.safeParse({
    status: 'succeeded',
    result: {
      reply: '已整理',
      cardRefs: [
        { cardId: VALID_UUID_1, title: '卡片 A', status: 'open' },
        { cardId: VALID_UUID_2, title: '卡片 B', status: 'done' },
      ],
      proposals: [
        {
          id: 'p1',
          type: 'archive_card',
          cardId: VALID_UUID_2,
          cardTitle: '卡片 B',
          summary: '归档卡片 B',
        },
        {
          id: 'p2',
          type: 'update_card',
          cardId: VALID_UUID_1,
          cardTitle: '卡片 A',
          summary: '调整优先级',
          patch: { priority: 'high' },
        },
      ],
    },
  });
  assert.equal(validProgress.success, true);
});

test('project, agent, comment, status, and processing schemas enforce strict contracts', () => {
  const proj = projectCreateSchema.safeParse({ name: '  Slate  ' });
  assert.equal(proj.success, true);
  if (proj.success) {
    assert.equal(proj.data.name, 'Slate');
    assert.equal(proj.data.description, '');
    assert.equal(proj.data.rootPath, '');
    assert.equal(proj.data.parallelMode, 'auto');
  }
  assert.equal(projectCreateSchema.safeParse({ name: 'Slate', defaultAgentId: 'not-a-uuid' }).success, false);
  assert.equal(projectUpdateSchema.safeParse({ defaultAgentId: null, parallelMode: 'worktree' }).success, true);
  assert.equal(projectUpdateSchema.safeParse({ unknown: 1 }).success, false);

  assert.equal(agentRegisterSchema.safeParse({ name: 'Codex', driver: 'codex', projectId: null }).success, true);
  assert.equal(agentRegisterSchema.safeParse({ name: 'Pi Agent', driver: 'pi-agent', projectId: null }).success, true);
  assert.equal(agentRegisterSchema.safeParse({ name: 'Codex', driver: 'invalid-driver' }).success, false);
  assert.equal(agentUpdateSchema.safeParse({ enabled: false, projectId: VALID_UUID_1 }).success, true);

  assert.equal(cardStatusChangeSchema.safeParse({ status: 'done', position: 0, note: '已完成' }).success, true);
  assert.equal(cardStatusChangeSchema.safeParse({ status: 'done', position: -1 }).success, false);
  assert.equal(cardStatusChangeSchema.safeParse({ status: 'review' }).success, false);

  assert.equal(commentCreateSchema.safeParse({ text: '   ' }).success, false);
  const okComment = commentCreateSchema.safeParse({ text: ' 请验收 ', mentions: [VALID_UUID_1] });
  assert.equal(okComment.success, true);
  if (okComment.success) {
    assert.equal(okComment.data.text, '请验收');
  }

  const okProc = processingReportSchema.safeParse({ eventId: VALID_UUID_1, branch: 'slate/abc/codex' });
  assert.equal(okProc.success, true);
  if (okProc.success) {
    assert.equal(okProc.data.activityText, '');
  }
  assert.equal(processingReportSchema.safeParse({ eventId: 'bad-id' }).success, false);

  assert.equal(processingClearSchema.safeParse({}).success, true);
  assert.equal(
    processingClearSchema.safeParse({ eventId: VALID_UUID_1, outcome: 'no_write', summary: '未写入卡片' }).success,
    true,
  );
  assert.equal(processingClearSchema.safeParse({ outcome: 'invalid-outcome' }).success, false);

  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '架构盘点报告',
      filename: 'architecture.md',
      content: '# Overview\n\n细节说明',
      summary: '已完成只读盘点',
    }).success,
    true,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '架构图',
      attachmentId: VALID_UUID_1,
    }).success,
    true,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '冲突参数',
      content: '# hi',
      attachmentId: VALID_UUID_1,
    }).success,
    false,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '空正文',
      content: '   ',
    }).success,
    false,
  );
  assert.equal(
    cardOutputInputSchema.safeParse({
      label: '仅传文件名无正文',
      filename: 'a.md',
    }).success,
    false,
  );
});

test('cardCreateSchema and assistantRunCreateSchema validate attachmentIds UUIDs and 20-item limit', () => {
  const validCard = cardCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    title: '带附件的任务',
    attachmentIds: [VALID_UUID_1, VALID_UUID_2],
  });
  assert.equal(validCard.success, true);
  if (validCard.success) {
    assert.deepEqual(validCard.data.attachmentIds, [VALID_UUID_1, VALID_UUID_2]);
  }

  const badCardAttachment = cardCreateSchema.safeParse({
    projectId: VALID_UUID_1,
    title: '非法附件 ID',
    attachmentIds: ['not-a-uuid'],
  });
  assert.equal(badCardAttachment.success, false);

  const tooManyAttachments = Array.from(
    { length: 21 },
    (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  );
  assert.equal(
    cardCreateSchema.safeParse({ projectId: VALID_UUID_1, title: '超出上限', attachmentIds: tooManyAttachments })
      .success,
    false,
  );
  assert.equal(
    assistantRunCreateSchema.safeParse({
      projectId: VALID_UUID_1,
      agentId: VALID_UUID_2,
      kind: 'card_draft',
      prompt: '按截图建卡',
      attachmentIds: tooManyAttachments,
    }).success,
    false,
  );
  assert.equal(
    assistantRunCreateSchema.safeParse({
      projectId: VALID_UUID_1,
      agentId: VALID_UUID_2,
      kind: 'card_draft',
      prompt: '按截图建卡',
      attachmentIds: [VALID_UUID_1],
    }).success,
    true,
  );

  // Comment attachments: allow image-only comment, reject blank text without attachments, cap at 10
  assert.equal(commentCreateSchema.safeParse({ text: '', attachmentIds: [VALID_UUID_1] }).success, true);
  assert.equal(commentCreateSchema.safeParse({ text: '   ', attachmentIds: [] }).success, false);
  assert.equal(
    commentCreateSchema.safeParse({ text: '贴图', attachmentIds: tooManyAttachments.slice(0, 11) }).success,
    false,
  );

  // Attachment clone schema validates projectId + 1..20 UUIDs
  assert.equal(
    attachmentCloneSchema.safeParse({ projectId: VALID_UUID_1, attachmentIds: [VALID_UUID_2] }).success,
    true,
  );
  assert.equal(attachmentCloneSchema.safeParse({ projectId: VALID_UUID_1, attachmentIds: [] }).success, false);
  assert.equal(
    attachmentCloneSchema.safeParse({ projectId: VALID_UUID_1, attachmentIds: tooManyAttachments }).success,
    false,
  );
});

test('cardUpdateSchema validates expectedVersion and checklistOps incremental operations', () => {
  const validOps = cardUpdateSchema.safeParse({
    expectedVersion: 3,
    checklistOps: [
      { op: 'add', text: '新增验证项' },
      { op: 'update', id: 'c1', done: true },
      { op: 'remove', id: 'c2' },
    ],
    summary: '局部勾选并补充清单',
  });
  assert.equal(validOps.success, true);

  // Reject combining full checklist with checklistOps
  const both = cardUpdateSchema.safeParse({
    checklist: [{ id: 'c1', text: '全量项', done: false }],
    checklistOps: [{ op: 'update', id: 'c1', done: true }],
  });
  assert.equal(both.success, false);

  // Reject update op with neither text nor done
  const emptyUpdateOp = cardUpdateSchema.safeParse({
    checklistOps: [{ op: 'update', id: 'c1' }],
  });
  assert.equal(emptyUpdateOp.success, false);

  // Reject non-positive expectedVersion
  assert.equal(cardUpdateSchema.safeParse({ expectedVersion: 0, title: 'x' }).success, false);
  assert.equal(cardUpdateSchema.safeParse({ expectedVersion: -2, title: 'x' }).success, false);
});

test('cardRunStepsAppendSchema and processing schemas validate runId and structured step bounds', () => {
  const validAppend = cardRunStepsAppendSchema.safeParse({
    runId: VALID_UUID_1,
    eventId: VALID_UUID_2,
    steps: [
      { kind: 'slate', title: '调用 slate read（读取卡片）', detail: 'slate read' },
      { kind: 'command', title: '执行命令', detail: 'pnpm test', at: '2026-12-05T12:00:00.000Z' },
    ],
  });
  assert.equal(validAppend.success, true);

  assert.equal(cardRunStepsAppendSchema.safeParse({ runId: VALID_UUID_1, steps: [] }).success, false);
  assert.equal(
    cardRunStepsAppendSchema.safeParse({
      runId: 'not-a-uuid',
      steps: [{ kind: 'tool', title: '读取文件' }],
    }).success,
    false,
  );
  assert.equal(
    cardRunStepsAppendSchema.safeParse({
      runId: VALID_UUID_1,
      steps: [{ kind: 'unknown', title: '读取文件' }],
    }).success,
    false,
  );

  assert.equal(processingReportSchema.safeParse({ runId: VALID_UUID_1, activityText: '执行中' }).success, true);
  assert.equal(processingReportSchema.safeParse({ runId: 'bad-id', activityText: '执行中' }).success, false);
  assert.equal(processingClearSchema.safeParse({ runId: VALID_UUID_1, outcome: 'completed' }).success, true);
  assert.equal(processingClearSchema.safeParse({ runId: 'bad-id', outcome: 'completed' }).success, false);
});

test('localDirectoryPickSchema validates optional initialPath and rejects unknown keys', () => {
  assert.equal(localDirectoryPickSchema.safeParse({}).success, true);
  const trimmed = localDirectoryPickSchema.safeParse({ initialPath: '  ~/Documents/slate  ' });
  assert.equal(trimmed.success, true);
  if (trimmed.success) {
    assert.equal(trimmed.data.initialPath, '~/Documents/slate');
  }
  assert.equal(localDirectoryPickSchema.safeParse({ initialPath: 'x'.repeat(1001) }).success, false);
  assert.equal(localDirectoryPickSchema.safeParse({ extra: 1 }).success, false);
});

test('agentConfigSchema validates model/effort/provider and normalizes empty strings', () => {
  const parsed = agentConfigSchema.parse({
    model: ' gpt-5.4 ',
    effort: 'high',
    provider: ' openai-codex ',
  });
  assert.deepEqual(parsed, { model: 'gpt-5.4', effort: 'high', provider: 'openai-codex' });

  const cleared = agentConfigSchema.parse({ model: '   ', effort: '', provider: '' });
  assert.deepEqual(cleared, { model: undefined, effort: undefined, provider: undefined });

  assert.equal(agentConfigSchema.safeParse({ effort: 'ultra' }).success, false);
  assert.equal(agentConfigSchema.safeParse({ model: 'o3', unknownKey: 1 }).success, false);

  assert.equal(
    agentUpdateSchema.safeParse({ name: 'Codex Fast', config: { model: 'gpt-5.4', effort: 'low' } }).success,
    true,
  );
  assert.equal(
    agentSpawnSchema.safeParse({ driver: 'pi-agent', name: 'Pi', config: { provider: 'anthropic', model: 'opus' } })
      .success,
    true,
  );
});
