<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**用任务卡片调度你的 Codex、Claude Code、Antigravity 与 Pi Agent**

把目标写在卡上，Agent 边做边推进、遇阻发起拍板、交付文档与代码分支——哪些任务在跑、哪些等你决定、哪些可以验收，扫一眼看板就清楚，不用再翻聊天记录。

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

中文 · [English](README.en.md) · [快速开始](#快速开始) · [核心场景](#核心场景) · [本地开发](#本地开发)

<br />

![看板上的六张真实研发任务卡。一张正在执行，一张待用户确认，另有一张待验收、一张已完成](docs/assets/board-overview.png)

</div>

<details>
<summary><strong>观看 44 秒完整协作演示</strong></summary>

https://github.com/user-attachments/assets/4423ec20-85f3-45d8-ab14-a04bb6cf123b

</details>

## 为什么用 Slate

- **复用已登录官方 CLI，零 API Key**：直接把本机已登录的 **Codex、Claude Code、Antigravity、Pi Agent** 接到同一块看板；各 CLI 使用自身官方登录态，Slate 不读取或转发任何凭据。
- **一屏掌控多卡并行与人工拍板**：告别在多个终端窗口间来回切换；Agent 遇阻时在卡片顶部推送结构化选项卡，看板底部汇总待确认数，拍板后自动续跑。
- **同卡多 Agent 接力，上下文不丢失**：在评论里 `@` 或点击「指派 Agent」随时交接或多人分工，此前的所有决策、讨论和产出都留在原卡上。
- **不只是写代码，支持多形态产出验收**：Agent 可更新 Markdown 文档与 Mermaid 图表、勾选清单、拆分子卡；支持页内直接预览 HTML 方案页、高清图片与文档，初稿与修订版并排保留对照验收。
- **轻量隔离，按需创建 Git Worktree**：每张卡的每位 Agent 拥有独立工作目录，调研和写作不建分支；需要修改 Git 仓库时，Agent 按需调用 `slate worktree` 创建独立工作树和分支。
- **单人本机优先**：默认仅监听 `127.0.0.1`，数据存于 `~/.slate`（内置 SQLite），零账号、零外部数据库。

## 快速开始

需要 **Node.js 24.4+**（推荐 **Node.js 26 LTS**）。要让 Agent 执行任务，请先在本机安装并登录至少一个支持的 CLI。

```sh
npm i -g @az-zephyr/slate
slate
```

启动后会自动打开本地看板 `http://127.0.0.1:3100`。只想先逛逛界面，可运行 `slate --no-agents`。

<details>
<summary>💡 试跑你的第一张任务卡</summary>

新建一张「写一段发布摘要」卡片，附上任意一份文档或 `CHANGELOG.md`。把下面这段话填入任务描述，创建卡片后点击「执行」：

> 从更新记录里挑出对新用户最有用的三项变化，写成中英文发布摘要。把两个版本放在同一份 Markdown 文件里。

</details>

## 核心场景

### 卡片内拍板、交接与多轮验收

- **结构化拍板**：Agent 需要你选方案时，问题会出现在卡片顶部，状态栏同步提示全局待确认数；选定方向并补充要求后，提问的 Agent 会带着你的答复继续执行。
- **同卡交接与协作**：可为项目或单张卡设置默认 Agent，也能在评论区 `@` 指定另一位接手或多位分工；执行步骤默认折叠可随时展开，所有编辑均保留只读修订历史。
- **多版本产出对照验收**：回复评论即可附截图或文件要求改稿；Agent 提交新版后，初稿与修订版并排留在「产出」区，支持页内预览 HTML、图片、Markdown 与 Mermaid，只有你能将卡片标记为「已完成」。

![Agent 给出两种执行态动效方案。用户选中「暖纸张流光动效」，并补充了保持卡片紧凑高度的要求](docs/assets/card-collaboration.png)

![产出区同时保留初稿与 v2 柔光版成果，评论区记录了用户的修改反馈与 Agent 响应](docs/assets/card-outputs.png)

### 空间助手与 AI 建卡

- **看板全局梳理**：按 `⌘K` 或 `Ctrl+K` 打开空间助手，问一句「哪些任务在等我？下一步先做什么？」它会引用相关卡片，列出建议的新建、更新或归档操作——只有你勾选并确认的项才会写回看板。
- **快速整理草稿**：手头只有零散想法、文档或截图时，用「AI 建卡」先整理成可编辑的任务草稿，确认后再创建。

![空间助手引用两张相关卡片，并列出两项待确认的新建与修改建议，勾选确认后才会写回看板](docs/assets/project-assistant.png)

## 支持的 Agent 与本机选项

| Agent | 本地 CLI | 登录方式 | 仅接入该驱动 |
| --- | --- | --- | --- |
| **Codex** | `codex` | `codex login` 或在看板 Agent 面板设备登录 | `slate --drivers codex` |
| **Claude Code** | `claude` | `claude auth login`（或在 `claude` 内执行 `/login`） | `slate --drivers claude-code` |
| **Antigravity** | `agy` | 复用本机已登录的 Antigravity CLI 会话 | `slate --drivers antigravity` |
| **Pi Agent** | `pi`（`@earendil-works/pi-coding-agent`） | 在 `pi` 内执行 `/login` 或配置对应厂商 API Key | `slate --drivers pi-agent` |

> **欢迎接入更多本地 CLI Agent！**
> 你常用的 Agent（如 Gemini CLI、OpenCode、Cursor CLI、Amp 等）还不在列表里？Slate 的驱动层采用显式注册表与独立驱动文件设计，**无需修改数据库迁移**，通常只需改动 4–5 个文件即可完整接入并自动获得并发调度、按需 Worktree 隔离与步骤轨迹回放。欢迎阅读 **[Agent 驱动接入规范](docs/agent-driver-guide.md)** 提交 PR，也欢迎先开 Issue 讨论！

```sh
slate --port 3200            # 更改看板端口
slate --home ~/my-slate      # 更改数据目录
slate --no-open              # 启动时不打开浏览器
slate --concurrency 3        # 调整单 Agent 跨卡最大并发数（默认 5）
slate --drivers codex        # 启动看板，只接入 Codex
slate agents --drivers codex # 为已运行的看板单独启动或重连 Codex
```

## 常见问题

- **需要单独配置 API Key 吗？** 不需要。Slate 直接调用你本机已安装的官方 CLI，沿用现有登录态与模型配置，不读取、提取或转发任何 OAuth 凭据。
- **会直接改乱我当前的 Git 分支吗？** 不会。调研、文档和评审默认在独立工作目录中只读查阅原仓库；需要改代码时，Agent 会通过 `slate worktree` 创建独立分支与工作树，不干扰主工作区。
- **数据会上传到第三方服务器吗？** Slate 本身完全在本机运行，默认仅监听 `127.0.0.1`，卡片数据与托管附件均存于 `~/.slate`。任务内容仅由你选定的官方 CLI 按其自身配置处理。

## 本地开发

在仓库根目录使用 Node.js `>=24.4`（推荐 26 LTS）和 pnpm 9.x：

```sh
pnpm install --frozen-lockfile
pnpm start:local  # 启动本地服务并接入已安装的 CLI
pnpm check        # 检查代码规范、类型并运行测试
pnpm build        # 构建全部工作区包
```

[架构与协作规则](docs/architecture.md) · [Agent 驱动接入规范](docs/agent-driver-guide.md) · [Agent 卡片操作与 CLI 命令](skills/slate-card/SKILL.md) · [仓库开发规范](AGENTS.md)

## License

[MIT](LICENSE)

## 致谢

感谢 **Antigravity**、**Codex** 和 **GrokBots** 对本项目的助力——尤其是 **Antigravity**，在它加入之后，Slate 才得以快速推进并落地成形。

感谢 [LINUX DO](https://linux.do/) 社区的开源分享精神，以及为开发者提供的技术交流与开源项目展示平台。
