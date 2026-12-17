# Slate · 架构说明

本机单人开箱即用的人机协同看板（React / Vite + Node / Fastify + SQLite `node:sqlite`），支持多本地 CLI Agent（Codex / Claude Code / Antigravity）同卡真并行与 `@` 指定执行。

## 目录结构

- `packages/contracts`（`@slate/contracts`）：前后端与接入程序共享的 Zod 校验与 TypeScript 合约。
- `apps/api`（`@slate/api`）：Fastify + SQLite 单体 API、服务端 `@` 路由、SSE 事件流、项目助手任务编排、结构化决策与本地产出文件安全预览。
- `apps/agent`（`@slate/agent`）：多驱动本地 CLI 接入程序（`CliDriver` 抽象、Git Worktree / 独立目录隔离、按 `agentId` 独立锁、单 Agent 跨卡并发调度（默认并发 5，支持 `--concurrency` / `SLATE_AGENT_CONCURRENCY`，同卡串行、同工作目录互斥）、心跳、执行期 401 鉴权追踪、项目助手执行与 SSE 唤醒）。
- `apps/web`（`@slate/web`）：四列拖拽看板、AI 建卡与手动建卡弹窗、停靠式项目助手面板、单栏活文档 + Issue 评论区与待确认决策抽屉、独立只读审计弹窗与本机 Agent 管理面板。
- `scripts/slate-cli.mjs` & `skills/slate-card/SKILL.md`：供本地 CLI 调用的统一 `slate` 工具与协作说明。

## 数据模型（`001`–`012` 迁移）

| 表 | 职责 |
| --- | --- |
| `projects` | 项目、绑定真实本机目录 `root_path`、项目默认 Agent `default_agent_id` 与工作区隔离策略 `parallel_mode` |
| `agents` | 已注册的本地 CLI Agent（`codex / claude-code / antigravity`）、Bearer 凭据哈希、`auth_mode`、心跳在线态与登录态 |
| `agent_login_requests` | 仅用于 `device_flow` 类驱动（如 Codex）的设备授权登录流程 |
| `cards` | 人机共编的任务卡片：标题、Markdown `body`、`status (todo/doing/review/done)`、优先级、可选预设颜色 `color (red/orange/yellow/green/blue/purple/gray)`（`010_card_color.sql`）、标签、`checklist`、`outputs`、卡片默认 Agent `default_agent_id`（`004_card_default_agent.sql`）、父子关系与归档 |
| `card_revisions` | 每次卡片内容编辑自动保存的只读 `before_snapshot / after_snapshot` 审计快照 |
| `card_participants` | 单卡多 Agent 实时参与态、工作目录/分支、120s 可续租的处理租约，以及上轮执行终态 `last_outcome / last_outcome_event_id / last_outcome_summary`（`007_participant_last_outcome.sql`） |
| `event_counter / card_events` | 全局单调 `server_seq` 事件流，持久化服务端解析出的 `mentions`、`targetActorIds` 与 `routingReason` |
| `project_assistant_runs` | 项目级 AI 助手对话与 AI 建卡草稿任务（`002_project_assistant.sql`），记录 `thread_id`、`session_id` 复用、输入附件 `attachment_ids`（`005_card_attachments.sql`）、结构化草稿/提案及已应用的动作 ID |
| `card_decisions` | Agent 执行卡片遇阻时通过 `slate ask` 发起的结构化待确认决策（`003_card_decisions.sql`），支持选项列表与人一键拍板/忽略 |
| `card_attachments` | 统一管理落盘在 `.local/uploads/` 的本机托管文件（`005_card_attachments.sql`、`006_comment_attachments.sql`、`008_output_attachments.sql`）：支持图片与任意普通文件作为卡片附件、AI 建卡附件、评论附件或托管产出，支持服务端 `copyFile` 克隆（`POST /v1/attachments/clone`）、页内文本预览（`GET /v1/attachments/:id/preview`）、本机访达定位（`POST /v1/attachments/:id/reveal`）与删卡自动清理，服务启动自动清理超过 24 小时未绑定的孤儿附件 |
| `card_agent_runs` | 卡片级 Agent 执行轮次与结构化步骤轨迹（`009_card_agent_runs.sql`）：记录每轮 `runId` 的状态（`running/completed/no_write/failed/stopped`）、工作目录/分支、摘要与最近 80 条结构化步骤（`slate / command / tool / message / status`），驱动 SSE `card_run_step` 实时推送与卡片抽屉历史回放 |

## Agent 构建与工具设计原则

新增或演进 `slate` CLI、Prompt 注入与服务端协作能力时，遵循以下设计标尺（具体实现见下方「核心协同规则」）：

