# Slate 定时自动优化清单与进度日志

本文件由后台定时自动化（`Slate 定时自动优化`，每天 4 次：10:00 / 14:00 / 18:00 / 22:00 `Asia/Shanghai`）读取与维护，用于跨会话衔接优化进度、避免重复劳动，并记录近期改动与验证结果。

## 执行护栏（每轮必读）

1. **分支隔离与自动感知 `main`**：仅在独立 worktree（`/Users/xzhang/vscode_workspace/slate-hourly-polish`）的 `auto/hourly-polish` 分支工作，严禁触碰主开发目录与 `main` 分支，严禁 `git push`。每轮开始前先检查 `git rev-list --count HEAD..main`：若 `main` 领先，尝试 `git merge --no-edit main` 无冲突吸收最新提交（若 `pnpm-lock.yaml` 变化则跑 `pnpm install --frozen-lockfile --offline`）；一旦出现合并冲突，立即 `git merge --abort`，将冲突记录到下方「阻塞 / 待人工确认」并**安全跳过本轮**，避免在过期基线上继续修改并放大冲突。
2. **宁缺毋滥、收益成本比与减法配额**：每轮只聚焦 **1 个真正高价值、对日常使用有实质收益、可独立验证的小闭环项**。提交前强制自检：改动带来的长期维护成本（含新增测试）必须明显低于解决的真实痛点，**若无高价值优化点直接安全空转不提交**；每累计 3～4 轮修复/功能提交，安排 1 轮专门做**代码减法体检**（清理死代码、简化复杂状态/副作用、按域拆分超 ~800 行单文件），避免无人值守只增不减。
3. **优先方向（严格收口，对齐 `AGENTS.md`）**：
   - **真实故障与数据一致性**（高优）：Agent 执行/并行/中断/凭据/会话/附件、API 关键边界缺陷与 `scripts/slate-cli.mjs` 可诊断性
   - **真实可感知体验缺陷与核心契约测试**（高优）：修复真实影响日常研发的交互问题，守护核心协作主链路 E2E（`tests/e2e/slate.spec.ts`）与核心契约/业务域单测
   - **定向减法体检与文档同步**（高优）：清理死代码与多余抽象、用框架原生能力替代手写状态机、按业务域扁平拆分超 ~800 行单文件，并保持 `README.md` / `docs/architecture.md` / `skills/slate-card/SKILL.md` 与代码一致
4. **反过度防御与产品直觉红线**：
   - 严禁往 `tests/e2e/` 新增单组件微交互用例（如 `Escape` 清搜索、连点锁、失败保草稿等；E2E 仅守核心协作主链路）；
   - 严禁在前端为非核心交互新增手写 `ref` 状态机、LRU 缓存淘汰或镜像后端规则的纯函数层及常量同步测试；若兜底低频边缘需 >40 行胶水代码，优先换原生方案否则放弃；
   - 严禁对本机 SQLite 几行～几十行小表做微秒级 SQL 微优化（除非存在随卡片数线性增长的明显 N+1）；
   - 严禁擅自添加违背产品直觉的隐式业务兜底（如隐式代写卡片正文/静默改业务语义）；拿不准产品意图或涉及交互取舍的项一律记入「阻塞 / 待人工确认」。严守 `AGENTS.md` CLI 合规边界（仅调官方未修改 CLI，绝不读取/转发凭据）。
5. **质量门禁**：提交前必须全部通过：
   - `pnpm check`（依次执行 Biome `lint` + `typecheck` + `test`）
   - `pnpm build`
   若修改涉及核心交互主链路、路由或 E2E 用例，按条件运行 `pnpm test:e2e`；若门禁失败且无法在当轮修复，回滚代码改动并仅在下方「阻塞 / 待人工确认」中记录原因。
6. **提交规范**：遵循根目录 `AGENTS.md`，使用**英文 Conventional Commits**（例如 `fix(web): avoid duplicate initial board load on project restore`），并同步更新本文件的「已完成日志」与「候选清单」。
7. **日志瘦身与按天归档**：为避免本文件持续膨胀影响上下文：
   - **候选优化池仅保留未完成项（`- [ ]`）**：每轮完成后直接从候选池移除对应条目，不再堆积 `- [x]`；
   - **已完成日志仅保留当日（`Asia/Shanghai`）记录且精简摘要**：每条“优化内容”控制在 1～2 句核心改动即可（细节由代码与 Git 历史承载）；若表格中存在早于当日的历史记录，将其按日期（`YYYY-MM-DD`）整天迁入 `docs/hourly-polish-archive/YYYY-MM-DD.md`（若对应日期文件已存在则追加去重），日常巡检无需读取 `docs/hourly-polish-archive/` 目录。
