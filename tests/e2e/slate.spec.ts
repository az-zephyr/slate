import { expect, test } from '@playwright/test';

const API = 'http://127.0.0.1:3101/v1';

test('V2 kanban: out-of-the-box board, @ mention routing, and live agent collaboration', async ({ page, request }) => {
  // Register Codex and Antigravity agents
  const codexReg = await (await request.post(`${API}/agents`, { data: { name: 'Codex', driver: 'codex' } })).json();
  const agyReg = await (
    await request.post(`${API}/agents`, { data: { name: 'Antigravity', driver: 'antigravity' } })
  ).json();

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '默认项目' })).toBeVisible();

  // Open create card modal and create a card with @Codex + @Antigravity
  await page.getByRole('button', { name: '新建任务' }).click();
  await page.getByPlaceholder('一句明确的目标或想法即可').fill('搭建 V2 协同看板');
  await page.getByRole('button', { name: /@Codex/ }).click();
  await page.getByRole('button', { name: /@Antigravity/ }).click();
  await page.getByRole('button', { name: '创建卡片' }).click();

  // Card drawer opens automatically
  await expect(page.getByRole('heading', { name: '搭建 V2 协同看板' })).toBeVisible();

  // Simulate Codex editing card doc & pushing to review via API
  const cardId = new URL(page.url()).hash.slice(6);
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
  await expect(page.getByText('由 Codex 自动补充。')).toBeVisible();
  await expect(page.getByLabel('卡片状态')).toHaveValue('review');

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
  await expect(page.getByText('已看到 Codex 推到待验收，补充前端联调记录。')).toBeVisible();

  // Human uses @ autocomplete in Issue comment box
  const composer = page.getByPlaceholder(/写下你的评论/);
  await composer.fill('@Anti');
  await page
    .getByRole('listbox', { name: '选择要 @ 的 Agent' })
    .getByRole('button', { name: /Antigravity/ })
    .click();
  await composer.type('再微调下间距');
  await page.getByRole('button', { name: '发表评论' }).click();
  await expect(page.getByText('@Antigravity 再微调下间距')).toBeVisible();
});
