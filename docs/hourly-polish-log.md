# Slate 每小时自动优化清单与进度日志

本文件由每小时后台定时自动化（`Slate Hourly Polish`）读取与维护，用于跨会话衔接优化进度、避免重复劳动，并记录近期改动与验证结果。

## 执行护栏（每轮必读）

1. **分支隔离**：仅在 `auto/hourly-polish` 分支工作。若当前分支不是 `auto/hourly-polish` 或存在未提交脏改动，请先检查原因；切勿在 `main` 上直接提交，切勿执行 `git push`。
2. **单轮小步闭环**：每小时只聚焦 **1 个明确、高价值、可独立验证的细节优化项**（避免大面积无约束改动）。
3. **优先方向**（按轮次均衡推进）：
   - 功能细节打磨与边界 Bug 修复（`apps/api`、`apps/agent`、`scripts/slate-cli.mjs`）
   - UI 与交互体验优化（`apps/web`：键盘操作、空态/错误态、反馈细节、排版与无障碍）
   - 代码结构重构与性能优化（按业务职责扁平拆分超长文件、优化渲染/查询/轮询效率；遵循 `AGENTS.md` 局部性优先原则，不为少量样板做跨文件过度抽象）
   - 类型安全与工程/文档完善（`packages/contracts`、严格类型收窄、单测补充、`README.md` / `docs/architecture.md` 同步）
4. **质量门禁**：提交前必须全部通过：
   - `pnpm check`（依次执行 Biome `lint` + `typecheck` + `test`）
   - `pnpm build`
   若修改涉及核心交互或路由，视情况补充或运行相关测试；若门禁失败且无法在当轮修复，回滚代码改动并仅在下方“阻塞/待人工确认”中记录原因。
5. **提交规范**：遵循根目录 `AGENTS.md`，使用**英文 Conventional Commits**（例如 `fix(web): clear input draft when closing card drawer`），并同步更新本文件的“已完成日志”与“候选清单”。
6. **日志瘦身与按天归档**：为避免本文件持续膨胀影响上下文：
   - **候选优化池仅保留未完成项（`- [ ]`）**：每轮完成后直接从候选池移除对应条目，不再堆积 `- [x]`；
   - **已完成日志仅保留当日（`Asia/Shanghai`）记录且精简摘要**：每条“优化内容”控制在 1～2 句核心改动即可（细节由代码与 Git 历史承载）；若表格中存在早于当日的历史记录，将其按日期（`YYYY-MM-DD`）整天迁入 `docs/hourly-polish-archive/YYYY-MM-DD.md`（若对应日期文件已存在则追加去重），日常巡检无需读取 `docs/hourly-polish-archive/` 目录。
7. **禁止事项**：不得修改 `.env`、`.local/`、`_previews/`，不得引入不必要的第三方依赖，不得改动已有数据库迁移文件的历史 SQL（如需变更应按约定处理或记录待人工确认）。

---

## 候选优化池（仅保留未完成项）

> 每轮可从下方挑选 1 项，或在巡检代码时发现更具体、更高价值的细节后补充进来并优先完成；完成后直接从本节移除。

