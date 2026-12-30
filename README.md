<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**把任务贴上自由卡片墙，让多个 Codex、Claude Code、Antigravity 与 Pi Agent 组队并行协作**

**Swarm it!** 把任务像便签一样贴在墙上，同一个 CLI 工具可以同时开多个实例并行干活。Agent 之间能在卡片评论区互相 `@` 讨论、做评审，共用同一条隔离分支接力写代码，拿不准时弹出选项请你拍板——哪些在跑、哪些等你定，扫一眼墙面就一目了然。

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

中文 · [English](README.en.md) · [快速开始](#快速开始) · [核心场景](#核心场景) · [本地开发](#本地开发)

<br />

![Slate 自由便签卡片墙：从右下角便签叠拖出新卡、点击顶条换色并拽胶带自由摆放，直接在墙面一键启动多个本地 CLI Agent 并行执行，顶栏随时查看运行态并开启手机扫码远程访问](docs/assets/board-overview.gif)

</div>

<details>
<summary><strong>观看 44 秒完整协作演示</strong></summary>

https://github.com/user-attachments/assets/bfacd55b-33e5-47c3-a038-21dd0cdc8c4c

</details>

## 为什么用 Slate

- **Swarm 多开协作**：同一 CLI 可多开实例并行，Agent 间互相 `@` 评审交接，需要时还能自动拉起新实例。
- **自由便签墙**：只留「未完成 / 已完成」，卡片随手贴、随手摆，任务状态和 Agent 运行互不绑架。
- **直连已登录 CLI**：复用本机 Codex、Claude Code、Antigravity、Pi Agent，免配 API Key，不碰凭据。
- **多卡可控，卡住再拍板**：一眼筛出运行中与待拍板；Agent 拿不准会弹选项等你定夺，选完自动续跑。
- **按卡隔离分支**：调研不碰原仓库，改代码自动开独立 Worktree，同卡多 Agent 共用分支接力合入。
- **零配置 + 手机远程**：内置 SQLite 开箱即用；外出时一键开临时隧道，手机扫码即可看进度、批拍板。

## 快速开始

需要 **Node.js 24.4+**（推荐 **Node.js 26 LTS**）。要让 Agent 执行任务，请先在本机安装并登录至少一个支持的 CLI。

```sh
npm i -g @az-zephyr/slate
slate
```

启动后会自动打开本地看板 `http://127.0.0.1:3100`。只想先逛逛界面，可运行 `slate --no-agents`。

## 核心场景

### 自由卡片墙，随手贴卡与整理

- **任务状态和 Agent 运行分开管**：看板只留「未完成」和「已完成」两页，卡片状态完全由你掌控；想让 Agent 干活时，点一下卡片上的「执行」或在评论区 `@` 它就行。顶部还有「运行中 / 待拍板 / 未读」筛选按钮，一眼筛出当下需要你留意的卡片。
- **随手撕一张便签就能建卡**：点一下或拖出右下角那叠彩色便签，墙面上就会多出一张可以直接填写和拖动的草稿卡。点卡片顶部的彩色横条可以随时换色（共 8 种颜色），拽着顶部的胶带就能把卡片摆到喜欢的位置，不同视图下的摆放位置都会各自记住。

![从右下角便签叠拖出一张可移动的新草稿卡，点击卡片顶部彩色横条切换 8 种颜色并直接创建](docs/assets/card-wall-draft.gif)

### Swarm it! 同一工具多开，Agent 之间自行协作

- **一个工具同时开多个实例**：同一个本地 CLI 可以同时跑好几个实例（比如 `Antigravity` 和 `Antigravity #2`），彼此会话独立、互不干扰；任务拆得开时，Agent 还能自己调用 `slate agents spawn` 再拉起新实例一起干（总数量受 `--max-agents-total` 限制）。
- **在评论区 `@` 讨论，共用分支接力**：评论区输入 `@` 就能看到每个 Agent 在当前卡片是空闲还是在忙。你可以同时指派几位 Agent 分工，它们之间也会互相 `@`、引用 `#编号` 评论来讨论方案和做评审，再沿着同一条隔离分支（如 `slate/e0a700ed`）把代码一路写完、验收并合入。

![本机 Agent 面板同时在线五位协作者：Codex、Antigravity、Claude Code、Pi Agent，以及正在干活的第二个 Antigravity 实例](docs/assets/swarm-agents.gif)

![同一张卡上的多 Agent 协作：@ 列表会标出谁在当前卡片忙碌，Antigravity 在独立分支 slate/e0a700ed 写完代码后，由 Codex 验收并合入主分支](docs/assets/swarm-collaboration.gif)

### 卡片内拍板、多版本产出与空间助手

- **遇事请你拍板，产出按版本留档**：Agent 拿不准方案时，会在卡片顶部弹出选项卡片，你选好并补一句说明，它就会自动接着干。想改稿直接回复评论就行，初稿和修订版都会并排留在「产出」区，支持直接在页内预览 HTML、图片、Markdown 和 Mermaid。最后也只有你能把卡片标成「已完成」。
- **用空间助手盘点整个看板**：按 `⌘K` 或 `Ctrl+K` 打开空间助手，它会结合现有卡片给出新建、修改或归档建议——但不会擅自动你的看板，只有你勾选确认的改动才会真正生效。

![Agent 在「Agent 同类型多实例」卡片发起方案选型，用户选定方案并写上补充说明后，点一下确认就能唤醒 Agent 继续执行](docs/assets/card-collaboration.gif)

![产出区同时保留了初稿和 v2 柔光版成果，支持页内直接预览，下方评论区记录着修改意见与 Agent 的回复](docs/assets/card-outputs.gif)

![空间助手在卡片墙右侧引用相关任务卡，列出两项待确认的新建与修改建议，勾选确认后才会写回看板](docs/assets/project-assistant.gif)

## 支持的 Agent 与本机选项

| Agent | 本地 CLI | 登录方式 | 仅接入该驱动 |
| --- | --- | --- | --- |
| **Codex** | `codex` | `codex login` 或在看板 Agent 面板设备登录 | `slate --drivers codex` |
| **Claude Code** | `claude` | `claude auth login`（或在 `claude` 内执行 `/login`） | `slate --drivers claude-code` |
| **Antigravity** | `agy` | 复用本机已登录的 Antigravity CLI 会话 | `slate --drivers antigravity` |
| **Pi Agent** | `pi`（`@earendil-works/pi-coding-agent`） | 在 `pi` 内执行 `/login` 或配置对应厂商 API Key | `slate --drivers pi-agent` |

> **欢迎接入更多本地 CLI Agent！**
> 你常用的工具（如 Gemini CLI、OpenCode、Cursor CLI、Amp 等）还不在列表里？Slate 的驱动层结构很清晰，各驱动彼此独立，**不用改数据库**，通常动 4–5 个文件就能接进来，并发调度、独立 Worktree 分支和执行过程回放都会自动生效。欢迎参考 **[Agent 驱动接入规范](docs/agent-driver-guide.md)** 提 PR，也可以先开 Issue 聊聊！

```sh
slate --port 3200              # 更改看板端口
slate --home ~/my-slate        # 更改数据目录
slate --no-open                # 启动时不打开浏览器
slate --max-agents-total 20    # 调整全局最大 Agent 实例数（默认 20）
slate --drivers codex          # 启动看板，只接入 Codex
slate agents --drivers codex   # 为已运行的看板单独启动或重连 Codex
```

### 远程访问（一键临时隧道）

Slate 默认始终仅监听 `127.0.0.1`，内置 `cloudflared` 支持零配置一键开启临时公网 HTTPS 隧道（无需买域名或注册账号）：

- **网页看板**：直接点击顶栏「远程」按钮 →「开启远程访问」，自动生成临时公网 HTTPS 地址、随机访问口令与**扫码一键直达二维码**（手机相机扫码即可自动解锁进入看板）。
- **命令行**：运行 `slate --remote`，启动后自动开启临时隧道并在终端输出公网地址、口令与一键直达链接；关闭隧道或退出 Slate 时地址与口令自动失效。
- 远程访问时，面向宿主机的操作（「选择本机目录」「在文件夹中显示」「开关隧道」）会自动拦截，避免在宿主机弹窗或被远程反控。

## 常见问题

- **需要单独配置 API Key 吗？** 不需要。Slate 直接调用你本机装好的官方 CLI，沿用你原本的登录态和模型配置，不会读取、提取或转发任何凭据。
- **会改乱我当前的 Git 分支吗？** 不会。调研、写文档和做评审默认只在卡片自己的隔离目录里运行，对原仓库只读；需要改代码时，Agent 会通过 `slate worktree` 给这张卡单独拉一个独立分支和 Worktree（同卡的多个 Agent 共用这条分支接力），不会干扰你的主工作区。
- **数据会上传到第三方服务器吗？** Slate 本身只在你本机运行，默认仅监听 `127.0.0.1`，卡片数据和附件都存在 `~/.slate`。任务内容只会被你选用的官方 CLI 按它自己的配置处理。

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
