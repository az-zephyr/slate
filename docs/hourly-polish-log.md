# Slate 每小时自动优化清单与进度日志

本文件由每小时后台定时自动化（`Slate Hourly Polish`）读取与维护，用于跨会话衔接优化进度、避免重复劳动，并记录每轮改动与验证结果。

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
6. **禁止事项**：不得修改 `.env`、`.local/`、`_previews/`，不得引入不必要的第三方依赖，不得改动已有数据库迁移文件的历史 SQL（如需变更应按约定处理或记录待人工确认）。

---

## 候选优化池（动态补充与勾选）

> 每轮可从下方挑选 1 项，或在巡检代码时发现更具体、更高价值的细节后补充进来并优先完成。

- [x] **UI 与交互**：修复 `apps/web/src/CreateCardModal.tsx` 中 `useEffect` 依赖过多（含 `onlineAgents.length`/`aiAgentId`/`draftRun`）导致在手动表单态下收到在线状态变动时意外重置回 AI 模式并清空 `manualStatus`/`manualMentions`，同时补充 `Escape` 快捷关闭/收起支持
- [x] **结构与性能**：为 `apps/web/src/App.tsx` 的 `loadAll()` 增加请求序号（stale-response）与 `AbortController` 防竞态保护，并通过 `loadAllRef` 避免搜索/筛选/切项目时反复断开重连 SSE 事件流
- [x] **功能与边界**：修复 `apps/api/src/http/routes.ts` 中 `DELETE /v1/projects/:id` 先校验项目总数再判断目标是否存在导致仅剩 1 个项目时删除不存在 ID 返回 422 而非 404 的问题，并补齐 `POST /v1/projects` 跨项目 `defaultAgentId` 绑定校验
- [x] **功能与边界**：修复 `apps/agent/src/drivers/` 三处细节：`findExecutable` 仅测 `X_OK` 可能误命中目录、`codex.ts` 硬编码 `/Users/xzhang/...` 回退路径、`antigravity.ts` 的 `runtimeAuthFailure` 未按本机凭据更新自恢复
- [x] **功能与边界**：修复 `apps/api/src/domain/assistant.ts` 中 `cancelAssistantRun` 未清理 `activeRunMeta` 缓存导致已取消任务仍持续推送流式 `assistant_delta` 且内存滞留，以及 `applyAssistantProposals` 缺少重复应用幂等跳过与目标卡片跨项目归属校验的问题
- [x] **功能与边界**：修复 `apps/api/src/domain/cards.ts` 中 `updateCard` 仅校验直接自引用而未拦截多层祖先环引用（`A -> B -> C -> A`）与缺失父卡未返回 404 的问题，补齐 `changeCardStatus` 同列重排保留 `completed_at`/`version`、`updateCard`/`archiveCard` 无变化幂等、`dismissCardDecision` 404/409 对齐，以及产出预览/停止/回复路由的跨项目与停用 Agent 隔离
- [x] **功能与边界**：修复 `apps/api/src/domain/agents.ts` 中 `updateAgent` 将全局 Agent 绑定到特定项目时未清理其他项目 `projects.default_agent_id` 冲突，以及 `apps/api/src/http/routes.ts` 中 `GET /v1/agents` 未对项目专属 Agent 收窄 `projectId` 查询范围的问题
- [x] **UI 与交互**：完善 `apps/web/src/CardDrawer.tsx` 的分层 `Escape` 快捷键（`Select`/预览/标题/正文/子卡片/评论 `@` 菜单）与 IME 组合输入保护、正文 `⌘+Enter` 保存、防竞态加载与失败重试空态，以及归档/删除/停止操作的 `pending` 与错误捕获
- [x] **UI 与交互**：完善 `apps/web/src/AgentDrawer.tsx` 与 `ProjectAssistantPanel.tsx` 的 `Escape` 分层关闭、关闭态重置、助手运行列表防竞态加载与 `selectedAgentId` 失效回退
- [x] **UI 与交互**：为 `apps/web/src/App.tsx` 的项目新建/编辑弹窗（`projectModal`）补齐 `Escape` 关闭与 `Select`/IME 协调，并为 `StatusBarProjectControls.tsx` 补齐 IME 保护与内联错误提示
- [x] **UI 与交互**：为 `apps/web/src/App.tsx` 的快速添加卡片（`submitQuickAdd`）补齐 `pending` 防重复提交与内联错误提示，并为 `FilterPopover.tsx` / `ProjectMenu.tsx` 统一 `Escape` 的 `defaultPrevented` 与 IME 保护
- [x] **结构与性能**：将 `apps/web/src/CardDrawer.tsx`（1404 行 → 860 行）拆分为 `apps/web/src/card-drawer/` 下的决策（`CardDecisionsSection`）、评论（`CardCommentsSection`）与审计（`CardAuditModal`）子模块，隔离高频输入/展开状态重渲染并抽取 `runCardMutation` 公共逻辑
- [x] **结构与性能**：将 `apps/api/src/domain/cards.ts`（1402 行 → 458 行）按职责拆分为 `apps/api/src/domain/cards/` 下的无环子模块（`shared.ts` / `queries.ts` / `decisions.ts` / `outputs.ts` / `collaboration.ts`），复用 `DECISION_SELECT`，并将 `previewOutputFile` 改为 64 KiB 有界流式读取、`getCardDetail` 响应状态降为 $O(E + T)$ 且按需查表、`resolveMentionAgents` 合并为单条 `IN` 批量查询
- [ ] **结构与性能**：抽取 `apps/web/src/AgentDrawer.tsx` 中重复的 `pending/error/onRefresh` 异步操作封装，并拆分 `apps/agent/src/assistant.ts`（682 行）的提示词构建、JSON 清洗与运行调度逻辑
- [x] **结构与性能**：优化 `apps/api/src/domain/cards/shared.ts` 中 `CARD_SELECT` 对 `card_events` 与 `card_decisions` 的每行相关子查询（改为按卡片 ID 集合分块批量聚合，统一 `buildCardSummaries` 并在 `listCards`/`getCardDetail`/`changeCardStatus` 消除重复与多余查表）
- [x] **结构与性能**：拆分 `apps/web/src/App.tsx`（1152 行 → 633 行）中的项目新建/设置弹窗（`ProjectModal`）与看板列/卡片渲染子组件（`KanbanBoard` / `KanbanCard`），隔离表单、拖拽与快速添加局部状态重渲染
- [ ] **结构与性能**：优化 `apps/api/src/domain/cards/queries.ts` 中 `getCardDetail` 复用已查询的 `card_participants` 租约字段，消除存在 `targetActorIds` 时的重复 `card_participants` 查询
- [x] **类型与文档**：收紧 `packages/contracts` 决策选项 ID 唯一性与设备登录 `verificationUri` 的 `http/https` 校验，并同步 `docs/architecture.md` 补全 `002`/`003` 迁移与核心协同流程
- [x] **类型与文档**：清理 `pnpm lint` 中现存的全部 16 条 Biome 告警与 2 条 info（`pool.ts` 去除 `noExplicitAny`、`CreateCardModal.tsx` 稳定清单与草稿 ID `key`、`App.tsx`/`CardDrawer.tsx`/`ProjectAssistantPanel.tsx` 补全 Hook 依赖并消除定时重建/冗余刷新、以及 `useOptionalChain`/`useTemplate`）实现全仓零告警
- [x] **类型与文档**：为 `packages/contracts` 补齐 `checklist` 项 ID 唯一性校验与合约单元测试，并同步更新 `README.md`（补全项目助手、`slate ask` 结构化拍板与 `pnpm check` 门禁说明）
- [x] **类型与文档**：收紧 `packages/contracts` 中 `agentLoginProgressSchema.expiresAt` 的 ISO-8601 时间格式校验与 `assistantRunResultSchema` 的 `proposals` ID / `cardRefs` `cardId` 唯一性约束，同步在 `apps/agent/src/assistant.ts` 对 LLM 重复/超长提案 ID 做确定性去重，并补齐合约全量单测与 Agent/API 边界单测
- [ ] **功能与边界**：加固 `scripts/slate-cli.mjs` 中 `ask` 命令对非对象/`null`/空 `label` 选项与非法 `list --status` 参数的本地校验，避免运行时抛 `TypeError` 并补充 `scripts/slate-cli.test.mjs` 边界单测
- [ ] **UI 与交互**：加固 `apps/web/src/CardDrawer.tsx` 添加任务清单项的客户端 ID 生成（避免同毫秒连点导致 `chk-${Date.now().toString(36)}` 冲突触发唯一性校验失败），并补齐添加清单项的内联错误提示
- [ ] **UI 与交互**：优化 `apps/web/src/App.tsx` 看板拖拽 `moveCard` 跳过同列投放的冗余 `POST /cards/:id/status` 与 `loadAll()` 请求
- [ ] **类型与文档**：修复 `tests/e2e/slate.spec.ts` 中滞后于新版 `ProjectMenu` 与自定义 `Select` 控件的旧定位器（`heading` / `toHaveValue` 以及看板 `<h3>` 与抽屉 `<h2>` 标题严格模式冲突），并在支持本地端口绑定与 Chrome 启动的环境运行 `pnpm test:e2e` 验证
- [ ] **类型与文档**：同步更新 `skills/slate-card/SKILL.md` 补齐 `slate list` 的 `--search`/`--tag`/`--parent` 参数、`slate events` 命令及 `slate ask` 选项约束，并补充 `scripts/slate-cli.test.mjs` 对 `main()`/`loadRuntime()`/`0600` 权限与 Bearer Token 脱敏的覆盖
- [ ] **功能与边界**：修复 `apps/api/src/domain/assistant.ts` 中 `claimNextAssistantRun` 未校验 `agent.enabled` 与 `agent.projectId` 归属就先将排队任务置为 `running`，导致 Agent 在任务排队后被停用或改绑到其他项目时触发 403 且任务永久卡死在 `running` 态的问题
- [ ] **结构与性能**：优化 `apps/api/src/domain/agents.ts` 中 `registerAgent`/`updateAgent` 全表拉取 `listAgents(pool)` 再 `.find()` 的冗余查询，支持按 `agentId` 定向读取单条 `AgentInfo`
- [ ] **结构与性能**：为 `apps/web/src/App.tsx` 的顶部搜索框（`search`）增加防抖并清理 `streamByRunId` 中已终态的助手流式缓存，避免每次按键触发全量 `/projects`+`/agents`+`/cards` 请求及长会话内存缓慢增长
- [ ] **UI 与交互**：为 `apps/web/src/App.tsx` 的搜索框补充 `Escape` 快速清空交互与错误横幅重试防连点状态

