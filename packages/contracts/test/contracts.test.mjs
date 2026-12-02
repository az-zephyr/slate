import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agentLoginProgressSchema,
  agentPresenceReportSchema,
  assistantProposalApplySchema,
  assistantRunCreateSchema,
  assistantRunStreamSchema,
  cardCreateSchema,
  cardDecisionCreateSchema,
  cardDecisionResolveSchema,
  cardOutputInputSchema,
  cardUpdateSchema,
  checklistSchema,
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
    assert.match(exactDup.error.issues[0]?.message ?? '', /清单项 ID 不能重复/);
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
    assert.equal(createOk.data.status, 'todo');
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
