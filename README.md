# Slate · 人机协同看板

中文 | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

专为个人打造的本地人机协同看板——把散落在各个 CLI 对话框里的任务，收拢到人与 Agent 共同维护的卡片上。

![Slate 看板总览](docs/assets/board-overview.png)

## 为什么做 Slate

过去人与 Agent 协作主要靠**对话框**：同时推进几个任务、或混用 Codex / Claude Code / Antigravity 时，目标、进展、追问和产出全部散落在各自的聊天记录里，人很难一眼看清全局、并行调度和沉淀结果。

Slate 把协作中心从「会话」迁回「任务卡片」，围绕三个核心原则设计：

- **以看板直观管理，告别翻聊天记录**：用四列看板掌控全局进度，卡片内采用「活文档 + Issue 式评论区 + 结构化拍板」，而不是再套一层聊天框。
- **Agent 是平等协作者，拥有充足的卡片编辑权**：卡片不是只给人类填的静态表单——Agent 可直接更新任务正文与清单、拆分子卡、挂载产出并流转状态（`待办 → 进行中 → 待验收`），每次变更自动留痕；人聚焦定义目标、关键拍板与最终验收（`已完成`）。
- **本机多 CLI 真并行，通用而不限于代码**：自动接入本机已安装的多种 CLI，单卡支持按分工 `@` 多个 Agent 并行推进；默认轻量独立工作空间，代码任务由 Agent 按需隔离分支，调研、写作、方案评审与研发任务都能用同一套流程闭环。

## 核心体验

- **本地隐私，开箱即用**：完全运行在你的电脑上，数据全部保存在本地；无需注册账号、无需配置云端服务，直接复用本机已登录的官方 CLI，不托管也不转发你的登录凭据。
- **人机共编的活卡片**：每张卡片都集成了 Markdown / Mermaid 正文、任务清单、标签、子任务、参考图与交付产出，搭配纯净的 Issue 式评论区；所有编辑自动保留只读变更记录，随时对照修改前后差异。
- **多 Agent 分工并行，互不干扰**：支持 **Codex / Claude Code / Antigravity** 同时接入。你可以为项目或单张卡片指定默认主力，也能在评论区 `@` 多位 Agent 各自领活并行处理；每项任务自带独立工作空间，执行过程折叠收纳、随时可展开回看。
- **遇阻自动提选项，一键拍板续跑**：当 Agent 遇到方案取舍或阻塞时，不再把问题埋在长消息里，而是在卡片顶部和底部状态栏醒目亮出待确认选项；你点一下决定，它就会自动接着推进。
- **AI 建卡与只读项目助手**：想法还零散时，可让 AI 结合现有看板与工作区整理出可编辑的任务草稿；也能随时打开侧边项目助手做全局复盘、查风险或批量整理卡片。助手全程只读不越权，所有调整都经你确认后才生效。

## 典型协作流

1. **随手建卡**：把一句话想法、截图或需求丢进待办列，手写或让 AI 整理成带正文与清单的任务卡。
2. **一键开工或 `@` 分工**：点击「执行」、拖入「进行中」或在评论区 `@Agent`，本机 CLI 自动在独立空间接手，步骤进展实时可见。
3. **中途拍板与共编**：遇阻时一键点选确认选项让 Agent 继续；你和 Agent 随时共同补充文档、勾选清单或附图讨论。
4. **审阅产出并验收**：Agent 将报告、截图、文件或代码改动挂到卡片产出区并推至「待验收」，你直接在抽屉里预览确认，满意后一键标记完成。

## 界面预览

### 卡片抽屉：结构化拍板、多 Agent 协作与 Mermaid 活文档

![卡片协作抽屉](docs/assets/card-collaboration.png)

### 空间助手：只读盘点与待确认行动清单

![空间助手面板](docs/assets/project-assistant.png)

## 快速开始

开始前，请确认本机已安装 **Node.js 22.18+**，并至少安装且登录了 **Codex / Claude Code / Antigravity** 中的任意一个 CLI（若只想先体验看板界面，也可加 `--no-agents` 启动）。

```sh
npm i -g @az-zephyr/slate
slate
```

运行 `slate` 后会自动打开浏览器进入看板（默认 `http://127.0.0.1:3100`），并自动探测接入本机已安装的 CLI Agent，数据默认保存在 `~/.slate`。

常用启动选项：

```sh
slate --port 3200            # 指定访问端口
slate --home ~/my-slate      # 指定本地数据存放目录
slate --no-agents            # 仅打开看板，不自动接入本机 Agent
slate --no-open              # 启动后不自动打开浏览器
slate agents --drivers codex # 单独管理或重连指定 CLI
```

## 本地开发与架构文档

如果你希望从源码运行、二次开发或了解底层协同协议：

```sh
pnpm install --frozen-lockfile   # 安装依赖（需 pnpm 9.x）
pnpm start:local                 # 启动本地开发服务并自动接入已安装 CLI
pnpm check                       # 代码规范、类型与单元测试校验
pnpm build                       # 全量构建
```

- 架构设计、数据模型与协同规则：[docs/architecture.md](docs/architecture.md)
- Agent 卡片协作与 `slate` 命令说明：[skills/slate-card/SKILL.md](skills/slate-card/SKILL.md)
- 仓库开发规范：[AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)

## 致谢

感谢 **Antigravity**、**Codex** 和 **GrokBots** 对本项目的助力——尤其是 **Antigravity**，在它加入之后，Slate 才得以快速推进并落地成形。
