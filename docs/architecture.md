# Slate · 架构说明

本机单人开箱即用的人机协同看板（React / Vite + Node / Fastify + SQLite `node:sqlite`），支持多本地 CLI Agent（Codex / Claude Code / Antigravity / Pi Agent）同卡真并行与 `@` 指定执行。

## 目录结构

- `packages/contracts`（`@slate/contracts`）：前后端与接入程序共享的 Zod 校验与 TypeScript 合约。
- `apps/api`（`@slate/api`）：Fastify + SQLite 单体 API、服务端 `@` 路由、SSE 事件流、项目助手任务编排、结构化决策与本地产出文件安全预览。
- `apps/agent`（`@slate/agent`）：多驱动本地 CLI 接入程序（`CliDriver` 抽象、Git Worktree / 独立目录隔离、按 `agentId` 独立锁、单 Agent 跨卡并发调度（同卡串行、跨卡并发）、心跳、执行期 401 鉴权追踪、项目助手执行与 SSE 唤醒）。
- `apps/web`（`@slate/web`）：二态（未完成 / 已完成）自适应卡片墙与多 Agent 协作信号筛选（运行中 / 待拍板 / 未读）、AI 建卡与手动建卡弹窗、停靠式项目助手面板、单栏活文档 + Issue 评论区与待确认决策抽屉、独立只读审计弹窗与本机 Agent 管理面板。
- `scripts/slate-cli.mjs` & `skills/slate-card/SKILL.md`：供本地 CLI 调用的统一 `slate` 工具与协作说明。

## 数据模型（`001`–`019` 迁移）

| 表 | 职责 |
| --- | --- |
| `projects` | 项目、绑定真实本机目录 `root_path`、项目默认 Agent `default_agent_id` 与工作区隔离策略 `parallel_mode` |
| `agents` | 已注册的本地 CLI Agent（`codex / claude-code / antigravity / pi-agent`，`015_relax_driver_check.sql` 起以小写安全 slug 结构约束兜底）、实例级运行参数 `config`（`019_agent_config.sql`，含 `model / effort / provider`）、Bearer 凭据哈希、`auth_mode`、心跳在线态与登录态 |
| `agent_login_requests` | 仅用于 `device_flow` 类驱动（如 Codex）的设备授权登录流程 |
| `cards` | 人机共编的任务卡片：标题、Markdown `body`、`status (open/done)`（`017_simplify_card_status.sql` 收敛为人类二态生命周期标记）、优先级、可选预设颜色 `color (red/orange/yellow/green/blue/purple/gray)`（`010_card_color.sql`）、标签、`checklist`、`outputs`、卡片默认 Agent `default_agent_id`（`004_card_default_agent.sql`）、看板自由摆放坐标 `wall_placements` 与人类已读游标 `human_read_seq`（`018_card_board_state.sql`，支持跨端/远程一致同步）、父子关系与归档 |
| `card_revisions` | 每次卡片内容编辑自动保存的只读 `before_snapshot / after_snapshot` 审计快照 |
| `card_participants` | 单卡多 Agent 实时参与情况（单卡上限 `CARD_MAX_PARTICIPANTS = 10`，与单次 `COMMENT_MAX_MENTIONS = 10` 对齐）、工作目录/分支、120s 可续租的处理租约 `processing_until`，以及上轮执行终态 `last_outcome / last_outcome_event_id / last_outcome_summary`（`007_participant_last_outcome.sql`、`014_drop_participant_state.sql` 移除冗余 `state` 列） |
| `event_counter / card_events` | 全局单调 `server_seq` 事件流，持久化服务端解析出的 `mentions`、`targetActorIds` 与 `routingReason` |
| `project_assistant_runs` | 项目级 AI 助手对话与 AI 建卡草稿任务（`002_project_assistant.sql`），记录 `thread_id`、`session_id` 复用、输入附件 `attachment_ids`（`005_card_attachments.sql`）、结构化草稿/提案及已应用的动作 ID |
| `card_decisions` | Agent 执行卡片遇阻时通过 `slate ask` 发起的结构化待确认决策（`003_card_decisions.sql`），支持选项列表与人一键拍板/忽略 |
| `card_attachments` | 统一管理落盘在 `.local/uploads/` 的本机托管文件（`005_card_attachments.sql`、`006_comment_attachments.sql`、`008_output_attachments.sql`）：支持图片与任意普通文件作为卡片附件、AI 建卡附件、评论附件或托管产出，支持服务端 `copyFile` 克隆（`POST /v1/attachments/clone`）、页内文本预览（`GET /v1/attachments/:id/preview`）、本机文件定位（`POST /v1/attachments/:id/reveal`）与删卡自动清理，服务启动自动清理超过 24 小时未绑定的孤儿附件 |
| `card_agent_runs` | 卡片级 Agent 执行轮次与结构化步骤轨迹（`009_card_agent_runs.sql`）：记录每轮 `runId` 的状态（`running/completed/no_write/failed/stopped`）、工作目录/分支、摘要与最近 80 条结构化步骤（`slate / command / tool / message / status`），驱动 SSE `card_run_step` 实时推送与卡片抽屉历史回放 |

