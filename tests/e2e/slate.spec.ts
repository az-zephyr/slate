import { expect, test } from '@playwright/test';

const API_PORT = process.env.SLATE_E2E_API_PORT?.trim() || '3101';
const API = `http://127.0.0.1:${API_PORT}/v1`;

test('V2 kanban: out-of-the-box board, @ mention routing, and live agent collaboration', async ({ page, request }) => {
  // Register Codex and Antigravity agents
  const codexReg = await (await request.post(`${API}/agents`, { data: { name: 'Codex', driver: 'codex' } })).json();
  const agyReg = await (
    await request.post(`${API}/agents`, { data: { name: 'Antigravity', driver: 'antigravity' } })
  ).json();

  await page.goto('/');
  const projectTrigger = page.getByRole('button', { name: '切换或管理工作空间' });
  await expect(projectTrigger).toBeVisible();
  await expect(projectTrigger).toContainText('默认项目');

  // Release a blank card onto the wall, then submit the inline draft.
  const slot = page.getByRole('button', { name: /拖到看板/ });
  await slot.dragTo(page.locator('.wall-surface'), { targetPosition: { x: 480, y: 210 } });
  await expect(page.getByRole('dialog', { name: '新建任务卡片' })).toHaveCount(0);
  const draftCard = page.getByRole('form', { name: '新建任务卡片' });
  await expect(draftCard.getByRole('textbox', { name: '任务标题' })).toBeFocused();
  const origin = await page.locator('.draft-position').boundingBox();
  await draftCard.getByRole('textbox', { name: '任务标题' }).fill('搭建 V2 协同看板');
  await draftCard.getByRole('textbox', { name: '任务标题' }).press('Enter');
  await expect(draftCard).toHaveCount(0);

  // Open the newly created card from the wall and set Codex as its default agent
  const heading = page.getByRole('heading', { name: '搭建 V2 协同看板' });
  await expect(heading).toBeVisible();
  const saved = await page.locator('.card-wall-grid > div').filter({ has: heading }).boundingBox();
  expect(saved).toMatchObject({ x: origin?.x, y: origin?.y, width: origin?.width });
  await heading.click();
  const drawer = page.getByRole('dialog', { name: '任务卡片详情' });
  await expect(drawer.getByRole('heading', { name: '搭建 V2 协同看板' })).toBeVisible();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('未完成');
  await drawer.getByRole('combobox', { name: '卡片默认 Agent' }).click();
  await page
    .getByRole('listbox', { name: '卡片默认 Agent' })
    .getByRole('option', { name: 'Codex', exact: true })
    .click();
  const defaultAgent = drawer.getByRole('combobox', { name: '卡片默认 Agent' });
  await expect(defaultAgent).toHaveText('Codex');
  await expect(defaultAgent.locator('.agent-select-avatar')).toBeVisible();
  await expect(page).toHaveURL(/#card=[0-9a-f-]{36}$/);

  const cardId = new URL(page.url()).hash.slice(6);

  // Human starts execution -> explicit POST /start wakes card default agent Codex without changing status
  await drawer.getByRole('button', { name: '执行', exact: true }).click();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('未完成');

  const eventsAfterStart = await (
    await request.get(`${API}/events?cardId=${cardId}`, {
      headers: { authorization: `Bearer ${codexReg.token}` },
    })
  ).json();
  const startEvent = eventsAfterStart.events.find((ev: { type: string }) => ev.type === 'agent_start_requested');
  expect(startEvent?.data.targetActorIds).toEqual([codexReg.agent.id]);
  expect(startEvent?.data.routingReason).toBe('start');

  // Simulate Codex editing card doc via API (agents cannot change status)
  await request.patch(`${API}/cards/${cardId}`, {
    headers: { authorization: `Bearer ${codexReg.token}` },
    data: {
      body: '## 架构方案\n由 Codex 自动补充。',
      checklist: [{ id: 'c1', text: '完成接口联调', done: true }],
    },
  });
  const agentStatusRes = await request.post(`${API}/cards/${cardId}/status`, {
    headers: { authorization: `Bearer ${codexReg.token}` },
    data: { status: 'done' },
  });
  expect(agentStatusRes.status()).toBe(403);

  // SSE updates UI without reload
  await expect(drawer.getByText('由 Codex 自动补充。')).toBeVisible();
  await expect(drawer.getByText('完成接口联调')).toBeVisible();

  await request.post(`${API}/cards/${cardId}/comments`, {
    headers: { authorization: `Bearer ${agyReg.token}` },
    data: { text: '已看到 Codex 的方案，补充前端联调记录。' },
  });
  await expect(drawer.getByText('已看到 Codex 的方案，补充前端联调记录。')).toBeVisible();

  // Human uses @ autocomplete in Issue comment box
  const composer = drawer.getByPlaceholder(/写下评论/);
  await composer.fill('@Anti');
  await drawer
    .getByRole('listbox', { name: '选择要指派的 Agent' })
    .getByRole('option', { name: /Antigravity/ })
    .click();
  // The selected agent is a separate chip, not part of the editable comment text.
  await expect(drawer.getByText('@Antigravity', { exact: true })).toBeVisible();
  await expect(composer).toHaveValue('');
  await composer.pressSequentially('再微调下间距');
  const commentUrl = `${API}/cards/${cardId}/comments`;
  const captureComment = () =>
    page.waitForResponse(r => r.url().endsWith(`/cards/${cardId}/comments`) && r.request().method() === 'POST');
  const sent = captureComment();
  await drawer.getByRole('button', { name: '发表评论' }).click();
  const sentComment = drawer.getByRole('article').filter({ hasText: '再微调下间距' });
  await expect(sentComment.getByText('@Antigravity', { exact: true })).toBeVisible();
  await expect(composer).toHaveValue('');
  await expect(sentComment.getByText('Antigravity · 等待响应')).toBeVisible();

  // A nested follow-up must wake the author of the direct reply, even when the card defaults to Codex.
  const humanComment = await (await sent).json();
  const agentReply = await (
    await request.post(commentUrl, {
      headers: { authorization: `Bearer ${agyReg.token}` },
      data: { text: '间距调整好了，需要同步窄屏吗？', replyTo: humanComment.id },
    })
  ).json();
  const agentRow = drawer.getByRole('article').filter({ hasText: '间距调整好了，需要同步窄屏吗？' });
  await agentRow.getByRole('button', { name: '回复', exact: true }).click();
  await agentRow.getByPlaceholder('写下回复').fill('请同步窄屏');
  const followup = captureComment();
  await agentRow.getByRole('button', { name: '发送回复' }).click();
  const reply = await (await followup).json();
  expect(reply.data.replyTo).toBe(agentReply.id);
  expect(reply.data.targetActorIds).toEqual([agyReg.agent.id]);
  await expect(
    drawer.getByRole('article').filter({ hasText: '请同步窄屏' }).getByRole('button', { name: '回复 @Antigravity' }),
  ).toBeVisible();

  // Human approves card via custom Select combobox (review -> done)
  await drawer.getByRole('combobox', { name: '卡片状态' }).click();
  await page.getByRole('listbox', { name: '卡片状态' }).getByRole('option', { name: '已完成' }).click();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('已完成');
});

test('V2 card wall: structured decision badge & resolve, explicit stop, and done does not stop running agent', async ({
  page,
  request,
}) => {
  const claudeReg = await (
    await request.post(`${API}/agents`, { data: { name: 'Claude', driver: 'claude-code' } })
  ).json();
  const projects = (await (await request.get(`${API}/projects`)).json()) as Array<{ id: string }>;
  const projectId = projects[0]!.id;

  const cardTitle = '决策确认与显式止停验证';
  const card = await (
    await request.post(`${API}/cards`, {
      data: {
        projectId,
        title: cardTitle,
        status: 'open',
        defaultAgentId: claudeReg.agent.id,
      },
    })
  ).json();

  await page.goto('/');
  const wallGrid = page.locator('.card-wall-grid');
  const wallCard = wallGrid.locator('.kanban-card', { hasText: cardTitle });
  await expect(wallCard).toBeVisible();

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

  // SSE updates both board card badge, wall signal chip, and bottom status bar pill without reload
  await expect(wallCard).toHaveClass(/needs-decision/);
  await expect(wallCard.locator('.decision-pill')).toHaveText('待确认');
  const statusBar = page.getByRole('contentinfo', { name: '工作空间与看板状态栏' });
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

  // Pending decision UI and badges clear; resolved decision stays folded in decisions section without polluting comments
  await expect(decisionSection).not.toBeVisible();
  await expect(statusDecisionPill).not.toBeVisible();
  await expect(wallCard.locator('.decision-pill')).toHaveCount(0);
  await expect(drawer.getByText('【已拍板：静态 Token】')).toHaveCount(0);

  const resolvedToggle = drawer.getByRole('button', { name: '已拍板决策 (1)' });
  await expect(resolvedToggle).toBeVisible();
  await resolvedToggle.click();
  await expect(drawer.locator('.resolved-decision-choice')).toHaveText('静态 Token');
  await expect(drawer.locator('.resolved-decision-note')).toHaveText('先用 Token，方便 CLI 联调');

  const eventsAfterResolve = await (
    await request.get(`${API}/events?cardId=${card.id}`, {
      headers: { authorization: `Bearer ${claudeReg.token}` },
    })
  ).json();
  const resolveEvent = eventsAfterResolve.events.find(
    (ev: { type: string; data: { selectedOptionId?: string } }) =>
      ev.type === 'decision_resolved' && ev.data.selectedOptionId === 'token',
  );
  expect(resolveEvent?.data.selectedOptionLabel).toBe('静态 Token');
  expect(resolveEvent?.data.note).toBe('先用 Token，方便 CLI 联调');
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
  await expect(drawer.getByRole('button', { name: '一键停止', exact: true })).toBeVisible();
  await expect(wallCard).toHaveClass(/is-running/);

  // Human marks card done -> strictly a human marker, running agent stays active
  await drawer.getByRole('combobox', { name: '卡片状态' }).click();
  await page.getByRole('listbox', { name: '卡片状态' }).getByRole('option', { name: '已完成' }).click();
  await expect(drawer.getByRole('combobox', { name: '卡片状态' })).toContainText('已完成');
  await expect(stopButton).toBeVisible();

  // Explicit stop halts the running agent cleanly
  await stopButton.click();
  await expect(stopButton).not.toBeVisible();

  const eventsAfterStop = await (
    await request.get(`${API}/events?cardId=${card.id}`, {
      headers: { authorization: `Bearer ${claudeReg.token}` },
    })
  ).json();
  const stopEvent = eventsAfterStop.events.find(
    (ev: { type: string; data: { agentId?: string } }) =>
      ev.type === 'agent_stop_requested' && ev.data.agentId === claudeReg.agent.id,
  );
  expect(stopEvent?.data.targetActorIds).toEqual([claudeReg.agent.id]);
  expect(stopEvent?.data.routingReason).toBe('stop');

  const cardAfterStop = await (await request.get(`${API}/cards/${card.id}`)).json();
  const claudeParticipant = cardAfterStop.participants.find(
    (p: { agentId: string }) => p.agentId === claudeReg.agent.id,
  );
  expect(claudeParticipant?.lastOutcome).toBe('stopped');
  expect(claudeParticipant?.processing).toBe(false);
});
