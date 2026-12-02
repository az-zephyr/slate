# Slate · 人机协同看板

面向本机单人日常研发与任务协作的看板工作台（React / Vite + Node / Fastify + SQLite），解决“任务散落在不同 Agent 对话框里难以管理”的问题。

- **单人本机开箱即用**：仅绑定 `127.0.0.1`，无需登录切换，打开即用。
- **人机共编活文档 + Issue 式评论区**：任务卡片包含 Markdown 正文、Checklist、标签、子任务卡片、产出文件本地预览与纯净评论区；只读审计记录独立收口在顶部，支持查看前后差异与复制旧版。Agent 拥有充分的卡片读写、建卡/拆卡、编辑与状态流转权（Agent 推到 `review`，最终由人点 `done`）。
- **单卡多 Agent 真并行 + `@` 精准唤醒**：首批支持 **Codex / Claude Code / Antigravity** 本地 CLI 驱动；项目可绑定真实本地目录/Git 仓库（自动独立 `git worktree` 或专属目录防写冲突）并设置默认主 Agent；评论区支持 `@` 多选同时唤醒多个 Agent 并行推进。
- **结构化人机拍板（`slate ask`）**：Agent 遇到方案取舍或阻塞时可发起带选项的待确认决策，看板卡片与底部状态栏实时高亮待确认计数；人在卡片抽屉一键点选或回复后自动写入评论并定向唤醒提问 Agent 续跑。
- **项目助手与 AI 建卡**：内置停靠式项目助手面板与 AI 建卡弹窗，复用本机 CLI 能力支持流式预览、上下文感知拆卡/起草以及看板整理提案（新建、更新或归档卡片均需人工确认后应用）。
- **状态冲突自感知**：并行 Agent 重复推进到 `review` 等状态时，API 返回当前状态、最近变更者与已有产出摘要，由 Agent 自主通过 `slate comment` / `slate output` 补充说明。

## 快速启动

```sh
pnpm install --frozen-lockfile   # 首次运行
pnpm start:local                 # 启动 Slate API (3100) + Web (5173)，并自动探测接入本机已安装的 CLI
```

浏览器打开 [http://localhost:5173](http://localhost:5173) 即可使用。`pnpm start:local` 会自动探测本机已安装的 Codex / Claude Code / Antigravity 并完成注册与上线（如不想自动拉起 Agent，可加 `--no-agents`）。

### 单独管理 / 重启 CLI 接入（可选）

```sh
pnpm start:agents                                          # 自动探测并启动全部已安装 CLI
pnpm start:agents --drivers codex,antigravity,claude-code  # 显式指定要启动的驱动
pnpm start:agent --driver codex --name "Codex"             # 单独启动某一个驱动
```

首次启动会自动向本机看板注册并将凭据保存至 `.local/agent-<driver>-<id>.json`（权限 0600），按 `agentId` 独立加锁，支持同机同时运行多个 CLI。

## 验证与质量门禁

```sh
pnpm check      # 一键执行 Biome lint + typecheck + 全部单元测试（contracts / api / agent / slate CLI）
pnpm format     # 使用 Biome 自动格式化并修复代码风格
pnpm build      # 全量构建校验
pnpm test:e2e   # 端到端 Playwright 验证
```

## 延伸文档

- 架构、数据模型与协同规则：[docs/architecture.md](docs/architecture.md)
- Agent 卡片协作与 `slate` CLI 指南：[skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