1. **提供工具，不编排行为**：把探索、试错与路径决策权留给模型，代码只负责安全边界、状态机、路由与止停等确定性主干。
2. **工具精简、正交，粒度对齐意图**：命令集保持低重叠，高频复合意图适度封装，低频长尾靠正交原语组合，避免轮次爆炸。
3. **硬约束下沉到环境与工具**：不可妥协的权限、只读隔离与状态红线由服务端和工具硬拦截，不靠 Prompt 约束。
4. **返回自带自愈信息**：冲突、校验失败或无操作（no-op）均返回结构化上下文与可执行的下一步提示，支持模型自主恢复。
5. **上下文渐进披露**：默认只注入高信噪比摘要与索引，历史详情和大文件交由 Agent 按需拉取。
6. **并发安全与增量优先**：默认面向人机共编与多 Agent 并行设计，优先支持乐观锁、局部增量更新、幂等与事件合并。
7. **重隔离按需延迟分配**：不对每次唤醒预分配重资源，只读任务保持轻量，确需写代码或隔离环境时再由 Agent 按需申请。
8. **人机交接一等化与全程白盒**：将人工拍板与验收沉淀为结构化原语，状态完全外置，配合审计快照与执行轨迹确保过程可观测、可中断、可续跑。

## 核心协同规则

1. **权限、并发防踩踏与只读审计**：人与 Agent 均可建卡/拆子卡、编辑正文/清单/标签、上传附件、挂载产出并自由流转 `todo / doing / review`；`done` 仅由人验收标记。每次编辑均写入 `card_revisions` 只读审计快照（不做虚假回退）；`PATCH /v1/cards/:id` 支持可选 `expectedVersion` 乐观锁（冲突返回 `409` 与自愈提示）与 `checklistOps`（`add / update / remove`）局部增量更新，防止人机共编或多 Agent 同卡并行互相覆盖。`GET /v1/cards/:id` 支持 `?includeRevisions=false&eventLimit=N` 裁剪，`slate read` 与卡片初始 Prompt 默认跳过全量 `revisions` 快照并截断最近事件，更早时间线通过 `slate events` 按游标分页拉取。
2. **状态冲突自感知与 CLI 自愈闭环**：若卡片已处于目标状态（例如并行伙伴已推到 `review`），`POST /v1/cards/:id/status` 返回 `{ changed: false, currentStatus, lastStatusChange, recentOutputs, hint }`，由 Agent 自主决定用 `slate comment` 或 `slate output` 补充信息；`slate` CLI 完整展开 Zod 参数校验明细、冲突详情与各子命令 `--help`，并补齐 `slate agents` 只读协作者查询与 `slate upload` 附件上传。
3. **两层默认 Agent 与服务端路由**：支持「项目默认 Agent → 卡片默认 Agent（`cards.default_agent_id`，为空时跟随项目默认）」两层配置。人类新建 `todo` 卡片时不立即唤醒 Agent；点击待办卡「执行」或将卡片从 `todo` 移入 `doing` 时，自动唤醒该卡的有效默认 Agent；点击抽屉内「梳理」（`POST /v1/cards/:id/clarify`）会写入独立系统事件 `card_clarify_requested`（`011_card_clarify_event.sql`，仅记录于审计日志、不污染评论区）并唤醒有效默认 Agent 只读梳理卡片、保持当前状态不变；将卡片移回 `todo` 时，自动停止该卡正在运行的 Agent。卡内评论由服务端原子解析 `targetActorIds`（显式 `@mentions` > 回复目标 > 卡片默认 Agent > 单参与者 > 项目默认 Agent），并通过 SSE `wake` 推送给对应接入进程；Agent 忙碌期间收到的同卡多条排队事件会自动合并为 1 轮处理。
   - 卡片评论按主评论分组，楼内所有回复按事件顺序平铺，默认显示最近两条。前端沿 `replyTo` 确定所属主楼，提交和唤醒仍使用直接回复对象。楼内的「回复 @昵称」仅用于定位原回复，不写入正文或 `mentions`。