## Agent 构建与工具设计原则

新增或演进 `slate` CLI、Prompt 注入与服务端协作能力时，遵循以下设计标尺（具体实现见下方「核心协同规则」）：

1. **提供工具，不编排行为**：把探索、试错与路径决策权留给模型，代码只负责安全边界、状态机、路由与止停等确定性主干。所有 Prompt、`SKILL.md`、CLI `--help` 与 API `hint` 都只清晰陈述当前的客观状态、上下文与约束，不替 Agent 预设僵硬的操作步骤，让模型基于现场事实自主决定下一步。
2. **工具精简、正交，粒度对齐意图**：命令集保持低重叠，高频复合意图适度封装，低频长尾靠正交原语组合，避免轮次爆炸。
3. **硬约束下沉到环境与工具**：不可妥协的权限、只读隔离与状态红线由服务端和工具硬拦截，不靠 Prompt 约束。
4. **返回自带自愈信息**：冲突、校验失败或无操作（no-op）均返回结构化上下文、客观状态事实与可用选项（而非指令式操作剧本），支持模型自主恢复。
5. **上下文渐进披露**：默认只注入高信噪比摘要与索引，历史详情和大文件交由 Agent 按需拉取。
6. **并发安全与增量优先**：默认面向人机共编与多 Agent 并行设计，优先支持乐观锁、局部增量更新、幂等与事件合并。
7. **重隔离按需延迟分配**：不对每次唤醒预分配重资源，只读任务保持轻量，确需写代码或隔离环境时再由 Agent 按需申请。
8. **人机交接一等化与全程白盒**：将人工拍板与验收沉淀为结构化原语，状态完全外置，配合审计快照与执行轨迹确保过程可观测、可中断、可续跑。

## 核心协同规则

1. **权限、并发防踩踏与只读审计**：人与 Agent 均可建卡/拆子卡、编辑正文/清单/标签、上传附件与挂载产出；`status (open / done)` 仅作为人类生命周期标记，由人手动切换且不触发任何 Agent 启停（Agent 不修改卡片状态，CLI 已移除 `slate status`）；归档仅允许作用于已完成（`done`）卡片，已归档卡片冻结状态变更直至手动取消归档（未完成且不再需要的任务直接删除）。每次编辑均写入 `card_revisions` 只读审计快照（不做虚假回退）；`PATCH /v1/cards/:id` 支持可选 `expectedVersion` 乐观锁（冲突返回 `409` 与自愈提示）与 `checklistOps`（`add / update / remove`）局部增量更新，防止人机共编或多 Agent 同卡并行互相覆盖。`GET /v1/cards/:id` 支持 `?includeRevisions=false&eventLimit=N` 裁剪，`slate read` 与卡片初始 Prompt 默认跳过全量 `revisions` 快照并截断最近事件，更早时间线通过 `slate events` 按游标分页拉取。
2. **CLI 自愈闭环**：`slate` CLI 完整展开 Zod 参数校验明细、冲突详情与各子命令 `--help`，并提供 `slate agents` 只读协作者查询与 `slate upload` 附件上传。
3. **两层默认 Agent、显式启停与服务端路由**：支持「项目默认 Agent → 卡片默认 Agent（`cards.default_agent_id`，为空时跟随项目默认）」两层配置。新建卡片默认静默创建（传 `autoStart: true` 或 `@mentions` 时显式唤醒）；点击卡片「执行」（`POST /v1/cards/:id/start`）写入 `agent_start_requested`（`017_simplify_card_status.sql`）并显式唤醒有效默认 Agent；停止通过显式 `POST /v1/cards/:id/agents/:agentId/stop` 触发（卡面支持单停或停止全部，标记「已完成」不会停止运行中的 Agent）；点击抽屉内「AI 规划」（`POST /v1/cards/:id/clarify`）写入独立系统事件 `card_clarify_requested`（`011_card_clarify_event.sql`，仅记录于审计日志、不污染评论区）并唤醒有效默认 Agent 只读规划卡片；协作者上轮执行以 `failed` / `no_write` / `stopped` 结束且卡片未归档/未完成时，可在协作者状态条点击「重试」（`POST /v1/cards/:id/agents/:agentId/retry`），写入独立事件 `agent_retry_requested`（`016_agent_retry_event.sql`）定向唤醒该 Agent 重跑。卡内评论由服务端原子解析 `targetActorIds`（显式 `@mentions` > 回复目标 > 卡片默认 Agent > 单参与者 > 项目默认 Agent），并通过 SSE `wake` 推送给对应接入进程；Agent 忙碌期间收到的同卡多条排队事件会自动合并为 1 轮处理。
   - 评论框的 `@All` 仅在本卡有至少两位已启用的协作者时显示，选中后将这些协作者加入 `mentions`，包括离线者。卡片外的项目 Agent 仍可单独提及。
   - 卡片评论按主评论分组，外层主评论按原有发表顺序倒序排列（最新在前，不受子回复影响顶楼），楼内回复按时间倒序平铺（最新在前），默认显示最新两条并在回复区底部提供「共 N 条回复，点击查看 / 收起」；单条长评论统一按约 6 行折叠。前端沿 `replyTo` 确定所属主楼，提交和唤醒仍使用直接回复对象。楼内的「回复 @昵称」仅用于定位原回复，不写入正文或 `mentions`。
