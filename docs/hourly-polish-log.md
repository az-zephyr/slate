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

- [ ] **结构与性能**：抽取 `apps/web/src/AgentDrawer.tsx` 中重复的 `pending/error/onRefresh` 异步操作封装，并拆分 `apps/agent/src/assistant.ts`（682 行）的提示词构建、JSON 清洗与运行调度逻辑
- [ ] **结构与性能**：优化 `apps/api/src/domain/cards/queries.ts` 中 `getCardDetail` 复用已查询的 `card_participants` 租约字段，消除存在 `targetActorIds` 时的重复 `card_participants` 查询
- [ ] **功能与边界**：加固 `scripts/slate-cli.mjs` 中 `ask` 命令对非对象/`null`/空 `label` 选项与非法 `list --status` 参数的本地校验，避免运行时抛 `TypeError` 并补充 `scripts/slate-cli.test.mjs` 边界单测
- [ ] **UI 与交互**：优化 `apps/web/src/App.tsx` 看板拖拽 `moveCard` 跳过同列投放的冗余 `POST /cards/:id/status` 与 `loadAll()` 请求
- [ ] **类型与文档**：修复 `tests/e2e/slate.spec.ts` 中滞后于新版 `ProjectMenu` 与自定义 `Select` 控件的旧定位器（`heading` / `toHaveValue` 以及看板 `<h3>` 与抽屉 `<h2>` 标题严格模式冲突），并在支持本地端口绑定与 Chrome 启动的环境运行 `pnpm test:e2e` 验证
- [ ] **结构与性能**：优化 `apps/api/src/domain/agents.ts` 中 `registerAgent`/`updateAgent` 全表拉取 `listAgents(pool)` 再 `.find()` 的冗余查询，支持按 `agentId` 定向读取单条 `AgentInfo`
- [ ] **结构与性能**：消除 `apps/web/src/App.tsx` 首次加载在 `selectedProjectId` 从空串初始化为首个项目 ID 时触发的二次全量 `loadAll()`（`/projects`+`/agents`+`/cards`）重复请求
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

---