4. **结构化人机拍板（`slate ask`）**：Agent 遇到需要人工拍板的分支时可创建 `card_decisions` 待确认项，并写入独立审计事件 `decision_created`（不向评论区重复发问，响应返回自愈 `hint` 提示已挂起、免重复评论；`clearProcessing` 同步认领决策写入不误判 `no_write`），看板与状态栏高亮聚合待确认数；人在卡片抽屉一键选择或回复后，自动写入拍板记录并定向唤醒提问 Agent 继续推进，已拍板的决策记录集中在决策区折叠展示。
5. **项目助手与 AI 建卡（只读看板 CLI + 无交互权限）**：通过 `project_assistant_runs` 复用本机 CLI 能力整理建卡草稿或提出看板整理提案（新建/更新/归档卡片）。驱动层统一开启 `skipPermissions: true`（避免各 CLI 沙箱阻断本机 `127.0.0.1` 回环与非交互只读命令），同时仅注入只读模式 `slate` CLI（仅开放 `list / read / events / agents`，硬拦截所有看板写命令），并在 Prompt 中约束仅起草卡片/提案、不直接修改本地文件；所有看板写入动作必须经由人确认 `proposals` 后才会应用。
6. **真并行隔离（按需 Worktree）**：接入程序在默认 `auto` 模式下先按 `(cardId, agentId)` 分配轻量独立工作目录（`.slate-actors/<cardShort>/<actorShort>`，未绑 `rootPath` 时走默认沙箱）并在 Prompt 中注入只读项目原目录与 Git 可用提示；调研、方案、评审、文档等非改代码任务直接只读查阅原目录并通过 `slate output` 交付，不预先建分支；当任务确实需要修改 Git 仓库代码并验证测试时，Agent 自主调用 `slate worktree` 按需创建/复用独立 `git worktree` 与分支（`slate/<cardShort>/<driver>-<actorShort>`，目录 `.slate-worktrees/`）并自动回写协作者状态（显式 `worktree` 模式仍保持启动预建行为）；若卡片参与者记录中已有生效中的 worktree，续跑时会在 Prompt 中衔接该目录与分支以保持 `sessionId` 连续。运行时配置与 `slate` 启动脚本位于 `.local/`，不污染用户仓库。
   Agent 用 `path` 和 `branch` 挂载的代码产出，预览和访达定位按卡片、产出作者和分支匹配 `card_participants.work_dir`，优先从该工作目录解析相对路径。没有匹配记录或文件不存在时，沿用项目根目录（未绑定时为沙箱根目录）。绝对路径和 `~/` 路径直接解析。文件的真实路径始终须位于项目目录或沙箱内。
7. **任务附件与本机托管文件**：建卡、卡片附件区与评论区均支持上传图片（`png/jpeg/webp/gif`）及 PDF、日志、Markdown 等任意普通文件（单文件上限 20MB）；其中文本类附件与 Agent 托管产出支持页内预览（`GET /v1/attachments/:id/preview` / `GET /v1/cards/:id/outputs/:outputId/preview`），图片支持缩略图与全屏灯箱，前端统一提供「在访达中显示」（`POST /v1/attachments/:id/reveal` 与 `POST /v1/cards/:id/outputs/:outputId/reveal`）和「复制路径」（`GET /v1/attachments/:id/content` 对非栅格图片强制 `attachment` + `X-Content-Type-Options: nosniff` + 沙箱 CSP 防 XSS）；AI 一次拆多卡复用附件时由 `POST /v1/attachments/clone` 在本机直接 `copyFile` 克隆。卡片执行、评论附件 `@Agent` 与 AI 建卡均在 Prompt 中统一注入附件元信息与本机绝对路径，由各 CLI（Codex / Claude Code / Antigravity）按需通过本机路径读取图片与普通文件，AI 建卡沙箱自动做只读副本暂存而不污染用户仓库。

## Agent 驱动抽象边界与扩展机制

### 1. 接口定位与模式取舍

- **保持现有 `CliDriver` 极简接口与独立工厂实现**：`apps/agent/src/drivers/types.ts` 仅约定 6 个核心成员（`type`、`authMode`、`binaryPath`、`checkAuth`、可选 `startDeviceLogin / parseDeviceOutput`、`run`）以及无业务分支的底层纯函数工具（`findExecutable`、`baseEnv`、`spawnCli`、`killProcessTree`、`stripAnsi`、`detectAuthFailure`、`classifyCommandStep`、`classifyToolStep`）。
- **不引入模板方法基类，不引入动态插件/目录扫描机制**：三大 CLI（`codex` / `claude-code` / `antigravity`）在参数构造、Prompt 投递方式（stdin 管道 vs `-p=` 参数及日志脱敏）、鉴权探测协议（子进程纯文本 / JSON / 本地目录探测与 mtime 自恢复）、流式 NDJSON 状态机、`resumeUnavailable` 归因上高度异构；强抽基类只会导致钩子膨胀、破坏单文件自洽，而动态插件机制违背静态契约边界与「显式优于隐式」原则。
- **可收拢的静态元数据 vs 保留独立的 CLI 差异**：
  - **可收拢（显式注册表方向）**：驱动 ID 枚举与展示名（`packages/contracts/src/shared.ts`）；接入侧的工厂映射、CLI 命令名、工作区技能目录（`.agents/skills/slate-card` / `.claude/skills/slate-card`）与隔离引导文件名（`AGENTS.md` / `CLAUDE.md`）。后续演进优先在 `apps/agent/src/drivers/index.ts` 使用 `Record<DriverType, ...>` 显式注册表替代 `if/else` 兜底与硬编码数组，由 TypeScript 编译期强制穷尽校验，并驱动 `workspace.ts` 自动同步 `.git/info/exclude`。
  - **保留独立**：各 CLI 的参数拼接与环境变量透传、鉴权探测与缓存/失效恢复策略、可选设备授权流、流式协议解析状态机及退出错误归因，继续内聚在各自 `drivers/<driver>.ts` 文件内。