8. **禁止事项**：不得修改 `.env`、`.local/`、`_previews/`，不得引入不必要的第三方依赖，不得改动已提交的历史 SQL 迁移文件。

---

## 候选优化池（仅保留未完成项，按价值排序）

> 每轮优先从靠前的高价值项中挑选 1 项，或在巡检代码时发现更具体、更高价值的细节后补充进来；完成后直接移除。严禁收录违背 `AGENTS.md` 局部性原则、单人本机复杂度预算（如小表微秒级 SQL 微优化）或前端微交互过度防御的条目。

- [ ] **结构与体验**：消除 `apps/web/src/App.tsx` 首次加载初始化 `selectedProjectId` 触发的二次全量 `loadAll()`，并让切换已有项目仅刷 `/cards`
- [ ] **契约与单测**：为 `apps/agent/src/assistant/parser.ts` 补充损坏 fenced JSON 回退与空 `update_card` patch 过滤等边界单测；为 `packages/contracts/src/index.ts` 的 `assistantProposalApplySchema` 补充 `actions` ID 唯一性校验

---

## 已完成优化日志（仅保留当日记录，历史按天归档于 `docs/hourly-polish-archive/YYYY-MM-DD.md`）

| 时间 (Asia/Shanghai) | 方向 | 优化内容 | 验证结果 | Commit |
| --- | --- | --- | --- | --- |
| 2026-12-03 00:09 | 代码结构重构与性能优化 | 将 `apps/agent/src/assistant.ts`（711→244 行）按职责扁平拆出 `assistant/prompt.ts` 与 `assistant/parser.ts`（保留原入口导出兼容）；为 `AssistantRunner.drain()` 补齐单飞 `drainPromise` 串行锁与 `stop()` 拉取竞态取消兜底，并新增 `apps/agent/test/assistant-runner.test.ts` 单测 | `pnpm check` / `pnpm build` 全通过 | `refactor(agent): split assistant prompt and parser modules and serialize drain loop` |
| 2026-12-03 02:51 | 端到端与核心契约测试 | 修复 `tests/e2e/slate.spec.ts` 中滞后于新版 `ProjectMenu`、手动建卡表单、自定义 `Select` 组合框及评论区占位文案的定位器并消除看板/抽屉标题严格模式冲突；补齐「待办→点击执行唤醒默认 Agent→待验收 SSE 同步→@ 自动补全响应状态→自定义 Select 验收完成」完整人机协同主链路断言 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `test(e2e): align kanban collaboration spec with current UI and lifecycle` |
| 2026-12-03 04:48 | 真实链路与可诊断性 | 加固 `scripts/slate-cli.mjs` 的本地参数校验：`list --status` 严格校验 `todo\|doing\|review\|done`，`ask` 提取 `normalizeAskOptions` 校验非数组/数量（2～6）/非字符串与非对象元素（含 `null`）/空 `label`/重复 `id` 并在发请求前给出可读中文报错；在 `scripts/slate-cli.test.mjs` 补充对应单测 | `pnpm check` / `pnpm build` 全通过 | `fix(cli): validate ask options and list status locally in slate cli` |
| 2026-12-03 06:50 | 真实链路与可诊断性 | 修复 `apps/api/src/domain/cards/shared.ts` 中 `resolveMentionAgents` 放行已停用 Agent（改为 400 明确拦截）及 `apps/api/src/domain/cards/decisions.ts` 中 `resolveCardDecision`（`wakeAgent: true`）仍唤醒已停用或跨项目 Agent 的缺口，避免评论残留永久 `pending` 响应状态，并在 `apps/api/test/slate-api.test.ts` 补齐边界单测 | `pnpm check` / `pnpm build` 全通过 | `fix(api): guard disabled and cross-project agents in mentions and decision resolution` |
| 2026-12-03 08:48 | 真实链路与可诊断性 | 为 `apps/api/src/domain/assistant.ts` 中 `claimNextAssistantRun`（替代随机 UUID `id ASC`）、`listAssistantRuns` 及同线程 `priorSessionId` 复用查询补充 SQLite `rowid` 同毫秒平手排序，消除同毫秒建单导致的 FIFO 队列乱序与会话复用漂移，并在 `apps/api/test/slate-api.test.ts` 补充确定性回归单测 | `pnpm check` / `pnpm build` 全通过 | `fix(api): break same-millisecond assistant run ties by rowid` |
| 2026-12-03 10:51 | 真实链路与可诊断性 | 修复 `apps/agent/src/local.ts` 中 `ensureCredential` 复用凭据时未校验 `projectId` 的问题：改为依据 `/agents/me` 实时 `projectId`/`name` 严格匹配并回写漂移的本地凭据、校验显式凭据与 `--project` 一致性及透出注册失败原因，同时在 `apps/agent/src/cli.ts` 与 `multi.ts` 贯通 `--project` 参数并新增 `apps/agent/test/local-credential.test.ts` 单测 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): enforce projectId matching when reusing local credentials` |
| 2026-12-03 12:50 | 端到端与核心契约测试 | 在 `tests/e2e/slate.spec.ts` 新增端到端用例：覆盖结构化决策（`POST /v1/cards/:id/decisions`）触发看板/状态栏 SSE `待确认` 角标、点击直达抽屉并一键拍板唤醒 Agent 的完整链路，以及运行中卡片移回 `待办` 后 SSE 清除运行态并写入 `agent_stop_requested`（`moved_to_todo`）自动止停契约 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `test(e2e): cover structured decision resolution and todo auto-stop flow` |
| 2026-12-03 15:22 | 真实链路与可诊断性 | 加固 `apps/agent/src/watch.ts`（重连退避响应 `AbortSignal` 立即退出、忽略已中止流的迟到帧防定时器泄漏）与 `apps/agent/src/presence.ts`（忙碌等待期间超时正确上报 `expired`、`waiting_user` 上报失败改为 `failed`、取消/超时跳过多余 `checkAuth` 且 `stop()` 不再触发 `onIdle`），并新增 `apps/agent/test/watch.test.ts` 与 `apps/agent/test/presence.test.ts` 核心单测 | `pnpm check` / `pnpm build` 全通过 | `fix(agent): harden watchEvents and AgentPresenceReporter abort and timeout handling` |
| 2026-12-03 17:29 | UI 与交互 | 在 `apps/web/src/CardDrawer.tsx` 快捷唤起条与 `CardCommentsSection.tsx` 的 `@` 候选中过滤已停用（`enabled === false`）Agent，并将卡片默认 Agent 下拉项、「执行」/评论路由/决策确认提示与服务端唤醒规则对齐（草稿中已停用 `@mention` 明确标红并阻断误发），在 `apps/web/test/card-drawer-utils.test.mjs` 补齐边界单测 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `fix(web): filter disabled agents from card drawer mentions and align wake hints` |
| 2026-12-03 19:27 | UI 与交互 | 修复 `apps/web/src/CardDrawer.tsx` 中 `saveTitle`/`saveBody` 在请求前退出编辑态导致保存失败丢草稿的问题（改为成功后再退出并补齐就地错误提示、长度校验与保存中防重入）；新增 `cardSessionSeqRef` 与会话级 `pending` 计数守卫 `patchCard`/`runCardMutation`/归档/删除/附件回调防切卡串态，并补齐 `card-drawer-utils.test.mjs` 单测与 `tests/e2e/slate.spec.ts` 端到端回归用例 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `fix(web): preserve card title and body drafts on save failure and guard card-switch races` |
| 2026-12-03 21:24 | UI 与交互 | 优化 `apps/web/src/App.tsx` 与 `KanbanBoard.tsx` 看板交互：拖拽跳过同列冗余投放与源列高亮、对齐启用态默认 Agent 唤醒提示（避免误报已停用 Agent）、顶部搜索框支持 `Escape` 清空/失焦（兼容 IME 组合态），并为错误横幅重试按钮补齐加载态与防连点锁；在 `tests/e2e/slate.spec.ts` 新增回归用例并加固评论定位器消除严格模式竞态 | `pnpm test:e2e` / `pnpm check` / `pnpm build` 全通过 | `fix(web): skip no-op card drops, add Escape search clear, and guard retry clicks` |

---

## 阻塞 / 待人工确认

> 风险较高、涉及破坏性变更、存在分支合并冲突或需要产品决策的问题记在这里，不在无人值守时擅自修改。

- （暂无）
