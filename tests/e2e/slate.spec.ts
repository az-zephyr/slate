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