- [ ] **结构与性能**：抽取 `apps/web/src/AgentDrawer.tsx` 中重复的 `pending/error/onRefresh` 异步操作封装
- [ ] **结构与性能**：优化 `apps/api/src/domain/cards/queries.ts` 中 `getCardDetail` 复用已查询的 `card_participants` 租约与参与者元数据，消除存在 `targetActorIds` 时的重复 `card_participants` 查询与冗余 `agents` 查询
- [ ] **功能与边界**：加固 `scripts/slate-cli.mjs` 中 `ask` 命令对非对象/`null`/空 `label` 选项与非法 `list --status` 参数的本地校验，避免运行时抛 `TypeError` 并补充 `scripts/slate-cli.test.mjs` 边界单测
- [ ] **UI 与交互**：优化 `apps/web/src/App.tsx` 看板拖拽 `moveCard` 跳过同列投放的冗余 `POST /cards/:id/status` 与 `loadAll()` 请求
- [ ] **类型与文档**：修复 `tests/e2e/slate.spec.ts` 中滞后于新版 `ProjectMenu` 与自定义 `Select` 控件的旧定位器（`heading` / `toHaveValue` 以及看板 `<h3>` 与抽屉 `<h2>` 标题严格模式冲突），并在支持本地端口绑定与 Chrome 启动的环境运行 `pnpm test:e2e` 验证
- [ ] **结构与性能**：优化 `apps/api/src/domain/agents.ts` 中 `registerAgent`/`updateAgent` 全表拉取 `listAgents(pool)` 再 `.find()` 的冗余查询，支持按 `agentId` 定向读取单条 `AgentInfo`，并将 `reportPresence` 尾部的登录请求查询合入同一事务减少心跳往返
- [ ] **结构与性能**：消除 `apps/web/src/App.tsx` 首次加载在 `selectedProjectId` 从空串初始化为首个项目 ID 时触发的二次全量 `loadAll()`（`/projects`+`/agents`+`/cards`）重复请求，并让切换已有项目仅刷 `/cards`
- [ ] **UI 与交互**：为 `apps/web/src/App.tsx` 的搜索框补充 `Escape` 快速清空交互与错误横幅重试防连点状态
- [ ] **UI 与交互**：修复 `apps/web/src/CardDrawer.tsx` 中 `saveTitle` / `saveBody` 在请求前退出编辑态导致保存失败时丢失草稿的问题，并补齐 `maxLength` 与保存态反馈
- [ ] **功能与边界**：为 `apps/web/src/CardDrawer.tsx` 的 `patchCard` / `runCardMutation` 补充卡片切换序号校验，避免切换 `cardId` 时旧卡片写请求回包覆盖新卡片详情
- [ ] **功能与边界**：为 `apps/api/src/domain/assistant.ts` 中 `claimNextAssistantRun` 的排队查询补充 `rowid ASC` 同毫秒平手排序，消除同毫秒建单时的队列乱序与 `slate-api.test.ts` 偶发失败
- [ ] **功能与边界**：修复 `apps/api/src/domain/cards/decisions.ts` 中 `resolveCardDecision` 在 `wakeAgent: true` 时未校验目标 Agent 是否启用且仍归属当前项目的问题，与 `addComment` 路由隔离保持一致并补单测
- [ ] **功能与边界**：为 `apps/api/src/domain/cards/shared.ts` 中 `resolveMentionAgents` 补充已停用 Agent 校验，避免 `@` 提及已停用 Agent 后在评论中残留永久 `pending` 响应状态
- [ ] **功能与边界**：加固 `apps/agent/src/local.ts` 中 `resolveUserPath` 对 `~//` 前缀改用 `path.join(homedir(), ...)` 避免回落根目录 `/`，并让 `apps/api/src/config.ts` 的 `SLATE_SANDBOX` 支持 `~/` 展开
- [ ] **类型与文档**：为 `packages/contracts/src/index.ts` 的 `assistantProposalApplySchema` 补充 `actions` ID 唯一性校验与对应契约单测，与 `assistantRunResultSchema` 保持一致
- [ ] **功能与边界**：修复 `apps/agent/src/local.ts` 中 `ensureCredential` 复用本地凭据时未校验 `options.projectId` 匹配的问题，避免带 `--project` 启动时误复用其他项目或全局凭据
- [ ] **类型与文档**：为 `apps/agent/src/watch.ts` 的 `watchEvents`（SSE 断线重连、指令路由与 stale 定时器清理）与 `apps/agent/src/presence.ts` 的 `AgentPresenceReporter` 补齐单元测试
- [ ] **类型与文档**：为 `apps/agent/src/assistant/parser.ts` 补充 `parseAssistantOutput` 降级草稿生成、损坏 fenced JSON 回退与空 `update_card` patch 过滤等边界单元测试

---

## 已完成优化日志（仅保留当日记录，历史按天归档于 `docs/hourly-polish-archive/YYYY-MM-DD.md`）

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-03 00:09 | 代码结构重构与性能优化 | 将 `apps/agent/src/assistant.ts`（711→244 行）按职责扁平拆出 `assistant/prompt.ts` 与 `assistant/parser.ts`（保留原入口导出兼容）；为 `AssistantRunner.drain()` 补齐单飞 `drainPromise` 串行锁与 `stop()` 拉取竞态取消兜底，并新增 `apps/agent/test/assistant-runner.test.ts` 单测 | `pnpm check` / `pnpm build` 全通过 | `refactor(agent): split assistant prompt and parser modules and serialize drain loop` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- （暂无）