## 已完成优化日志（仅保留当日记录，历史按天归档于 `docs/hourly-polish-archive/YYYY-MM-DD.md`）

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-02 00:29 | UI 与交互体验优化 | 为 `AgentDrawer.tsx` 补齐分层 `Escape` 关闭（兼容 `ConfirmDialog`/`Select`/注册表单与 IME）及关闭态重置；为 `ProjectAssistantPanel.tsx` 补齐不抢占模态弹窗/外部输入框的 `Escape` 收起、`selectedAgentId` 离线/切项目自动回退、`loadRuns`/`sendPrompt` 防竞态中止与去重、取消运行 `pending` 态及 `⌘+Enter` IME 保护 | `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): 完善 Agent 抽屉与项目助手快捷键、状态重置及防竞态回退` |
| 2026-12-02 09:12 | 类型安全与工程/文档完善 | 清理全仓 16 条 Biome 告警与 2 条 info 达成零告警：收紧 `pool.ts` 默认查询泛型、为 `CreateCardModal.tsx` 引入稳定客户端 ID 键与清单回车 IME 保护、补全前端 Hook 依赖与 `AbortController` 追踪并收紧可选链/模板字符串 | `pnpm lint`（0 告警）/ `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `refactor: tighten db query typing and resolve all Biome lint diagnostics` |
| 2026-12-02 09:24 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/assistant.ts`：`cancelAssistantRun` 与 `reportAssistantRunProgress` 终态清理 `activeRunMeta` 缓存；`applyAssistantProposals` 补齐幂等去重、跨项目预校验与安全落盘；`createAssistantRun` 复用会话增加 `project_id` 隔离并补单测 | `pnpm check` / `pnpm build` 全通过 | `fix(api): evict assistant stream cache on cancel and harden proposal apply` |
| 2026-12-02 09:32 | 代码结构重构与性能优化 | 将 `apps/api/src/domain/cards.ts`（1402→458 行）拆分为 `cards/` 下 5 个无环子模块；`previewOutputFile` 改为 64 KiB 有界读取，`getCardDetail` 响应判定降至 $O(E+T)$，`resolveMentionAgents` 改为 `IN` 批量查询并补单测 | `pnpm check` / `pnpm build` 全通过 | `refactor(api): split cards domain into submodules and optimize detail and preview IO` |
| 2026-12-02 09:47 | UI 与交互体验优化 | 为 `App.tsx` 项目弹窗与 `StatusBarProjectControls.tsx` 补齐分层 `Escape`/IME 保护、保存防重提交禁用态、内联错误提示、当前项目可用 Agent 过滤与清空默认 Agent 操作 | `pnpm check` / `pnpm build` 全通过 | `fix(web): harden project modal and status bar controls keyboard and error states` |
| 2026-12-02 09:56 | 功能细节与边界 Bug 修复 | `updateCard` 增加多层父子环检测与缺失父卡 404、`changeCardStatus` 同列重排保 `completed_at`/`version`、`archiveCard` 幂等、`dismissCardDecision` 区分 404/409，并补齐产出/停止/回复/默认 Agent 跨项目与停用隔离 | `pnpm check` / `pnpm build` 全通过 | `fix(api): prevent multi-level parent cycles and harden card domain boundaries` |
| 2026-12-02 10:50 | 类型安全与工程/文档完善 | 为 `packages/contracts` 补齐 `checklist` 项 ID 唯一性校验与独立合约单测套件（接入 `pnpm test`），并同步更新 `README.md` 补全项目助手、`slate ask` 与 `pnpm check` 门禁说明 | `pnpm check` / `pnpm build` 全通过 | `feat(contracts): enforce unique checklist IDs with contract tests and sync README` |
| 2026-12-02 11:51 | 代码结构重构与性能优化 | 移除 `CARD_SELECT` 每行相关子查询，改为 500 ID 分块批量聚合 `fetchCardCountsByCards` 与统一 `buildCardSummaries`，写路径不再支付多余计数查询并补分块单测 | `pnpm check` / `pnpm build` 全通过 | `perf(api): batch-aggregate card comment and decision counts` |
| 2026-12-02 12:50 | UI 与交互体验优化 | 为 `App.tsx` 快速建卡补齐防重提交禁用态、内联错误提示、焦点回落与筛选隐藏 Toast 引导；统一 `FilterPopover`/`ProjectMenu`/`Select`/`ConfirmDialog` 的 `Escape` 分层与 IME 保护 | `pnpm check` / `pnpm build` 全通过 | `fix(web): harden quick-add submission states and unify Escape layering` |
| 2026-12-02 13:50 | 功能细节与边界 Bug 修复 | 修复 `updateAgent` 改绑特定项目时未清理其他项目 `default_agent_id` 冲突；`GET /v1/agents` 补齐项目专属 Agent 范围收窄与跨项目 403，且 `listAgents` 按 `projectId` 过滤 `activeCards` | `pnpm check` / `pnpm build` 全通过 | `fix(api): clear conflicting defaultAgentId on agent rebind and scope GET /v1/agents` |
| 2026-12-02 14:56 | 类型安全与工程/文档完善 | 收紧 `agentLoginProgressSchema.expiresAt` ISO-8601 校验与 `assistantRunResultSchema` 的提案/引用 ID 唯一性约束，`assistant.ts` 对 LLM 重复提案 ID 做确定性去重并扩展三端单测 | `pnpm check` / `pnpm build` 全通过 | `feat(contracts): tighten login expiresAt and unique assistant proposal IDs` |
| 2026-12-02 15:58 | 代码结构重构与性能优化 | 将 `apps/web/src/App.tsx`（1152→633 行）拆出 `ProjectModal.tsx` 与 `KanbanBoard.tsx` 并用 `memo`/`useCallback` 隔离表单、拖拽、快速建卡与高频 SSE 增量更新引起的整板重渲染 | `pnpm check` / `pnpm build` 全通过 | `refactor(web): extract ProjectModal and KanbanBoard to isolate local state renders` |
| 2026-12-02 17:35 | UI 与交互体验优化 | 在 `apps/web/src/card-drawer/utils.ts` 与 `CardDrawer.tsx` 引入防碰撞 `createChecklistItemId`、清单操作防重提交/IME 保护/失败保留草稿、内联错误提示与切换卡片草稿重置，并新增 `@slate/web` 单测接入 `pnpm test` | `pnpm check` / `pnpm build` 全通过 | `fix(web): harden card drawer checklist IDs and inline error states` |
| 2026-12-02 18:35 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/assistant.ts` 的 `claimNextAssistantRun` 在事务内校验最新 `enabled` 与 `project_id` 归属并按项目范围捞取排队任务，消除停用/改绑后 403、跨项目越权泄露与任务永久卡死在 `running` 态的问题并补全单测 | `pnpm check` / `pnpm build` 全通过 | `fix(api): enforce agent enabled and project scope in claimNextAssistantRun` |
| 2026-12-02 19:32 | 类型安全与工程/文档完善 | 同步更新 `skills/slate-card/SKILL.md` 补全 `slate list` 筛选参数（`--search`/`--tag`/`--parent`）、`slate events` 命令及 `slate ask` 选项约束；扩充 `scripts/slate-cli.test.mjs` 覆盖 `loadRuntime` 0600 权限与回环校验、`main()` 鉴权/stdin 边界、Bearer Token 脱敏与网络错误码提示 | `pnpm check` / `pnpm build` 全通过 | `docs(cli): sync slate-card skill guide and expand slate-cli unit tests` |
| 2026-12-02 20:35 | 代码结构重构与性能优化 | 抽离 `apps/web/src/board-state.ts` 为顶部搜索引入 220ms 防抖（清空即时生效）并拆分仅刷 `/cards` 的 `loadCards` 路径，避免打字触发全量 `/projects`+`/agents`+`/cards` 请求与子抽屉多余刷新；为 `streamByRunId` 增加终态（`draftRun`/`ProjectAssistantPanel`）精准清理、重复 delta 跳过与 12 条 LRU 上限，并新增 `apps/web/test/board-state.test.mjs` 单测 | `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `perf(web): debounce board search requests and evict terminal assistant streams` |
| 2026-12-02 21:34 | UI 与交互体验优化 | 在 `apps/web/src/card-drawer/utils.ts` 抽离对齐 `@slate/contracts` 的标签/子卡片标题校验函数，并在 `CardDrawer.tsx` 加固 `addTag`/`removeTag`/`addChildCard` 的失败草稿保留、重复与上限提示、IME Enter/Escape 保护、防重提交、内联错误与键盘交互样式，补充 `@slate/web` 单测 | `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` 全通过 | `fix(web): harden card drawer tag and sub-card forms with inline validation` |
| 2026-12-02 22:20 | 功能细节与边界 Bug 修复 | 修复 `apps/api/src/domain/cards/outputs.ts` 中 `readBoundedFile` 截断 64 KiB 时改用流式 `TextDecoder` 消除尾部多字节 UTF-8 乱码，并为 `previewOutputFile` 的 `rootPath`/`sandboxRoot`/`output.path` 补齐安全 `~/` 展开（兼容 `~//` 与根目录边界）及 API 边界单测 | `pnpm check` / `pnpm build` 全通过 | `fix(api): prevent UTF-8 truncation garbling and expand tilde paths in output preview` |
| 2026-12-02 23:22 | 类型安全与工程/文档完善 | 为 `apps/agent/src/api.ts` 补齐 `loginProgress` 显式返回类型 `AgentLoginProgressResponse`、`BoardApi.request` Bearer Token 错误脱敏与 `null`/非 JSON 错误体兜底；加固 `eventStream` 的跨分片 `\r\n` 兼容、`close` 断连兜底与中止保护，并新增 `apps/agent/test/board-api.test.ts` 单测套件 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): type loginProgress, redact tokens in BoardApi errors, and harden SSE stream` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- （暂无）
