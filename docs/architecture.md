# Slate · 架构说明

本机单人开箱即用的人机协同看板（React / Vite + Node / Fastify + SQLite `node:sqlite`），支持多本地 CLI Agent（Codex / Claude Code / Antigravity）同卡真并行与 `@` 指定执行。

## 目录结构

- `packages/contracts`（`@slate/contracts`）：前后端与接入程序共享的 Zod 校验与 TypeScript 合约。
- `apps/api`（`@slate/api`）：Fastify + SQLite 单体 API、服务端 `@` 路由、SSE 事件流与本地产出文件安全预览。
- `apps/agent`（`@slate/agent`）：多驱动本地 CLI 接入程序（`CliDriver` 抽象、Git Worktree / 独立目录隔离、按 `agentId` 独立锁、心跳、执行期 401 鉴权追踪与 SSE 唤醒）。
- `apps/web`（`@slate/web`）：四列拖拽看板、单栏活文档 + Issue 评论区抽屉、独立只读审计弹窗与本机 Agent 管理面板。
- `scripts/slate-cli.mjs` & `skills/slate-card/SKILL.md`：供本地 CLI 调用的统一 `slate` 工具与协作说明。

## 数据模型（`001_initial.sql`）

| 表 | 职责 |
| --- | --- |
| `projects` | 项目、绑定真实本机目录 `root_path`、默认主 Agent `default_agent_id` 与真并行隔离策略 `parallel_mode` |
| `agents` | 已注册的本地 CLI Agent（`codex / claude-code / antigravity`）、Bearer 凭据哈希、`auth_mode`、心跳在线态与登录态 |
| `agent_login_requests` | 仅用于 `device_flow` 类驱动（如 Codex）的设备授权登录流程 |
| `cards` | 人机共编的任务卡片：标题、Markdown `body`、`status (todo/doing/review/done)`、优先级、标签、`checklist`、`outputs`、父子关系与归档 |
| `card_revisions` | 每次卡片内容编辑自动保存的只读 `before_snapshot / after_snapshot` 审计快照 |
| `card_participants` | 单卡多 Agent 实时参与态、工作目录/分支与 120s 可续租的处理租约 |
| `event_counter / card_events` | 全局单调 `server_seq` 事件流，持久化服务端解析出的 `mentions`、`targetActorIds` 与 `routingReason` |

## 核心协同规则

1. **权限与只读审计**：人与 Agent 均可建卡/拆子卡、编辑正文/清单/标签、挂载产出并自由流转 `todo / doing / review`；`done` 仅由人验收标记。每次编辑均写入 `card_revisions` 只读审计快照（不做虚假回退）。
2. **状态冲突自感知**：若卡片已处于目标状态（例如并行伙伴已推到 `review`），`POST /v1/cards/:id/status` 返回 `{ changed: false, currentStatus, lastStatusChange, recentOutputs, hint }`，由 Agent 自主决定用 `slate comment` 或 `slate output` 补充信息。
3. **服务端路由**：写入建卡/评论事件时，服务端原子解析 `targetActorIds`（显式 `@mentions` > 回复目标 > 单参与者 > 项目默认主 Agent；多参与者未 `@` 时为公开评论 `[]`），并通过 SSE `wake` 推送给对应接入进程。
4. **真并行隔离**：接入程序在真实 Git 仓库下默认按 `(cardId, agentId)` 自动创建独立 `git worktree` 与分支（`slate/<cardShort>/<driver>-<actorShort>`，目录 `.slate-worktrees/`），普通目录按 `.slate-actors/` 隔离；运行时配置与 `slate` 启动脚本位于 `.local/`，不污染用户仓库。