4. **结构化人机拍板（`slate ask`）**：Agent 遇到需要人工拍板的分支时可创建 `card_decisions` 待确认项，并写入独立审计事件 `decision_created`（不向评论区重复发问，响应返回客观状态 `hint`，不中断当前进程；`clearProcessing` 同步认领决策写入不误判 `no_write`），看板与状态栏高亮聚合待确认数，协作者列表直接由未决 `card_decisions` 推导「等待你确认决策」展示；人在卡片抽屉一键选择或回复后，写入独立审计与唤醒事件 `decision_resolved`（`013_decision_resolved_event.sql`，不向评论区追加自动评论）并定向唤醒提问 Agent 继续推进，已拍板的决策记录集中在决策区折叠展示。
5. **项目助手与 AI 建卡（只读看板 CLI + 无交互权限）**：通过 `project_assistant_runs` 复用本机 CLI 能力整理建卡草稿或提出看板整理提案（新建/更新/归档卡片）。驱动层统一开启 `skipPermissions: true`（避免各 CLI 沙箱阻断本机 `127.0.0.1` 回环与非交互只读命令），同时仅注入只读模式 `slate` CLI（仅开放 `list / read / events / agents`，硬拦截所有看板写命令），并在 Prompt 中约束仅起草卡片/提案、不直接修改本地文件；所有看板写入动作必须经由人确认 `proposals` 后才会应用。
6. **按卡隔离与按需 Worktree**：接入程序在默认 `auto` 模式下按 `cardId` 分配轻量卡片独立工作目录（`.slate-actors/<cardShort>`，未绑 `rootPath` 时走 `sandbox/cards/<cardId>`）并在 Prompt 中客观说明当前工作区模式、项目原目录与 Git 可用状态；当任务需要修改 Git 仓库代码或使用独立分支时，Agent 可自主调用 `slate worktree` 按需创建/复用该卡片唯一的 `git worktree` 与分支（目录 `.slate-worktrees/<cardShort>`，分支 `slate/<cardShort>`）并自动回写协作者状态（显式 `worktree` 模式仍保持启动预建行为）。卡片一旦建过 worktree（任意 Agent 所建），同卡其他 Agent 在启动衔接或调用 `slate worktree` 时直接复用同一目录与分支，同时各自 CLI `sessionId` 仍按 `(cardId, agentId)` 独立保存。运行时配置与 `slate` 启动脚本位于 `.local/`，不污染用户仓库。
   Agent 用 `path` 和 `branch` 挂载的代码产出，预览和文件定位按卡片、产出作者和分支匹配 `card_participants.work_dir`，优先从该工作目录解析相对路径。没有匹配记录或文件不存在时，沿用项目根目录（未绑定时为沙箱根目录）。绝对路径和 `~/` 路径直接解析。文件的真实路径始终须位于项目目录或沙箱内。
