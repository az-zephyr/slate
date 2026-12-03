import { expect, test } from '@playwright/test';

const API = 'http://127.0.0.1:3101/v1';

test('V2 kanban: out-of-the-box board, @ mention routing, and live agent collaboration', async ({ page, request }) => {
  // Register Codex and Antigravity agents
  const codexReg = await (await request.post(`${API}/agents`, { data: { name: 'Codex', driver: 'codex' } })).json();
  const agyReg = await (
    await request.post(`${API}/agents`, { data: { name: 'Antigravity', driver: 'antigravity' } })
  ).json();

  await page.goto('/');
  const projectTrigger = page.getByRole('button', { name: '切换或管理项目' });
  await expect(projectTrigger).toBeVisible();
  await expect(projectTrigger).toContainText('默认项目');

  // Open create card modal (manual tab) and create a card with Codex as default agent
  await page.getByRole('button', { name: '新建任务' }).click();
  const createModal = page.getByRole('dialog', { name: '新建任务卡片' });
  await expect(createModal).toBeVisible();
  await createModal.getByRole('tab', { name: '手动表单' }).click();
  await createModal.getByPlaceholder(/一句明确的目标或想法即可/).fill('搭建 V2 协同看板');
  await createModal.getByRole('button', { name: 'Codex', exact: true }).click();
  await createModal.getByRole('button', { name: '创建卡片' }).click();

  // Card drawer opens automatically in todo state (avoid strict-mode conflict with board card <h3>)
  const drawer = page.getByRole('dialog', { name: '任务卡片详情' });
  await expect(drawer.getByRole('heading', { name: '搭建 V2 协同看板' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('待办');
  await expect(drawer.getByRole('combobox', { name: '卡片默认 Agent' })).toContainText('默认：Codex');
  await expect(page).toHaveURL(/#card=[0-9a-f-]{36}$/);

  const cardId = new URL(page.url()).hash.slice(6);

  // Human starts execution -> todo -> doing routes to card default agent Codex
  await drawer.getByRole('button', { name: '执行', exact: true }).click();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('进行中');

  const eventsAfterStart = await (
    await request.get(`${API}/events?cardId=${cardId}`, {
      headers: { authorization: `Bearer ${codexReg.token}` },
    })
  ).json();
  const startEvent = eventsAfterStart.events.find(
    (ev: { type: string; data: { toStatus?: string } }) => ev.type === 'status_changed' && ev.data.toStatus === 'doing',
  );
  expect(startEvent?.data.targetActorIds).toEqual([codexReg.agent.id]);
  expect(startEvent?.data.routingReason).toBe('default_agent');

  // Simulate Codex editing card doc & pushing to review via API
  await request.patch(`${API}/cards/${cardId}`, {
    headers: { authorization: `Bearer ${codexReg.token}` },
    data: {
      body: '## 架构方案\n由 Codex 自动补充。',
      checklist: [{ id: 'c1', text: '完成接口联调', done: true }],
    },
  });
  await request.post(`${API}/cards/${cardId}/status`, {
    headers: { authorization: `Bearer ${codexReg.token}` },
    data: { status: 'review', note: '接口已完成' },
  });

  // SSE updates UI without reload
  await expect(drawer.getByText('由 Codex 自动补充。')).toBeVisible();
  await expect(drawer.getByText('完成接口联调')).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('待验收');

  // Parallel Antigravity attempts review -> receives self-aware hint and posts extra comment
  const review2 = await (
    await request.post(`${API}/cards/${cardId}/status`, {
      headers: { authorization: `Bearer ${agyReg.token}` },
      data: { status: 'review' },
    })
  ).json();
  expect(review2.changed).toBe(false);
  expect(review2.hint).toContain('slate comment');

  await request.post(`${API}/cards/${cardId}/comments`, {
    headers: { authorization: `Bearer ${agyReg.token}` },
    data: { text: '已看到 Codex 推到待验收，补充前端联调记录。' },
  });
  await expect(drawer.getByText('已看到 Codex 推到待验收，补充前端联调记录。')).toBeVisible();

  // Human uses @ autocomplete in Issue comment box
  const composer = drawer.getByPlaceholder(/写下评论/);
  await composer.fill('@Anti');
  await drawer
    .getByRole('listbox', { name: '选择要 @ 的 Agent' })
    .getByRole('button', { name: /Antigravity/ })
    .click();
  await expect(composer).toHaveValue('@Antigravity ');
  await composer.pressSequentially('再微调下间距');
  await drawer.getByRole('button', { name: '发表评论' }).click();
  await expect(drawer.getByText('@Antigravity 再微调下间距')).toBeVisible();
  await expect(drawer.getByText('Antigravity · 等待响应')).toBeVisible();

  // Human approves card via custom Select combobox (review -> done)
  await drawer.getByRole('combobox', { name: '卡片状态' }).click();
  await page.getByRole('listbox', { name: '卡片状态' }).getByRole('option', { name: '已完成' }).click();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('已完成');
});

test('V2 kanban: structured decision badge & one-click resolve, and moving back to todo stops running agent', async ({
  page,
  request,
}) => {
  const claudeReg = await (
    await request.post(`${API}/agents`, { data: { name: 'Claude', driver: 'claude-code' } })
  ).json();
  const projects = (await (await request.get(`${API}/projects`)).json()) as Array<{ id: string }>;
  const projectId = projects[0]!.id;

  const cardTitle = '决策确认与移回待办止停验证';
  const card = await (
    await request.post(`${API}/cards`, {
      data: {
        projectId,
        title: cardTitle,
        status: 'doing',
        defaultAgentId: claudeReg.agent.id,
      },
    })
  ).json();

  await page.goto('/');
  const doingColumn = page.locator('section.col-doing');
  const todoColumn = page.locator('section.col-todo');
  const doingCard = doingColumn.locator('.kanban-card', { hasText: cardTitle });
  await expect(doingCard).toBeVisible();

  // Agent creates a structured decision (same API endpoint used by `slate ask`)
  const decisionRes = await request.post(`${API}/cards/${card.id}/decisions`, {
    headers: { authorization: `Bearer ${claudeReg.token}` },
    data: {
      question: '鉴权方案选择哪种实现？',
      context: '两种方案都兼容现有本地单人模式',
      options: [
        { id: 'session', label: '本地 Session', description: '零配置，开箱即用', recommended: true },
        { id: 'token', label: '静态 Token', description: '适合脚本直连' },
      ],
    },
  });
  expect(decisionRes.status()).toBe(201);

  // SSE updates both board card badge and bottom status bar pill without reload
  await expect(doingCard).toHaveClass(/needs-decision/);
  await expect(doingCard.locator('.decision-pill')).toHaveText('待确认');
  const statusBar = page.getByRole('contentinfo', { name: '项目与看板状态栏' });
  const statusDecisionPill = statusBar.getByRole('button', { name: /1 项待确认 · 点击处理/ });
  await expect(statusDecisionPill).toBeVisible();

  // Clicking the bottom status bar decision pill opens the target card drawer
  await statusDecisionPill.click();
  await expect(page).toHaveURL(new RegExp(`#card=${card.id}$`));
  const drawer = page.getByRole('dialog', { name: '任务卡片详情' });
  const decisionSection = drawer.getByRole('region', { name: '待你确认的决策' });
  await expect(decisionSection).toBeVisible();
  await expect(decisionSection.getByText('鉴权方案选择哪种实现？')).toBeVisible();
  await expect(decisionSection.getByText('两种方案都兼容现有本地单人模式')).toBeVisible();

  // Recommended option is pre-selected; human picks alternative option + note and resolves
  const sessionOption = decisionSection.getByRole('radio', { name: /本地 Session/ });
  const tokenOption = decisionSection.getByRole('radio', { name: /静态 Token/ });
  await expect(sessionOption).toHaveAttribute('aria-checked', 'true');
  await tokenOption.click();
  await expect(tokenOption).toHaveAttribute('aria-checked', 'true');
  await expect(sessionOption).toHaveAttribute('aria-checked', 'false');

  await decisionSection.getByPlaceholder('补充说明（可选）…').fill('先用 Token，方便 CLI 联调');
  await decisionSection.getByRole('button', { name: '确认并唤醒 @Claude' }).click();

  // Pending decision UI and badges clear; resolution comment wakes Claude
  await expect(decisionSection).not.toBeVisible();
  await expect(statusDecisionPill).not.toBeVisible();
  await expect(doingCard.locator('.decision-pill')).toHaveCount(0);
  await expect(drawer.getByText('【已拍板：静态 Token】 先用 Token，方便 CLI 联调')).toBeVisible();
  await expect(drawer.getByText('Claude · 等待响应')).toBeVisible();

  const eventsAfterResolve = await (
    await request.get(`${API}/events?cardId=${card.id}`, {
      headers: { authorization: `Bearer ${claudeReg.token}` },
    })
  ).json();
  const resolveEvent = eventsAfterResolve.events.find(
    (ev: { type: string; data: { selectedOptionId?: string } }) =>
      ev.type === 'comment' && ev.data.selectedOptionId === 'token',
  );
  expect(resolveEvent?.data.selectedOptionLabel).toBe('静态 Token');
  expect(resolveEvent?.data.targetActorIds).toEqual([claudeReg.agent.id]);
  expect(resolveEvent?.data.routingReason).toBe('reply');

  // Agent reports active processing on the card
  const processingRes = await request.post(`${API}/cards/${card.id}/processing`, {
    headers: { authorization: `Bearer ${claudeReg.token}` },
    data: { activityText: '正在按 Token 方案实现接口' },
  });
  expect(processingRes.status()).toBe(200);

  const stopButton = drawer.getByRole('button', { name: '停止', exact: true });
  await expect(drawer.getByText('正在按 Token 方案实现接口')).toBeVisible();
  await expect(stopButton).toBeVisible();
  await expect(doingCard).toHaveClass(/is-running/);

  // Human moves the card back to todo -> running agent is automatically stopped
  await drawer.getByRole('combobox', { name: '卡片状态' }).click();
  await page.getByRole('listbox', { name: '卡片状态' }).getByRole('option', { name: '待办' }).click();

  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('待办');
  await expect(stopButton).not.toBeVisible();
  await expect(drawer.getByText('卡片已移回待办，已自动停止')).toBeVisible();

  const todoCard = todoColumn.locator('.kanban-card', { hasText: cardTitle });
  await expect(todoCard).toBeVisible();
  await expect(todoCard).not.toHaveClass(/is-running/);

  const eventsAfterMoveTodo = await (
    await request.get(`${API}/events?cardId=${card.id}`, {
      headers: { authorization: `Bearer ${claudeReg.token}` },
    })
  ).json();
  const stopEvent = eventsAfterMoveTodo.events.find(
    (ev: { type: string; data: { agentId?: string; reason?: string } }) =>
      ev.type === 'agent_stop_requested' && ev.data.agentId === claudeReg.agent.id,
  );
  expect(stopEvent?.data.targetActorIds).toEqual([claudeReg.agent.id]);
  expect(stopEvent?.data.routingReason).toBe('stop');
  expect(stopEvent?.data.reason).toBe('moved_to_todo');

  const cardAfterMoveTodo = await (await request.get(`${API}/cards/${card.id}`)).json();
  const claudeParticipant = cardAfterMoveTodo.participants.find(
    (p: { agentId: string }) => p.agentId === claudeReg.agent.id,
  );
  expect(claudeParticipant?.state).toBe('paused');
  expect(claudeParticipant?.processing).toBe(false);
});

test('V2 kanban: card drawer preserves title/body drafts on save failure and guards card-switch races', async ({
  page,
  request,
}) => {
  const projects = (await (await request.get(`${API}/projects`)).json()) as Array<{ id: string }>;
  const projectId = projects[0]!.id;

  const parentCard = await (
    await request.post(`${API}/cards`, {
      data: {
        projectId,
        title: '草稿保护父卡片',
        body: '初始父卡片正文',
        status: 'todo',
      },
    })
  ).json();

  const childCard = await (
    await request.post(`${API}/cards`, {
      data: {
        projectId,
        parentId: parentCard.id,
        title: '切换目标子卡片',
        body: '子卡片独立正文',
        status: 'review',
      },
    })
  ).json();

  let failNextPatch = false;
  let releaseDelayedPatch: (() => void) | null = null;
  let delayedPatchStarted: (() => void) | null = null;
  let delayNextPatch = false;

  await page.route(`**/v1/cards/${parentCard.id}`, async route => {
    if (route.request().method() !== 'PATCH') {
      await route.continue();
      return;
    }
    if (failNextPatch) {
      failNextPatch = false;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: '模拟保存失败' }),
      });
      return;
    }
    if (delayNextPatch) {
      delayNextPatch = false;
      const response = await route.fetch();
      delayedPatchStarted?.();
      await new Promise<void>(resolve => {
        releaseDelayedPatch = resolve;
      });
      await route.fulfill({ response });
      return;
    }
    await route.continue();
  });

  let releaseDelayedStatus: (() => void) | null = null;
  let delayedStatusStarted: (() => void) | null = null;
  let delayNextStatus = false;

  await page.route(`**/v1/cards/${parentCard.id}/status`, async route => {
    if (route.request().method() !== 'POST' || !delayNextStatus) {
      await route.continue();
      return;
    }
    delayNextStatus = false;
    const response = await route.fetch();
    delayedStatusStarted?.();
    await new Promise<void>(resolve => {
      releaseDelayedStatus = resolve;
    });
    await route.fulfill({ response });
  });

  await page.goto(`/#card=${parentCard.id}`);
  const drawer = page.getByRole('dialog', { name: '任务卡片详情' });
  await expect(drawer.getByRole('heading', { name: '草稿保护父卡片' })).toBeVisible();

  // 1. Title save failure keeps edit input open and preserves draft until retry succeeds
  failNextPatch = true;
  await drawer.getByRole('heading', { name: '草稿保护父卡片' }).click();
  const titleInput = drawer.getByRole('textbox', { name: '卡片标题' });
  await titleInput.fill('草稿保护父卡片（新标题）');
  await titleInput.press('Enter');

  await expect(titleInput).toBeVisible();
  await expect(titleInput).toHaveValue('草稿保护父卡片（新标题）');
  await expect(drawer.getByRole('alert')).toContainText('模拟保存失败');

  await titleInput.press('Enter');
  await expect(titleInput).not.toBeVisible();
  await expect(drawer.getByRole('heading', { name: '草稿保护父卡片（新标题）' })).toBeVisible();

  // 2. Body save failure keeps textarea open and preserves draft until retry succeeds
  failNextPatch = true;
  await drawer.getByRole('button', { name: '编辑', exact: true }).click();
  const bodyTextarea = drawer.getByRole('textbox', { name: '任务正文' });
  await bodyTextarea.fill('不能丢失的长篇需求草稿');
  await drawer.getByRole('button', { name: '保存正文' }).click();

  await expect(bodyTextarea).toBeVisible();
  await expect(bodyTextarea).toHaveValue('不能丢失的长篇需求草稿');
  await expect(drawer.getByRole('alert')).toContainText('模拟保存失败');

  await drawer.getByRole('button', { name: '保存正文' }).click();
  await expect(bodyTextarea).not.toBeVisible();
  await expect(drawer.getByText('不能丢失的长篇需求草稿')).toBeVisible();

  // 3. Delayed PATCH on parent card does not overwrite child card after switching mid-flight
  const patchStartedPromise = new Promise<void>(resolve => {
    delayedPatchStarted = resolve;
  });
  delayNextPatch = true;
  await drawer.getByRole('combobox', { name: '优先级' }).click();
  await page.getByRole('listbox', { name: '优先级' }).getByRole('option', { name: '高优先' }).click();
  await patchStartedPromise;

  await drawer.getByRole('button', { name: /切换目标子卡片/ }).click();
  await expect(page).toHaveURL(new RegExp(`#card=${childCard.id}$`));
  await expect(drawer.getByRole('heading', { name: '切换目标子卡片' })).toBeVisible();
  await expect(drawer.getByText('子卡片独立正文')).toBeVisible();

  releaseDelayedPatch?.();
  await page.waitForTimeout(150);
  await expect(drawer.getByRole('heading', { name: '切换目标子卡片' })).toBeVisible();
  await expect(drawer.getByText('子卡片独立正文')).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('待验收');

  // 4. Delayed runCardMutation (status change) on parent card does not overwrite child card after switching
  await drawer.getByRole('button', { name: '← 返回父卡片' }).click();
  await expect(drawer.getByRole('heading', { name: '草稿保护父卡片（新标题）' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '优先级' })).toContainText('高优先');

  const statusStartedPromise = new Promise<void>(resolve => {
    delayedStatusStarted = resolve;
  });
  delayNextStatus = true;
  await drawer.getByRole('button', { name: '执行', exact: true }).click();
  await statusStartedPromise;

  await drawer.getByRole('button', { name: /切换目标子卡片/ }).click();
  await expect(drawer.getByRole('heading', { name: '切换目标子卡片' })).toBeVisible();

  releaseDelayedStatus?.();
  await page.waitForTimeout(150);
  await expect(drawer.getByRole('heading', { name: '切换目标子卡片' })).toBeVisible();
  await expect(drawer.getByText('子卡片独立正文')).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('待验收');

  // Verify the parent card's status mutation still persisted cleanly on the server
  const parentAfter = await (await request.get(`${API}/cards/${parentCard.id}`)).json();
  expect(parentAfter.status).toBe('doing');
  expect(parentAfter.priority).toBe('high');
});
