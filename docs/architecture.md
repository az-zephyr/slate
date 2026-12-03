# Slate · 架构说明

本机单人开箱即用的人机协同看板（React / Vite + Node / Fastify + SQLite `node:sqlite`），支持多本地 CLI Agent（Codex / Claude Code / Antigravity）同卡真并行与 `@` 指定执行。

## 目录结构

- `packages/contracts`（`@slate/contracts`）：前后端与接入程序共享的 Zod 校验与 TypeScript 合约。
- `apps/api`（`@slate/api`）：Fastify + SQLite 单体 API、服务端 `@` 路由、SSE 事件流、项目助手任务编排、结构化决策与本地产出文件安全预览。
- `apps/agent`（`@slate/agent`）：多驱动本地 CLI 接入程序（`CliDriver` 抽象、Git Worktree / 独立目录隔离、按 `agentId` 独立锁、单 Agent 跨卡并发调度（默认并发 5，支持 `--concurrency` / `SLATE_AGENT_CONCURRENCY`，同卡串行、同工作目录互斥）、心跳、执行期 401 鉴权追踪、项目助手执行与 SSE 唤醒）。
- `apps/web`（`@slate/web`）：四列拖拽看板、AI 建卡与手动建卡弹窗、停靠式项目助手面板、单栏活文档 + Issue 评论区与待确认决策抽屉、独立只读审计弹窗与本机 Agent 管理面板。
- `scripts/slate-cli.mjs` & `skills/slate-card/SKILL.md`：供本地 CLI 调用的统一 `slate` 工具与协作说明。

## 数据模型（`001`–`006` 迁移）

| 表 | 职责 |
| --- | --- |
| `projects` | 项目、绑定真实本机目录 `root_path`、项目默认 Agent `default_agent_id` 与工作区隔离策略 `parallel_mode` |
| `agents` | 已注册的本地 CLI Agent（`codex / claude-code / antigravity`）、Bearer 凭据哈希、`auth_mode`、心跳在线态与登录态 |
| `agent_login_requests` | 仅用于 `device_flow` 类驱动（如 Codex）的设备授权登录流程 |
| `cards` | 人机共编的任务卡片：标题、Markdown `body`、`status (todo/doing/review/done)`、优先级、标签、`checklist`、`outputs`、卡片默认 Agent `default_agent_id`（`004_card_default_agent.sql`）、父子关系与归档 |
| `card_revisions` | 每次卡片内容编辑自动保存的只读 `before_snapshot / after_snapshot` 审计快照 |
| `card_participants` | 单卡多 Agent 实时参与态、工作目录/分支、120s 可续租的处理租约，以及上轮执行终态 `last_outcome / last_outcome_event_id / last_outcome_summary`（`007_participant_last_outcome.sql`） |
| `event_counter / card_events` | 全局单调 `server_seq` 事件流，持久化服务端解析出的 `mentions`、`targetActorIds` 与 `routingReason` |
| `project_assistant_runs` | 项目级 AI 助手对话与 AI 建卡草稿任务（`002_project_assistant.sql`），记录 `thread_id`、`session_id` 复用、输入附件 `attachment_ids`（`005_card_attachments.sql`）、结构化草稿/提案及已应用的动作 ID |
| `card_decisions` | Agent 执行卡片遇阻时通过 `slate ask` 发起的结构化待确认决策（`003_card_decisions.sql`），支持选项列表与人一键拍板/忽略 |
| `card_attachments` | 统一管理落盘在 `.local/uploads/` 的文件（`005_card_attachments.sql`、`006_comment_attachments.sql`、`008_output_attachments.sql`）：按 `event_id` 与 `output_id` 严格区分卡片输入资料、评论内附图与托管产出文档/文件（Markdown 报告、截图、制品），支持预览/下载与删卡自动清理，服务启动自动清理超过 24 小时未绑定的孤儿附件 |

## 核心协同规则

