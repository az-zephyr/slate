# Slate · 用任务卡片和 Agent 协作

中文 · [English](README.en.md) · [快速开始](#快速开始) · [本地开发](#本地开发) · [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

把目标写在卡上，Agent 边做边更新进度。**哪些任务在推进，哪些在等你拍板，哪些可以验收**，扫一眼看板就知道，不用翻聊天记录。

Slate 在本机运行，把你已登录的 **Codex、Claude Code、Antigravity** 接到同一块看板上。

[![观看 Slate 演示，看看 Codex 如何在「写一段发布摘要」卡片上更新进度](docs/assets/promo/slate-zh-cover.jpg)](docs/assets/promo/slate-zh-720p.mp4?raw=true)

**[▶ 观看 44 秒演示](docs/assets/promo/slate-zh-720p.mp4?raw=true)**（720p，9.0 MB） · [高清版（1080p，26.8 MB）](docs/assets/promo/slate-zh-1080p.mp4?raw=true) · [查看本次运行记录](docs/assets/promo/run.md)

短片用一次本机运行的截图剪辑而成。先看 Codex 如何把「写一段发布摘要」从待办推进到待验收，再看另外两张卡上的任务交接、方案选择和成果修改。

## 快速开始

Slate 需要 **Node.js 22.x（至少 22.18.0）**。要让 Agent 执行任务，请先在本机安装并登录上述任意一个 CLI。下面用 pnpm 安装并启动 Slate。

```sh
pnpm add -g @az-zephyr/slate
slate
```

浏览器会自动打开 [本地看板](http://127.0.0.1:3100)。只想先看看界面，可以用 `slate --no-agents` 启动。

### 第一张任务卡

新建一张「写一段发布摘要」卡片，附上更新记录。把下面这段话填入任务描述，创建卡片后点击「执行」。

> 从更新记录里挑出对新用户最有用的三项变化，写成中英文发布摘要。把两个版本放在同一份 Markdown 文件里。

## 在卡片上协作

### 看一眼就知道任务做到哪了

| 看板状态 | 卡片上有什么 | 你可以做什么 |
| --- | --- | --- |
| 待办 | 目标、参考文件和清单 | 点击「执行」或拖到「进行中」，让默认 Agent 接手 |
| 进行中 | 当前执行者、清单进度和待确认的问题 | 直接答复、补充要求，或移回「待办」停止执行 |
| 待验收 | Agent 交付的文档、图片、文件或代码分支 | 在「产出」里预览，在评论里要求修改。只有你能标记「已完成」 |
| 已完成 | 交付物、讨论和变更记录 | 回看当时的决定和结果 |

![看板上的六张任务卡。Antigravity 正在执行，Codex 在等用户确认，另有一张卡待验收](docs/assets/board-overview.png)

Agent 可以更新 Markdown 文档和 Mermaid 图表、勾选清单、拆分子卡。执行步骤默认折叠，需要细节时可以展开查看，也可以翻阅卡片的只读修订历史。

### 在原卡上做决定、交接和验收

Agent 需要你选方案时，问题会出现在卡片顶部，看板底部也会显示待确认数量。选好方向、补充要求并确认后，提问的 Agent 会带着你的答复继续执行。

![Codex 给出两种展示方案。用户选中「测试分布」，并补充了条形图的要求](docs/assets/card-collaboration.png)

你可以为项目或单张卡指定默认 Agent。需要**交接任务**时，在评论里输入 `@` 或点击「指派 Agent」，选一位接手，也可以选多位分工。此前的决定和产出都留在原卡上。

需要**修改成果**时，直接回复对应评论，还可以附上截图或文件。演示里，Codex 根据反馈上传了第二版图表，初稿也留在「产出」里，方便对照验收。

### 让空间助手帮你整理看板

按 `⌘K` 或 `Ctrl+K` 打开空间助手，问一句「哪些任务在等我？下一步先做什么？」它会引用相关卡片，把建议的新建、更新和归档操作列出来。只有你勾选并确认的操作才会写回看板。

![空间助手引用两张卡给出后续建议，用户勾选了其中一项](docs/assets/project-assistant.png)

手头只有几条想法、文档或截图时，可以用「AI 建卡」整理成可编辑的草稿，确认后再创建任务。

## 本机运行与常用选项

Slate 默认只监听 `127.0.0.1`，数据保存在 `~/.slate`。各 Agent 使用自己的官方 CLI 和登录方式，Slate 不读取或转发登录凭据。任务内容由所选 CLI 按其配置处理。

Slate 为每张卡的每位 Agent 分配独立工作目录。调研和写作无需创建分支。需要修改 Git 仓库时，Agent 可以用 `slate worktree` 创建独立的工作树和分支。

```sh
slate --port 3200            # 更改看板端口
slate --home ~/my-slate      # 更改数据目录
slate --no-open              # 启动时不打开浏览器
slate --drivers codex        # 启动看板，只接入 Codex
slate agents --drivers codex # 为已运行的看板单独启动或重连 Codex
```

## 本地开发

在仓库根目录使用 Node.js `>=22.18 <23` 和 pnpm 9.x。

```sh
pnpm install --frozen-lockfile
pnpm start:local  # 启动本地服务并接入已安装的 CLI
pnpm check        # 检查代码规范、类型并运行测试
pnpm build        # 构建全部工作区包
```

[架构与协作规则](docs/architecture.md) · [Agent 卡片操作与 CLI 命令](skills/slate-card/SKILL.md) · [仓库开发规范](AGENTS.md)

## License

[MIT](LICENSE)

## 致谢

感谢 **Antigravity**、**Codex** 和 **GrokBots** 对本项目的助力——尤其是 **Antigravity**，在它加入之后，Slate 才得以快速推进并落地成形。
