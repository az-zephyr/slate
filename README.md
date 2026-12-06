# Slate · 人机协同看板

中文 | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.18%20%3C23-339933?logo=node.js&logoColor=white)](package.json)
[![pnpm](https://img.shields.io/badge/pnpm-9.x-F69220?logo=pnpm&logoColor=white)](package.json)

面向本机单人日常研发与通用任务协作的本地优先（Local-First）人机协同看板（React 19 + Vite / Fastify + `node:sqlite` / 本地多 CLI Agent 接入），解决“任务散落在不同 Agent 对话框里难以跟踪、并行协作和沉淀产出”的问题。

## 核心特性

- **本机单人、零外部依赖、开箱即用**：API 与前端默认仅绑定 `127.0.0.1`，数据保存在本地 SQLite，无需数据库服务、无需登录切换；所有 Agent 均通过官方未修改 CLI 本地拉起，不读取也不转发本地 OAuth 凭据。
- **人机共编活文档 + Issue 式评论区**：任务卡片支持 Markdown 与 Mermaid 渲染、Checklist（增量并发更新）、标签、子任务卡片、图片/文件附件、托管产出页内预览与本机访达定位；每次编辑自动留痕只读审计快照（支持查看前后 diff 与复制旧版）。Agent 可自由读写、拆卡并推至 `review`，最终由人验收标为 `done`。
- **单卡多 Agent 真并行 + 按需 Worktree 隔离**：首批支持 **Codex / Claude Code / Antigravity** 本地 CLI 驱动。支持「项目默认 Agent → 卡片默认 Agent」两层路由与评论区 `@` 多选精准唤醒；默认分配轻量独立目录防写冲突，非改代码任务零冗余分支，确实需要改 Git 仓库代码时再通过 `slate worktree` 按需创建独立分支与工作树；支持同卡串行、跨卡并发（默认并发 5）与可折叠实时执行步骤流回放。
- **结构化人机拍板（`slate ask`）**：Agent 遇到方案取舍或阻塞时可发起带选项的待确认决策，看板卡片与状态栏实时高亮聚合计数；人在卡片抽屉一键点选或回复后，自动写入评论并定向唤醒提问 Agent 续跑。
- **硬只读沙箱项目助手 & AI 建卡**：内置停靠式项目助手面板与 AI 建卡弹窗，复用本机 CLI 能力提供流式预览、上下文感知拆卡/起草以及看板整理提案；助手全程运行在只读沙箱中，所有新建、更新或归档提案均须人工确认后才会应用。
- **状态冲突自感知与 CLI 自愈闭环**：多 Agent 并行推进到同一状态（如 `review`）或出现并发编辑冲突（`409`）时，API 返回当前状态、最近变更者与最新快照摘要，由 Agent 自主通过 `slate comment` / `slate output` 补充说明或合并重试。

## 典型协作流

1. **建卡与拆解**：手动创建或通过 AI 建卡将模糊想法整理为带正文、Checklist 与附件的任务卡片。
2. **拖入执行 / `@` 唤醒**：点击「执行」、将卡片拖入 `doing` 或在评论区 `@Agent`（支持多选并行），本地 CLI 自动在隔离目录接手推进，并实时推送执行步骤流。
3. **中途拍板与共编**：Agent 遇阻时通过 `slate ask` 抛出选项，人一键拍板续跑；双方可随时共编活文档、互看产出或在评论区补充附图说明。
4. **产出审阅与验收**：Agent 通过 `slate output` 托管报告/制品或挂载代码分支并推进至 `review`，人在抽屉中直接预览产出，确认无误后标记 `done`。

## 环境要求

- **Node.js**：`>=22.18 <23`（使用内置 `node:sqlite`）
- **包管理器**：`pnpm@9.x`
- **本地 CLI（至少安装并登录其一）**：Codex / Claude Code / Antigravity（若暂不启动 Agent，可加 `--no-agents` 仅体验看板）

## 快速启动

### 方式一：npm 一键全局安装（推荐）

```sh
npm i -g @az-zephyr/slate
slate
```

执行 `slate` 会在 `http://127.0.0.1:3100` 启动看板（同端口托管前端与 API）、自动打开浏览器，并探测接入本机已安装的 Codex / Claude Code / Antigravity；数据默认保存在 `~/.slate`。

常用参数：

```sh
slate --port 3200            # 指定监听端口
slate --home ~/my-slate      # 指定本地数据目录
slate --no-agents            # 仅启动看板，不自动拉起本地 CLI Agent
slate --no-open              # 启动后不自动打开浏览器
slate agents --drivers codex # 单独管理 / 重连指定 CLI 驱动
```

### 方式二：从源码运行（本地开发）

```sh
pnpm install --frozen-lockfile   # 首次安装依赖
pnpm start:local                 # 启动 API (3100) + Web (5173)，并自动探测接入本机已安装的 CLI
```

启动后在浏览器打开 [http://localhost:5173](http://localhost:5173) 即可使用。

> 如只想启动看板服务、不自动拉起本地 Agent，可运行 `pnpm start:local --no-agents`（或 `pnpm dev`）。

### 源码模式下单独管理 / 重启 CLI 接入（可选）

```sh
pnpm start:agents                                          # 自动探测并启动全部已安装 CLI
pnpm start:agents --drivers codex,antigravity,claude-code  # 显式指定要启动的驱动
pnpm start:agent --driver codex --name "Codex"             # 单独启动某一个驱动
```

首次启动会自动向本机看板注册并将凭据保存至 `.local/agent-<driver>-<id>.json`（权限 `0600`），按 `agentId` 独立加锁，支持同机同时运行多个 CLI。

## 仓库结构

```text
packages/contracts   # 前后端与 Agent 共享的 Zod Schema 与 TypeScript 契约
apps/api             # Fastify + node:sqlite 单体 API、服务端 @ 路由与 SSE 事件流
apps/agent           # 本地 CLI 驱动、并发事件循环、工作区/Worktree 隔离与助手执行
apps/web             # React 19 + Vite 看板前端、卡片抽屉、项目助手与实时步骤流
scripts/slate-cli.mjs # 注入给本地 CLI Agent 调用的统一 `slate` 命令行工具
skills/slate-card    # 运行时卡片协作规范（SKILL.md）
```

## 验证与质量门禁

```sh
pnpm check      # 一键执行 Biome lint + typecheck + 全部单元测试（contracts / api / agent / web / slate CLI）
pnpm format     # 使用 Biome 自动格式化并修复代码风格
pnpm build      # 全量构建校验
pnpm test:e2e   # 端到端 Playwright 验证
```

## 延伸文档

- 架构、数据模型与协同规则：[docs/architecture.md](docs/architecture.md)
- Agent 卡片协作与 `slate` CLI 指南：[skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- 仓库开发与工程规范：[AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## 致谢

感谢 **Antigravity**、**Code** 和 **GrokBots** 对本项目的助力——尤其是 **Antigravity**，在它加入之后，Slate 才得以快速推进并落地成形。
