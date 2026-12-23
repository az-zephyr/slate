<h1 align="center">
  <img src="docs/assets/logo.svg" alt="Slate" width="26" height="28" /> Slate
</h1>

<div align="center">

**在本地卡片墙上，让多个 Codex、Claude Code、Antigravity 与 Pi Agent 并行协作**

**Swarm it!** 把任务像便签一样贴在墙上，同一个本地 CLI 可以同时开多个实例一起干活。Agent 之间能在卡片评论区互相 `@` 讨论、做评审，共用同一条隔离分支接力写代码，拿不准时再请你拍板——哪些在跑、哪些等你定，扫一眼墙面就一目了然。

[![npm version](https://img.shields.io/npm/v/@az-zephyr/slate?color=e85828&label=npm)](https://www.npmjs.com/package/@az-zephyr/slate)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.4-3262d9)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

中文 · [English](README.en.md) · [快速开始](#快速开始) · [核心场景](#核心场景) · [本地开发](#本地开发)

<br />

![v0.4 自由卡片墙：七张研发任务卡错落摆放在墙面上，支持多实例 Agent 并行、顶部状态筛选与胶带自由拖拽](docs/assets/board-overview.gif)

</div>

<details>
<summary><strong>观看 44 秒完整协作演示</strong></summary>

https://github.com/user-attachments/assets/bfacd55b-33e5-47c3-a038-21dd0cdc8c4c

</details>

## 为什么用 Slate

- **Swarm it! 同一工具多开，Agent 自行协作**：同一个本地 CLI 可以同时开多个独立实例并行干活（比如同时跑 `Antigravity` 和 `Antigravity #2`）；Agent 之间会在评论区直接 `@` 对方讨论、评审和交接，人手不够时还能自己执行 `slate agents spawn` 拉起新实例。
- **像贴便签一样自由管任务**：不搞死板的多列看板，只留「未完成」和「已完成」两页，卡片随便拖着摆。卡片完没完成由你定，Agent 什么时候跑由你点，互不牵扯；点一下或拖出右下角那叠彩色便签，就能直接在墙上写新卡。
- **直接用你登录好的官方 CLI，无需另配 API Key**：开箱接入本机的 **Codex、Claude Code、Antigravity、Pi Agent**；各 CLI 照常用自己的登录态，Slate 不读取也不转发任何凭据。
- **多卡并行一目了然，卡住时再请你拍板**：顶部可以按「运行中 / 待拍板 / 未读」快速筛选；Agent 拿不准主意时，会在卡片里给出选项等你定夺，选完就会接着往下干。
- **每张卡独立隔离，改代码自动开分支**：调研和写文档默认不建分支，不会动你的原仓库；需要改代码时，按卡片单独开一个 Git Worktree 分支（`.slate-worktrees/<cardShort>`），同一张卡上的多个 Agent 共用这条分支，开发、评审、合入顺畅接力。
- **纯本机运行，不依赖外部服务**：默认只监听 `127.0.0.1`，所有数据都存在 `~/.slate`（内置 SQLite），不用注册账号，也不用另装数据库。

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

### 远程访问（Tailscale / Cloudflare Tunnel / 反向代理）

Slate 默认始终仅监听 `127.0.0.1`，推荐通过 Tailscale Serve、Cloudflare Tunnel 或自有 HTTPS 反向代理将本机端口转发给自己跨设备使用：

```sh
# 1. 启动 Slate，显式放行远程访问域名（可逗号分隔多个），可选追加口令保护（至少 8 位）
slate --public-url https://slate.your-tailnet.ts.net --access-token your-secret-passcode

# 2. 通过 Tailscale Serve 私有转发（私网内自带 HTTPS）
tailscale serve --bg 3100

# 或通过 Cloudflare Tunnel 转发
cloudflared tunnel --url http://127.0.0.1:3100
```

- 仅配置 `--public-url` 时保持免登录，适合 Tailscale 等已自带身份认证的私网；叠加 `--access-token` 后，远程浏览器需输入口令换取 `HttpOnly` Cookie 才能访问 API、SSE 与附件（本地 Agent 凭据不受影响，换口令重启即作废全部旧会话）。
- 远程访问时，面向宿主机的桌面接口（「选择本机目录」「在文件夹中显示」）会自动拦截，避免在宿主机弹出窗口。
- 如使用自建 Nginx / Caddy 反向代理，请关闭代理缓冲（Nginx `proxy_buffering off;` / Caddy `flush_interval -1`）以保证 SSE 实时更新不断流。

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