---

## 已完成优化日志

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-01 15:12 | 功能细节与边界 Bug 修复 | 修复 `GET /v1/cards` 查询参数 `includeArchived` 使用 `z.coerce.boolean()` 导致 `"false"` / `"0"` 被误解析为 `true` 的问题，改为严格解析 `true`/`false`/`1`/`0` 并补充单测 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): 严格解析卡片列表 includeArchived 布尔查询参数` |
| 2026-12-01 16:02 | UI 与交互体验优化 | 修复 `CreateCardModal` 打开期间因 Agent 在线态变动或切换选项意外重置模式与手动表单状态的问题；新增支持 `Select` 冒泡协调与 IME 保护的 `Escape` 关闭/收起快捷键，并 memoize `cardsById` | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 修复建卡弹窗状态意外重置并支持 Escape 关闭` |
| 2026-12-01 17:01 | 代码结构重构与性能优化 | 为 `App.tsx` 的 `loadAll()` 增加 `AbortController` 与递增序号防竞态保护，卸载时自动中止请求；通过 `loadAllRef` 固定 SSE 订阅，消除输入搜索词或切换筛选时频繁断开重连 `/v1/events/stream` 的开销 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `perf(web): 为看板加载增加防竞态中止并稳定 SSE 订阅` |
| 2026-12-01 18:02 | 类型安全与工程/文档完善 | 收紧 `@slate/contracts` 校验：为 `cardDecisionCreateSchema.options` 增加选项 ID 唯一性约束、为 `agentLoginProgressSchema.verificationUri` 增加 `http/https` URL 校验并补充单测；同步更新 `docs/architecture.md` 补齐 `002`/`003` 表结构与 AI 助手/决策拍板流程 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `feat(contracts): 收紧决策选项与登录链接合约校验并同步架构文档` |
| 2026-12-01 19:01 | 功能细节与边界 Bug 修复 | 修复 `DELETE /v1/projects/:id` 在仅剩 1 个项目时删除不存在 ID 误返回 422 而非 404 的校验顺序；补齐 `POST /v1/projects` 禁止绑定其他项目专属 `defaultAgentId` 的校验并补充单测 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): 修复项目删除错误码顺序与建项跨项目 Agent 校验` |
| 2026-12-01 20:01 | 功能细节与边界 Bug 修复 | 修复 `findExecutable` 仅检测 `X_OK` 可能误命中目录的问题并补单测；移除 `codex.ts` 硬编码个人路径改用当前 Node 目录与标准回退路径；为 `antigravity.ts` 补齐基于本机目录 mtime 的 `runtimeAuthFailure` 自动恢复 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(agent): 修复驱动可执行文件探测、硬编码路径与登录态自恢复` |
| 2026-12-01 20:55 | UI 与交互体验优化 | 完善 `CardDrawer.tsx` 分层 `Escape` 退出（`Select`/预览/标题/正文/子卡片/`@` 菜单）与 IME 组合输入保护；新增正文 `⌘+Enter` 保存、卡片详情与文件预览防竞态加载、加载失败重试空态，以及归档/删除/停止操作的 `pending` 禁用与错误提示 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 完善卡片抽屉分层快捷键、防竞态加载与操作错误提示` |
| 2026-12-01 21:55 | 代码结构重构与性能优化 | 将 `CardDrawer.tsx`（1404 行 → 860 行）拆分为 `card-drawer/` 下的 `CardDecisionsSection`、`CardCommentsSection`、`CardAuditModal` 与 `utils.ts`，隔离评论草稿/`@` 弹层/决策备注/审计 diff 展开状态以减少重渲染，补充剪贴板提示定时器卸载清理并抽取 `runCardMutation` 公共逻辑 | `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor(web): 拆分卡片抽屉决策、评论与审计子模块并隔离重渲染状态` |
| 2026-12-02 00:29 | UI 与交互体验优化 | 为 `AgentDrawer.tsx` 补齐分层 `Escape` 关闭（兼容 `ConfirmDialog`/`Select`/注册表单与 IME）及关闭态重置；为 `ProjectAssistantPanel.tsx` 补齐不抢占模态弹窗/外部输入框的 `Escape` 收起、`selectedAgentId` 离线/切项目自动回退、`loadRuns`/`sendPrompt` 防竞态中止与去重、取消运行 `pending` 态及 `⌘+Enter` IME 保护 | `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 完善 Agent 抽屉与项目助手快捷键、状态重置及防竞态回退` |
| 2026-12-02 09:12 | 类型安全与工程/文档完善 | 清理全仓 16 条 Biome 告警与 2 条 info 达成零告警：将 `apps/api/src/db/pool.ts` 默认查询泛型从 `Record<string, any>` 收紧为 `Record<string, unknown>`；为 `CreateCardModal.tsx` 草稿与可编辑清单引入稳定客户端 ID 替换数组索引 `key`（顺手补齐清单回车 IME 保护）；拆分/补全 `App.tsx`、`CardDrawer.tsx`、`ProjectAssistantPanel.tsx` 的 React Hook 依赖并引入 `AbortController`/tick 追踪以消除轮询重建与无意义重载；同步收紧 `agents.ts`/`presence.ts`/`claude-code.ts`/`setup.ts` 的可选链与模板字符串写法 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor: tighten db query typing and resolve all Biome lint diagnostics` |
| 2026-12-02 09:24 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/assistant.ts`：`cancelAssistantRun` 与 `reportAssistantRunProgress` 在事务提交及终态早退时清理 `activeRunMeta` 缓存，阻止已取消任务继续推送 `assistant_delta` 并消除内存滞留；`applyAssistantProposals` 补齐重复/已应用提案 ID 去重幂等跳过、执行前批量预校验目标卡片与 `parentId` 的存在性及同项目归属（避免半途副作用）、以及基于最新行合并并 `try/finally` 落盘 `applied_action_ids`；`createAssistantRun` 复用 `session_id` 时增加 `project_id` 隔离，并补充完整单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): evict assistant stream cache on cancel and harden proposal apply` |
| 2026-12-02 09:32 | 代码结构重构与性能优化 | 将 `apps/api/src/domain/cards.ts`（1402 行 → 458 行）拆分为 `apps/api/src/domain/cards/` 下 5 个无环子模块（`shared.ts`、`queries.ts`、`decisions.ts`、`outputs.ts`、`collaboration.ts`）并保持原导出入口兼容；抽出公共 `DECISION_SELECT` 消除 3 处重复 SQL；`previewOutputFile` 改用 `open` + 64 KiB+1 有界缓冲读取避免整文件载入内存；`getCardDetail` 预计算 `lastAgentEventSeq` 与 `leaseByAgent` 将事件响应判定从 $O(E^2 \times T)$ 降至 $O(E + T)$ 并仅在存在目标事件时按 ID 查 `agents` 与租约；`resolveMentionAgents` 改为单条 `IN` 批量查询；补充 64 KiB 预览边界与多 Agent 响应状态单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor(api): split cards domain into submodules and optimize detail and preview IO` |
| 2026-12-02 09:47 | UI 与交互体验优化 | 为 `App.tsx` 的项目新建/编辑弹窗（`projectModal`）补齐与 `Select`/IME/提交中态协调的分层 `Escape` 关闭、弹窗内联错误提示（`projError`）与 `projSaving` 防重提交禁用态、输入法组合回车保护、跨项目 Agent 过滤及默认 Agent 可清空选项，同时为快速建卡输入框补齐 IME 保护；为 `StatusBarProjectControls.tsx` 补齐 `Escape`/回车 IME 保护、保存中防误关、内联错误提示（消除未捕获 Promise 异常）、当前项目可用 Agent 过滤与「取消默认」操作，并在 `style.css` 补充内联错误与禁用输入样式 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): harden project modal and status bar controls keyboard and error states` |
| 2026-12-02 09:56 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/cards.ts`：`updateCard` 新增 `assertValidParentCard` 祖先链巡检拦截多层父子环引用（`A -> B -> C -> A`）并将缺失父卡统一为 404，同时跳过无变化的空更新；`changeCardStatus` 同列重排时保留 `completed_at` 与 `version`、跳过无位移写入及 Agent 参与者误覆写；`archiveCard` 重复归档/取消归档保持幂等。修复 `cards/decisions.ts` 中 `dismissCardDecision` 区分 404（不存在）与 409（已处理）；为 `cards/outputs.ts` 的 `previewOutputFile`、`cards/collaboration.ts` 的 `stopCardAgent`/单参与者/回复路由及 `cards/shared.ts` 的 `getProjectDefaultAgent` 补齐跨项目与停用 Agent 隔离，并补充完整 API 单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): prevent multi-level parent cycles and harden card domain boundaries` |
| 2026-12-02 10:50 | 类型安全与工程/文档完善 | 为 `packages/contracts/src/index.ts` 新增 `checklistSchema` 并在 `cardCreateSchema` / `cardUpdateSchema` 中强制清单项 ID 去空格后唯一（上限 100 项）；新增零依赖 `packages/contracts/test/contracts.test.mjs` 合约单测套件（覆盖清单、卡片、决策、http/https 链接、在线态与助手提案边界）并接入 `pnpm test` / `pnpm check`，同时在 `apps/api/test/slate-api.test.ts` 补齐 HTTP 层重复清单项 400 单测；同步更新 `README.md` 补全项目助手、AI 建卡、`slate ask` 结构化拍板、`pnpm check` 门禁与架构/协作文档入口 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `feat(contracts): enforce unique checklist IDs with contract tests and sync README` |
| 2026-12-02 11:51 | 代码结构重构与性能优化 | 移除 `apps/api/src/domain/cards/shared.ts` 中 `CARD_SELECT` 对 `card_events` 与 `card_decisions` 的每行相关子查询，改为 500 ID 分块的 `fetchCardCountsByCards` 批量 `GROUP BY` 聚合（同步为 `fetchParticipantsByCards` 增加去重分块），并抽取 `buildCardSummaries` / `buildCardSummary` 统一摘要组装；`listCards` 包裹只读事务保证快照一致，`getCardDetail` 合并主卡与子卡的参与者/计数批量拉取，`changeCardStatus` 延迟到返回路径再组装摘要、且全部写路径与心跳（`readCardRow`）不再支付无用计数子查询；补充 `apps/api/test/slate-api.test.ts` 列表、详情子卡、状态流转及超 500 ID 分块聚合单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `perf(api): batch-aggregate card comment and decision counts` |
| 2026-12-02 12:50 | UI 与交互体验优化 | 为 `App.tsx` 快速添加卡片（`submitQuickAdd`）补齐 `quickSaving` 防重提交与禁用态（按钮显示「创建中…」、提交中防 `Escape` 误关）、内联错误提示（`quickError` + 表单红框，保留草稿便于重试）、取消/`Escape` 关闭后焦点回落到「快速添加」按钮、切项目自动收起、初始化加载中禁用入口及被当前筛选隐藏时的 Toast 引导；统一 `FilterPopover.tsx`、`ProjectMenu.tsx`、`Select.tsx` 与 `ConfirmDialog.tsx` 的 `Escape` 键盘事件分层（`defaultPrevented`、IME `isComposing`、`[aria-modal="true"]` 隔离与 `ConfirmDialog` `pending` 态防穿透），并在 `style.css` 补齐内联错误与禁用态样式 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): harden quick-add submission states and unify Escape layering` |
| 2026-12-02 13:50 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/agents.ts` 中 `updateAgent` 将 Agent 绑定或改绑到特定项目时未清理其他项目 `projects.default_agent_id` 冲突的问题（同事务仅保留目标项目的默认关联，解绑回全局时保持原默认关联）；在 `apps/api/src/http/routes.ts` 中为 `GET /v1/agents` 补齐项目专属 Agent 的 `projectId` 自动收窄与跨项目查询 403 拦截，并同步在 `listAgents` 中按 `projectId` 过滤 `activeCards` 防止全局 Agent 泄漏其他项目的活跃卡片信息；在 `apps/api/test/slate-api.test.ts` 补充完整边界单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(api): clear conflicting defaultAgentId on agent rebind and scope GET /v1/agents` |
| 2026-12-02 14:56 | 类型安全与工程/文档完善 | 收紧 `packages/contracts/src/index.ts`：为 `agentLoginProgressSchema.expiresAt` 补齐 ISO-8601 时间戳（含时区偏移）校验，为 `assistantRunResultSchema.proposals` 与 `cardRefs` 分别增加 `id` / `cardId` 唯一性约束（防止前端 `ProjectAssistantPanel` 复选框键冲突与应用跳过）；同步在 `apps/agent/src/assistant.ts` 新增 `allocateProposalId` 仅对有效提案分配并确定性去重重复/碰撞/64 字符上限的 LLM 提案 ID；扩展 `packages/contracts/test/contracts.test.mjs` 覆盖项目/Agent/评论/状态/处理上报与助手结果合约，并在 `apps/agent/test/slate-agent.test.ts` 与 `apps/api/test/slate-api.test.ts` 补齐对应解析及 HTTP 400 边界单测 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `feat(contracts): tighten login expiresAt and unique assistant proposal IDs` |
| 2026-12-02 15:58 | 代码结构重构与性能优化 | 将 `apps/web/src/App.tsx`（1152 行 → 633 行）按业务职责扁平拆出 `apps/web/src/ProjectModal.tsx`（264 行）与 `apps/web/src/KanbanBoard.tsx`（392 行，含 `BOARD_COLUMNS` 与 `memo` 化 `KanbanCard`）：将项目新建/编辑弹窗的 7 个表单状态与 `Escape` 监听下沉至按需挂载的 `ProjectModalDialog`，将看板拖拽（`draggingId`/`dragOverCol`）与行内快速添加状态（`quickAddCol`/`quickTitle` 等，含切项目自动收起）下沉至 `KanbanBoard`；在 `App.tsx` 用 `useCallback` 稳定传参并以 `memo` 包裹 `KanbanBoard`/`ProjectModal`，隔离表单输入、拖拽高亮与高频 SSE 助手流式增量更新引发的整板重渲染，同时新建项目切换 `selectedProjectId` 时避免先发一次立即被中止的旧项目 `loadAll()` | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor(web): extract ProjectModal and KanbanBoard to isolate local state renders` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- （暂无）