### 2. 数据库 `driver` 字段 `CHECK` 约束演进策略

- 当前 `agents`（`001_initial.sql`，被 5 张子表通过 `ON DELETE CASCADE` 引用）与 `card_agent_runs`（`009_card_agent_runs.sql`，随历史执行轮次增长体积最大）均带有严格枚举约束 `CHECK (driver IN ('codex', 'claude-code', 'antigravity'))`。由于 SQLite 不支持原地修改 `CHECK` 约束，沿用枚举约束意味着每新增一个驱动都要执行一次双表重建迁移（依赖 `migrate.ts` 事务外关闭 `PRAGMA foreign_keys = OFF` 并执行 `PRAGMA foreign_key_check`）。
- **演进约定**：当前仅 3 个驱动时不提前发空迁移；**在引入第 4 个驱动时，通过唯一一次双表重建迁移**将两张表的 `driver` 约束放宽为小写安全 slug 结构约束：
  ```sql
  driver text NOT NULL CHECK (length(driver) BETWEEN 1 AND 64 AND driver GLOB '[a-z0-9]*' AND driver NOT GLOB '*[^a-z0-9_-]*')
  ```
  此后精确驱动白名单校验由单一真相源 `@slate/contracts`（`driverTypeSchema`）统一把关，存储层仍保证非空与分支/文件名安全，第 5 个及之后的驱动接入数据库迁移成本降为 0。

### 3. 新增 Agent 驱动类型接入清单

新增驱动 ID 须为小写安全 slug（`[a-z0-9][a-z0-9_-]*`，用于 Git 分支名与凭据文件名），按以下顺序完成接入：

| 层次 | 触点文件 | 必改内容与防漏要点 |
| --- | --- | --- |
| **1. 共享契约（必改）** | `packages/contracts/src/shared.ts` | 扩充 `driverTypeSchema` 枚举与 `driverLabels` 映射（全栈类型与 Zod 校验唯一源头） |
| **2. 数据库与 API（必改）** | `apps/api/src/db/0XX_*.sql`、`apps/api/src/db/migrate.ts`、`apps/api/src/domain/agents.ts` | 按上述演进策略新增迁移（严禁改历史迁移）并在 `migrationNames` 登记；若新驱动支持 `device_flow` 或非 `local_session` 默认鉴权，同步更新 `defaultAuthModeForDriver` 与 `validateVerificationUri` |
| **3. 驱动实现与注册（必改）** | `apps/agent/src/drivers/<driver>.ts`、`apps/agent/src/drivers/index.ts`、`apps/agent/src/drivers/types.ts` | 实现独立 `CliDriver` 工厂并导出纯解析函数便于直测；在 `drivers/index.ts` 同时登记 `createDriver` 与 `detectInstalledDrivers`；若新 CLI 工具名或 401 文案超出通用词表，按需补充 `classifyToolStep` / `detectAuthFailure` |
| **4. 工作区技能路径（按需必改）** | `apps/agent/src/workspace.ts` | 若新 CLI 不读取 `.agents/skills/slate-card` 与 `AGENTS.md`，同步更新技能目录、隔离引导文件名，**并务必将新技能目录加入 `ensureGitInfoExclude`**，避免污染用户仓库 `git status` |
| **5. 前端品牌图标（必改）** | `apps/web/src/BrandMarks.tsx`（及 `assets/agents/`、`public/third-party-notices.txt`） | 补齐 `DriverGlyph` 图标（其余前端页面已全量消费 `driverLabels` 与 `DriverGlyph`，无需逐页改动） |
| **6. CLI 文案与测试（配套）** | `apps/agent/src/multi.ts`、`apps/api/src/cli/agent-credential.ts`、`cli/bin/slate.mjs`、`scripts/dev-up.mjs`、`apps/web/src/i18n/{zh-CN,en}.ts`、`apps/agent/test/drivers.test.ts` | 更新探测空态/启动 Banner/用法提示文案，补充驱动参数、流式解析、鉴权失效与 resume 退化单测，运行 `pnpm check` 与 `pnpm build` 验收 |