7. **任务附件与本机托管文件**：建卡、卡片附件区与评论区均支持上传图片（`png/jpeg/webp/gif`）及 PDF、日志、Markdown 等任意普通文件（单文件上限 20MB）；其中文本类附件与 Agent 托管产出支持页内预览（`GET /v1/attachments/:id/preview` / `GET /v1/cards/:id/outputs/:outputId/preview`），图片支持缩略图与全屏灯箱，前端统一提供「在文件夹中显示」（`POST /v1/attachments/:id/reveal` 与 `POST /v1/cards/:id/outputs/:outputId/reveal`）和「复制路径」（`GET /v1/attachments/:id/content` 对非栅格图片强制 `attachment` + `X-Content-Type-Options: nosniff` + 沙箱 CSP 防 XSS）；AI 一次拆多卡复用附件时由 `POST /v1/attachments/clone` 在本机直接 `copyFile` 克隆。卡片执行、评论附件 `@Agent` 与 AI 建卡均在 Prompt 中统一注入附件元信息与本机绝对路径，由各 CLI（Codex / Claude Code / Antigravity / Pi Agent）按需通过本机路径读取图片与普通文件，AI 建卡沙箱自动做只读副本暂存而不污染用户仓库。
8. **同类型多实例与 Agent 显式互唤**：每个 Agent 实例在 `agents` 表以 `agentId` 为唯一主键（同驱动多实例零表迁移），各自独占 `.local/agent-<driver>-<agentId>.json` 凭据、进程锁、游标、会话表与心跳。运行中的 Agent 可通过 `slate agents spawn` 调用 `POST /v1/agents/spawn`（校验本机已安装驱动与默认全局 20 个实例硬上限，支持 `--max-agents-total` 启动参数或 `SLATE_MAX_AGENTS_TOTAL` 环境变量覆盖，只读项目助手硬拦截）按需拉起新实例，新实例游标从最新 `server_seq` 起步不回放历史；`multi.ts` 启动时按 `.local/agent-*.json` 自动恢复全部有效实例并清理 401 失效文件，人类可在 `AgentDrawer` 查看、暂停或删除实例（`DELETE /v1/agents/:id` 同步下发 `agent-deleted` 并清理本地文件）。Agent 评论（`slate comment`）与拆子卡（`slate create`）支持显式 `mentions` 唤醒其他在线 Agent，服务端与 `AgentLoop` 强制排除自身且禁止无 `mentions` 的隐式唤醒，`queries.ts` 同步计算目标响应态；同卡共享 1 目录/1 分支用于接力或只读评审，多实例真并行改代码通过拆子卡正交实现。
   - 空闲实例保留身份和会话绑定，继续计入注册上限。协作者可按 `agentId` 联系已有实例，也可申请新建。服务端不按驱动自动挑选实例，不因忙碌改派，也不因空闲回收。
9. **内置临时公网隧道远程访问（保持 `127.0.0.1` 回环边界）**：Slate 始终仅绑定 `127.0.0.1`，不直接裸露端口到公网。内置 `cloudflared` 依赖，支持命令行 `slate --remote` 或看板顶栏「远程」弹窗一键开启/关闭 Cloudflare Quick Tunnel（`GET /v1/remote/tunnel`、`POST /v1/remote/tunnel/start`、`POST /v1/remote/tunnel/stop`，仅宿主机本机可控制），自动放行当前临时公网 `Origin`、自动生成随机访问口令并生成带 `#access-token=...` 片段的一键扫码直达二维码（URL fragment 不经过代理日志，前端 `AuthGate` 自动换取 `HttpOnly; SameSite=Lax; Secure` Cookie 后立即抹除地址栏片段；本地回环与 Agent Bearer 凭据不受影响，关闭隧道或退出服务即自动失效并回收子进程）。对远程请求，宿主机专属接口（`/v1/local/pick-directory`、`/v1/attachments/:id/reveal`、`/v1/cards/:id/outputs/:outputId/reveal` 及隧道启停接口）统一返回 `403 HOST_ONLY`。

## Agent 驱动抽象边界与扩展机制

> 面向贡献者的完整接入规范、行为契约与测试清单见 [`docs/agent-driver-guide.md`](agent-driver-guide.md)。

### 1. 接口定位与模式取舍