1. **权限、并发防踩踏与只读审计**：人与 Agent 均可建卡/拆子卡、编辑正文/清单/标签、上传附件、挂载产出并自由流转 `todo / doing / review`；`done` 仅由人验收标记。每次编辑均写入 `card_revisions` 只读审计快照（不做虚假回退）；`PATCH /v1/cards/:id` 支持可选 `expectedVersion` 乐观锁（冲突返回 `409` 与自愈提示）与 `checklistOps`（`add / update / remove`）局部增量更新，防止人机共编或多 Agent 同卡并行互相覆盖。`GET /v1/cards/:id` 支持 `?includeRevisions=false&eventLimit=N` 裁剪，`slate read` 与卡片初始 Prompt 默认跳过全量 `revisions` 快照并截断最近事件，更早时间线通过 `slate events` 按游标分页拉取。
2. **状态冲突自感知与 CLI 自愈闭环**：若卡片已处于目标状态（例如并行伙伴已推到 `review`），`POST /v1/cards/:id/status` 返回 `{ changed: false, currentStatus, lastStatusChange, recentOutputs, hint }`，由 Agent 自主决定用 `slate comment` 或 `slate output` 补充信息；`slate` CLI 完整展开 Zod 参数校验明细、冲突详情与各子命令 `--help`，并补齐 `slate agents` 只读协作者查询与 `slate upload` 附件上传。
3. **两层默认 Agent 与服务端路由**：支持「项目默认 Agent → 卡片默认 Agent（`cards.default_agent_id`，为空时跟随项目默认）」两层配置。人类新建 `todo` 卡片时不立即唤醒 Agent；点击待办卡「执行」或将卡片从 `todo` 移入 `doing` 时，自动唤醒该卡的有效默认 Agent；将卡片移回 `todo` 时，自动停止该卡正在运行的 Agent。卡内评论由服务端原子解析 `targetActorIds`（显式 `@mentions` > 回复目标 > 卡片默认 Agent > 单参与者 > 项目默认 Agent），并通过 SSE `wake` 推送给对应接入进程；Agent 忙碌期间收到的同卡多条排队事件会自动合并为 1 轮处理。
4. **结构化人机拍板（`slate ask`）**：Agent 遇到需要人工拍板的分支时可创建 `card_decisions` 待确认项（响应返回自愈 `hint`，提示已自动写评论并挂起、免重复评论），看板与状态栏高亮聚合待确认数；人在卡片抽屉一键选择或回复后，自动写入评论并定向唤醒提问 Agent 继续推进。
5. **项目助手与 AI 建卡（硬只读沙箱）**：通过 `project_assistant_runs` 复用本机 CLI 能力整理建卡草稿或提出看板整理提案（新建/更新/归档卡片）。驱动层对项目助手统一开启 `readOnly: true`（Codex 使用 `--sandbox read-only`、Claude Code 使用 `--permission-mode dontAsk` + 只读工具白名单与写工具黑名单、Antigravity 使用 `--mode plan --sandbox`），并仅注入只读模式 `slate` CLI（仅开放 `list / read / events / agents`，硬拦截所有写命令）；所有看板写入动作必须经由人确认 `proposals` 后才会应用。
6. **真并行隔离**：接入程序在真实 Git 仓库下默认按 `(cardId, agentId)` 自动创建独立 `git worktree` 与分支（`slate/<cardShort>/<driver>-<actorShort>`，目录 `.slate-worktrees/`），普通目录按 `.slate-actors/` 隔离；运行时配置与 `slate` 启动脚本位于 `.local/`，不污染用户仓库。
7. **输入附件与多模态感知**：上传的截图、设计稿、日志或文档落盘到 `.local/uploads/<projectId>/<yyyy-mm>/<uuid><ext>`，经 `GET /v1/attachments/:id/content` 强制 `X-Content-Type-Options: nosniff`（仅 `png/jpeg/webp/gif` 允许 `inline` 预览，`.svg/.html` 等一律强制 `attachment` 下载）。卡片执行、评论附图 `@Agent` 与 AI 建卡均在 Prompt 中注入附件元信息与本机绝对路径，Codex 额外通过 `-i <imagePath>` 直接传图（续跑会话优先传本次评论附图），AI 建卡沙箱自动做只读副本暂存而不污染用户仓库。
