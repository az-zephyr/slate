# Slate · 架构说明

本机单人开箱即用的人机协同看板（React / Vite + Node / Fastify + SQLite `node:sqlite`），支持多本地 CLI Agent（Codex / Claude Code / Antigravity）同卡真并行与 `@` 指定执行。

## 目录结构

- `packages/contracts`（`@slate/contracts`）：前后端与接入程序共享的 Zod 校验与 TypeScript 合约。
- `apps/api`（`@slate/api`）：Fastify + SQLite 单体 API、服务端 `@` 路由、SSE 事件流、项目助手任务编排、结构化决策与本地产出文件安全预览。
- `apps/agent`（`@slate/agent`）：多驱动本地 CLI 接入程序（`CliDriver` 抽象、Git Worktree / 独立目录隔离、按 `agentId` 独立锁、心跳、执行期 401 鉴权追踪、项目助手执行与 SSE 唤醒）。
- `apps/web`（`@slate/web`）：四列拖拽看板、AI 建卡与手动建卡弹窗、停靠式项目助手面板、单栏活文档 + Issue 评论区与待确认决策抽屉、独立只读审计弹窗与本机 Agent 管理面板。
- `scripts/slate-cli.mjs` & `skills/slate-card/SKILL.md`：供本地 CLI 调用的统一 `slate` 工具与协作说明。

## 数据模型（`001`–`003` 迁移）

| 表 | 职责 |
| --- | --- |
| `projects` | 项目、绑定真实本机目录 `root_path`、默认主 Agent `default_agent_id` 与真并行隔离策略 `parallel_mode` |
| `agents` | 已注册的本地 CLI Agent（`codex / claude-code / antigravity`）、Bearer 凭据哈希、`auth_mode`、心跳在线态与登录态 |
| `agent_login_requests` | 仅用于 `device_flow` 类驱动（如 Codex）的设备授权登录流程 |
| `cards` | 人机共编的任务卡片：标题、Markdown `body`、`status (todo/doing/review/done)`、优先级、标签、`checklist`、`outputs`、父子关系与归档 |
| `card_revisions` | 每次卡片内容编辑自动保存的只读 `before_snapshot / after_snapshot` 审计快照 |
| `card_participants` | 单卡多 Agent 实时参与态、工作目录/分支与 120s 可续租的处理租约 |
| `event_counter / card_events` | 全局单调 `server_seq` 事件流，持久化服务端解析出的 `mentions`、`targetActorIds` 与 `routingReason` |
| `project_assistant_runs` | 项目级 AI 助手对话与 AI 建卡草稿任务（`002_project_assistant.sql`），记录 `thread_id`、`session_id` 复用、结构化草稿/提案及已应用的动作 ID |
| `card_decisions` | Agent 执行卡片遇阻时通过 `slate ask` 发起的结构化待确认决策（`003_card_decisions.sql`），支持选项列表与人一键拍板/忽略 |

## 核心协同规则

1. **权限与只读审计**：人与 Agent 均可建卡/拆子卡、编辑正文/清单/标签、挂载产出并自由流转 `todo / doing / review`；`done` 仅由人验收标记。每次编辑均写入 `card_revisions` 只读审计快照（不做虚假回退）。
2. **状态冲突自感知**：若卡片已处于目标状态（例如并行伙伴已推到 `review`），`POST /v1/cards/:id/status` 返回 `{ changed: false, currentStatus, lastStatusChange, recentOutputs, hint }`，由 Agent 自主决定用 `slate comment` 或 `slate output` 补充信息。
3. **服务端路由**：写入建卡/评论事件时，服务端原子解析 `targetActorIds`（显式 `@mentions` > 回复目标 > 单参与者 > 项目默认主 Agent；多参与者未 `@` 时为公开评论 `[]`），并通过 SSE `wake` 推送给对应接入进程。
4. **结构化人机拍板（`slate ask`）**：Agent 遇到需要人工拍板的分支时可创建 `card_decisions` 待确认项，看板与状态栏高亮聚合待确认数；人在卡片抽屉一键选择或回复后，自动写入评论并定向唤醒提问 Agent 继续推进。
5. **项目助手与 AI 建卡**：通过 `project_assistant_runs` 复用本机 CLI 能力整理建卡草稿或提出看板整理提案（新建/更新/归档卡片），所有写入动作需由人确认后才会应用。
6. **真并行隔离**：接入程序在真实 Git 仓库下默认按 `(cardId, agentId)` 自动创建独立 `git worktree` 与分支（`slate/<cardShort>/<driver>-<actorShort>`，目录 `.slate-worktrees/`），普通目录按 `.slate-actors/` 隔离；运行时配置与 `slate` 启动脚本位于 `.local/`，不污染用户仓库。