- **保持现有 `CliDriver` 极简接口与独立工厂实现**：`apps/agent/src/drivers/types.ts` 仅约定 6 个核心成员（`type`、`authMode`、`binaryPath`、`checkAuth`、可选 `startDeviceLogin / parseDeviceOutput`、`run`）以及无业务分支的底层纯函数工具（`findExecutable`、`baseEnv`、`spawnCli`、`killProcessTree`、`stripAnsi`、`detectAuthFailure`、`classifyCommandStep`、`classifyToolStep`）。
- **不引入模板方法基类，不引入动态插件/目录扫描机制**：四大 CLI（`codex` / `claude-code` / `antigravity` / `pi-agent`）在参数构造、Prompt 投递方式（stdin 管道 vs `-p=` 参数及日志脱敏）、鉴权探测协议（子进程纯文本 / JSON / 可用模型表 / 本地目录探测与 mtime 自恢复）、流式 NDJSON 状态机、`resumeUnavailable` 归因上高度异构；强抽基类只会导致钩子膨胀、破坏单文件自洽，而动态插件机制违背静态契约边界与「显式优于隐式」原则。
- **静态元数据收拢（显式注册表） vs 独立 CLI 实现**：
  - **显式注册表**：驱动 ID 枚举与展示名单一定义在 `packages/contracts/src/shared.ts`；接入侧在 `apps/agent/src/drivers/index.ts` 通过 `DRIVER_SPECS: Record<DriverType, DriverSpec>` 集中登记 `create`、`cliCommand`、`skillDir`（`.agents/skills/slate-card` / `.claude/skills/slate-card` / `.pi/skills/slate-card`）与 `guideFile`（`AGENTS.md` / `CLAUDE.md`），由 TypeScript 编译期强制穷尽校验，并由 `workspace.ts` 自动同步 `.git/info/exclude`。
  - **保留独立**：各 CLI 的参数拼接与环境变量透传、鉴权探测与缓存/失效恢复策略、可选设备授权流、流式协议解析状态机及退出错误归因，继续内聚在各自 `drivers/<driver>.ts` 文件内。

### 2. 数据库 `driver` 字段 `CHECK` 约束演进策略

- 已通过 `015_relax_driver_check.sql` 一次性重建 `agents`（被 5 张子表通过 `ON DELETE CASCADE` 引用）与 `card_agent_runs`，将两张表的 `driver` 字段从硬编码枚举白名单放宽为小写安全 slug 结构约束：
  ```sql
  driver text NOT NULL CHECK (length(driver) BETWEEN 1 AND 64 AND driver GLOB '[a-z0-9]*' AND driver NOT GLOB '*[^a-z0-9_-]*')
  ```
- 精确驱动白名单校验由单一真相源 `@slate/contracts`（`driverTypeSchema`）统一把关，存储层仍保证非空与分支/文件名安全，后续新增第 5 个及之后的驱动数据库迁移成本为 0。

### 3. 新增 Agent 驱动类型接入清单

新增驱动 ID 须为小写安全 slug（`[a-z0-9][a-z0-9_-]*`，用于凭据文件名与数据库校验），按以下顺序完成接入：

| 层次 | 触点文件 | 必改内容与防漏要点 |
| --- | --- | --- |
| **1. 共享契约（必改）** | `packages/contracts/src/shared.ts` | 扩充 `driverTypeSchema` 枚举与 `driverLabels` 映射（全栈类型与 Zod 校验唯一源头） |
| **2. API 领域规则（按需）** | `apps/api/src/domain/agents.ts` | 数据库 `015` 起已无需为新驱动发迁移；仅当新驱动支持 `device_flow` 或非 `local_session` 默认鉴权时，更新 `defaultAuthModeForDriver` 与 `validateVerificationUri` |
| **3. 驱动实现与显式注册（必改）** | `apps/agent/src/drivers/<driver>.ts`、`apps/agent/src/drivers/index.ts`、`apps/agent/src/drivers/types.ts` | 实现独立 `CliDriver` 工厂并导出纯解析函数便于直测；在 `DRIVER_SPECS` 登记 `create / cliCommand / skillDir / guideFile`（编译期穷尽校验，且 `workspace.ts` 与 `.git/info/exclude` 自动生效）；若新 CLI 工具名或 401 文案超出通用词表，按需补充 `classifyToolStep` / `detectAuthFailure` |
| **4. 前端品牌图标（必改）** | `apps/web/src/BrandMarks.tsx`（及可选 `assets/agents/`、`public/third-party-notices.txt`） | 补齐 `DriverGlyph` 图标（其余前端页面已全量消费 `driverLabels` 与 `DriverGlyph`，无需逐页改动） |
| **5. CLI 文案与测试（配套）** | `cli/bin/slate.mjs`、`scripts/dev-up.mjs`、`apps/web/src/i18n/{zh-CN,en}.ts`、`apps/agent/test/` | 更新探测空态与启动 Banner 文案，补充驱动参数、流式解析、鉴权失效与 resume 退化单测，运行 `pnpm check` 与 `pnpm build` 验收 |
