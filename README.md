<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**用自由卡片墙，调度多实例 Codex、Claude Code、Antigravity 与 Pi Agent 自主协作**

**Swarm it!** 把目标贴在自由卡片墙上，同一本地 CLI 可按需拉起多个独立实例并行干活；Agent 之间在原卡上自主 `@` 讨论、评审、共享隔离分支接力，遇阻再发起结构化拍板——哪些任务在跑、哪些等你拍板，扫一眼卡片墙就清楚。

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

中文 · [English](README.en.md) · [快速开始](#快速开始) · [核心场景](#核心场景) · [本地开发](#本地开发)

<br />

![v0.4 二态自由卡片墙：七张真实研发便签卡自由错落摆放，支持多实例 Agent 并行、顶部信号筛选与右下角便签槽抽卡](docs/assets/board-overview.png)

</div>

<details>
<summary><strong>观看 44 秒完整协作演示</strong></summary>

https://github.com/user-attachments/assets/bfacd55b-33e5-47c3-a038-21dd0cdc8c4c

</details>

## 为什么用 Slate

- **Swarm it! 同驱动多实例 & Agent 自主协作**：同一本地 CLI（如 `Antigravity` 与 `Antigravity #2`）可同时运行多个独立实例，支持 Agent 间通过评论区显式 `@` 路由自主讨论、评审与交接，并可在需要帮手时调用 `slate agents spawn` 按需自动拉起新实例。
- **二态自由卡片墙，像贴便签一样管任务**：告别固定四列束缚，精简为「未完成 / 已完成」二态自适应卡片墙，并将卡片状态与 Agent 显式启停解耦；拖动顶部和纸胶带自由摆放，点击或拖拽右下角彩色便签槽直接抽出行内草稿卡。
- **复用已登录官方 CLI，零 API Key**：直接接入本机已登录的 **Codex、Claude Code、Antigravity、Pi Agent**；各 CLI 沿用自身官方登录态，Slate 不读取或转发任何凭据。
- **一屏掌控多卡并行与结构化拍板**：顶部提供「运行中 / 待拍板 / 未读」信号筛选；Agent 遇阻时在卡片顶部推送结构化选项卡，拍板后自动带着你的决策续跑。
- **按卡隔离工作区与 Git Worktree，同卡无缝接力**：调研和写作默认零分支运行；需要改代码时按卡片创建独立工作目录与 Git Worktree 分支（`.slate-worktrees/<cardShort>`），同卡多位 Agent 共享同一分支接力开发、评审与合入。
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

### 二态自由卡片墙与便签槽抽卡

- **状态与执行彻底解耦**：精简为「未完成 / 已完成」两个视图，卡片状态纯粹代表你的任务生命周期，点击卡片上的「执行」或评论 `@` 显式启动 Agent；顶部「运行中 / 待拍板 / 未读」信号条一键聚焦当下最需要你关注的卡片。
- **便签槽抽卡 & 横条换色**：点击或拖拽右下角多色便签槽，直接在墙面抽出一张可移动的行内草稿卡；点击卡片顶部彩色横条即可弹出 8 色色板实时换色，拖动顶部和纸胶带自由摆放并按视图记住每张卡的位置。

![点击右下角便签槽抽出可移动行内草稿卡，点击顶部横条即可呼出 8 色色板自由换色](docs/assets/card-wall-draft.png)

### Swarm it! 同驱动多实例与 Agent 自主协作

- **同驱动多实例并行**：支持在同一本地 CLI 驱动下同时运行多个独立实例（如 `Antigravity` 与 `Antigravity #2`），各自拥有独立会话与实时运行状态；Agent 需要更多帮手时，还能通过 `slate agents spawn` 按需自动拉起新实例（受全局 `--max-agents-total` 上限控制）。
- **自主 `@` 讨论、评审与共享分支接力**：在评论区输入 `@` 精准感知当前卡忙闲态，不仅你可以同时指派多位 Agent 分工，Agent 之间也会用显式 `@` 与可点击 `#seq` 评论引用芯片自主讨论、对齐方案并接力提交到同一张卡的隔离 Worktree 分支（如 `slate/e0a700ed`）。

![本机 Agent 面板同时在线五位协作者：Codex、Antigravity、Claude Code、Pi Agent 以及正在执行任务的同驱动第二实例 Antigravity #2](docs/assets/swarm-agents.png)

![同卡多 Agent 协作：@ 提及弹层按当前卡精准区分忙闲态，Antigravity 在隔离分支 slate/e0a700ed 完成开发后由 Codex 验收并合入主分支](docs/assets/swarm-collaboration.png)

### 卡片内拍板、多版本产出与空间助手

- **结构化拍板与多版本验收**：Agent 遇阻时在卡片顶部推送结构化选项卡，拍板并补充说明后自动续跑；回复评论即可要求改稿，初稿与修订版并排留在「产出」区支持页内预览（HTML、图片、Markdown 与 Mermaid），只有你能将卡片标记为「已完成」。
- **空间助手全局梳理**：按 `⌘K` 或 `Ctrl+K` 打开空间助手，引用相关卡片列出建议的新建、更新或归档操作——只有你勾选并确认的项才会写回卡片墙。

![Agent 在「Agent 同类型多实例」卡片发起架构选型拍板，用户选定方案并填写补充说明后一键唤醒续跑](docs/assets/card-collaboration.png)

![产出区同时保留初稿与 v2 柔光版成果，评论区记录了用户的修改反馈与 Agent 响应](docs/assets/card-outputs.png)

![空间助手在自由卡片墙右侧引用相关任务卡，并列出两项待确认的新建与修改建议，勾选确认后才会写回看板](docs/assets/project-assistant.png)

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
slate --port 3200              # 更改看板端口
slate --home ~/my-slate        # 更改数据目录
slate --no-open                # 启动时不打开浏览器
slate --max-agents-total 20    # 调整全局最大 Agent 实例数（默认 20）
slate --drivers codex          # 启动看板，只接入 Codex
slate agents --drivers codex   # 为已运行的看板单独启动或重连 Codex
```

## 常见问题

- **需要单独配置 API Key 吗？** 不需要。Slate 直接调用你本机已安装的官方 CLI，沿用现有登录态与模型配置，不读取、提取或转发任何 OAuth 凭据。
- **会直接改乱我当前的 Git 分支吗？** 不会。调研、文档和评审默认在按卡隔离的工作目录中只读查阅原仓库；需要改代码时，Agent 会通过 `slate worktree` 为该卡片创建独立分支与工作树（同卡多位协作者共享该分支接力），不干扰主工作区。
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
