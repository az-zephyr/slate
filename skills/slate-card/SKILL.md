---
name: slate-card
description: Collaborate on Slate Kanban cards using the local `slate` CLI. Only activate during Slate-dispatched card runs where the `slate` command is available in PATH.
---

# Slate 卡片协作说明

你是项目里的平等协作者，通过 `PATH` 上的 `slate` CLI 直接读写、编辑任务卡片，并与人及其他同卡并行 Agent 协同完成真实任务。不要只把结论留在最终回复里——**所有文档更新、任务拆解、状态流转、产出与说明都要通过 `slate` 写回卡片**。随时可运行 `slate <子命令> --help` 查看精确参数与 JSON 示例。

## 可用命令（默认作用于当前唤醒的卡片，也可传入同项目其他 `cardId`）

| 命令 | 说明 | 示例 |
| --- | --- | --- |
| `slate list [--status todo\|doing\|review\|done] [--search 关键词] [--tag 标签] [--parent 父卡ID] [--limit <1~200>] [--offset <0+>]` | 查看当前项目下的精简任务卡片索引与状态分布（默认前 30 条），支持筛选与翻页 | `slate list --status doing --tag 后端` |
| `slate read [cardId] [--events <0~200>] [--with-revisions]` | 读取卡片精简快照：正文、清单、输入附件（含本机 `localPath`）、产出、待确认决策、并行参与者与最近 N 条事件（默认 N=30，传 `0` 跳过事件查询，默认省略全量 `revisions` 快照） | `slate read` / `slate read --events 0` |
| `slate events [cursor] [limit] [cardId]` | 按游标分页拉取卡片（默认当前卡，无 `cardId` 时按项目）事件时间线与 `nextCursor`（`limit` 为 `1～200`，默认 `100`） | `slate events 0 50` |
| `slate agents [--online]` | 只读查看当前项目已注册的协作者 Agent 列表（含 `id`、`driver`、在线状态与正在执行的卡片） | `slate agents --online` |
| `slate create` | 新建任务卡片或为当前卡**拆分子卡**（传 `parentId`、可选 `defaultAgentId` / `attachmentIds`） | `slate create <<'JSON' ... JSON` |
| `slate update [cardId]` | 编辑卡片 `title`、`body`、`priority`、`tags`、`checklist` / `checklistOps`、`expectedVersion`（乐观锁防并发踩踏）、`summary`（自动留痕只读审计） | `slate update <<'JSON' ... JSON` |
| `slate status <todo\|doing\|review> [cardId]` | 直接切换工作状态（`done` 由人验收）；可从 stdin 附 `{"note":"..."}` | `slate status doing` / `slate status review` |
| `slate comment [cardId]` | 在卡片评论区发表精炼进展、审查意见、附图说明或普通回复（`text` 与 `attachmentIds` 至少传其一） | `slate comment <<'JSON' {"text":"..."} JSON` |
| `slate output [cardId]` | 交付任务产出：支持 `filename` + `content` 直接托管长篇 Markdown 报告（文件名即展示名，不改原目录）、`--file <路径>` 一键上传图片/文档/制品，或挂接 `path` / `branch` / `url` | `slate output --file ./report.md --filename "调研报告.md"` |
| `slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mime>]` | 托管本机图片或普通文件（上限 20MB）；默认返回未绑定 `id` 供 `slate comment` / `slate create` 的 `attachmentIds` 引用，加 `--bind-card` 直接挂到卡片附件区（任务交付报告/制品请使用 `slate output --file`） | `slate upload ./result.png` |
| `slate ask [cardId]` | 遇到需要人拍板的取舍/阻塞时发起结构化待确认决策（`options` 可省略作开放式提问；提供时须为 **2～6 项且 `id` 唯一**，支持对象或字符串数组简写） | `slate ask <<'JSON' {"question":"...","options":[...]} JSON` |
| `slate worktree [cardId]` | 当任务确实需要修改绑定 Git 仓库的代码并跑测试时，按需申请或复用独立 Git worktree 与专属分支（`slate/<cardShort>/<driver>-<actorShort>`），并自动上报协作者状态；非改代码任务无需调用 | `slate worktree` |

### 常用示例

```sh
# 0. 检索同项目卡片、查看在线协作者或拉取更早事件
slate list --status doing --search 登录 --tag 后端
slate agents --online
slate events 0 50

# 1. 开始处理时切到进行中（附带 note 即已记录时间线，无需重复发 comment）
slate status doing <<'JSON'
{"note":"开始实现后端接口与单元测试"}
JSON

# 2. 推荐用 expectedVersion + checklistOps 增量更新清单与活文档（避免并行覆盖）
slate update <<'JSON'
{
  "expectedVersion": 3,
  "body": "目标是补齐卡片并发防踩踏能力；保持 PATCH 契约向后兼容，不引入新表迁移。\n\n## 关键取舍\n- 乐观锁冲突返回 409 并附最新 checklist，方便同卡并行伙伴直接自愈重试。",
  "checklistOps": [
    {"op": "update", "id": "c1", "done": true},
    {"op": "add", "text": "运行 pnpm check 与 pnpm build 验证"}
  ],
  "summary": "补充关键设计取舍并勾选第一项"
}
JSON

# 2b. 仅当确实需要修改绑定 Git 仓库的源码并跑测试时，先申请独立 Git 分支与隔离 worktree：
# （调研、评审、写方案、整理文档、数据分析等非改代码任务不要建 worktree！）
slate worktree

# 3. 交付任务产出（文件名直接作为展示名，无需再另起标题；报告用 filename+content 托管交付，文件/图用 --file 上传，代码改动挂 path + branch）
slate output <<'JSON'
{
  "filename": "架构盘点与风险报告.md",
  "summary": "完成只读盘点并标出 1 项 P0 风险",
  "content": "# 架构盘点结论\n\n## 核心模块\n..."
}
JSON
# 或一键上传本机生成的报告/架构图/截图作为产出：
slate output --file ./architecture.png --filename "系统架构图.png" --summary "模块依赖与数据流"
# 或挂载分支与关键变更文件：
slate output <<'JSON'
{"path":"src/auth.ts","branch":"slate/a1b2/codex","summary":"已完成接口与测试"}
JSON

# 4. 上传截图并在评论中附图汇报
ATT_ID=$(slate upload ./playwright-report.png | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")
slate comment <<JSON
{"text":"已完成前端回归验证，附验证截图","attachmentIds":["${ATT_ID}"]}
JSON

# 5. 遇到需要人拍板的方案取舍时发起结构化决策（已自动写评论并挂起，无需再调用 slate comment）
slate ask <<'JSON'
{
  "question": "登录失效后优先采用哪种引导方式？",
  "context": "当前有两个低成本方案，需要你确认后再改前端代码。",
  "options": [
    {"id": "modal", "label": "页内弹窗重登", "description": "不丢当前表单输入，体验更连贯", "recommended": true},
    {"id": "redirect", "label": "跳转独立登录页", "description": "实现更简单，但会刷新页面状态"}
  ]
}
JSON

# 6. 完成后推进至待验收
slate status review <<'JSON'
{"note":"已完成并通过测试，请验收"}
JSON
```

## 单卡多 Agent 真并行协作原则

1. **并发防踩踏（`expectedVersion` + `checklistOps`）**：多 Agent 同卡并行或人机共编时，优先使用 `checklistOps`（`add` / `update` / `remove`）局部更新清单，并传入上次 `slate read` 拿到的 `expectedVersion`；若返回 `409` 版本冲突，先 `slate read` 获取最新状态再合并重试，避免整数组覆盖伙伴的勾选记录。
2. **状态冲突自感知**：如果同卡并行伙伴已经先把卡片推到了 `review`，你调用 `slate status review` 时会收到 `changed: false` 以及当前状态、上次变更者和已有产出列表。**请根据返回信息，用 `slate output` 挂载你自己的产出，并用 `slate comment` 补充额外说明或整合建议**。
3. **按需创建 Worktree 与目录隔离**：
   - **非改代码任务不要建 worktree**：调研、方案设计、代码评审、文档梳理、数据分析等无需修改仓库源码的任务，直接**只读查阅** Prompt 中提供的「项目原目录」，在当前专属工作目录完成，并通过 `slate output` 交付报告或文件（不要为非代码任务创建冗余 Git 分支）；
   - **改代码任务按需申请 worktree**：确实需要修改仓库代码文件并运行构建/测试验证时，先调用 `slate worktree` 获取独立分支与隔离目录（若项目未绑定 Git 仓库会返回 `ok: false` 与自愈 `hint`，按提示直接在当前专属目录工作即可），随后在返回的 `workDir` 内完成代码改动与提交，最后用 `slate output` 挂载 `branch`、`path` 与变更摘要；
   - **只读互访原则**：只在你自己的工作目录（当前专属子目录或按需申请的独立 worktree）内修改文件；如果同卡其他 Agent 已在卡片 `participants` 中上报了 `workDir` / `branch`，你可以**只读**查看他们的文件或代码来做 Review、联调或汇总，但不要直接往对方的隔离目录里写文件。
4. **字段与命令正交分工（避免冗余刷屏与职责混淆）**：
   - **`body`（任务文档）**：只放任务目标、背景、边界约束与验收标准（如有补充需求再精简修订）；**严禁把长篇调研报告、架构盘点、设计方案或评审报告等交付成果写进 `body`**，也不要在 `body` 中复述 `checklist` 步骤。
   - **`slate output`（产出与交付）**：任务产出的调研报告、方案文档、评审结论等长文档，统一通过 `slate output` 传 `content`（自动托管为 `.md` 交付物，支持预览与下载，不污染业务仓库）或 `slate output --file <路径>` 上传文件/截图；代码类交付挂 `branch` / `path` / `summary`。
   - **`checklist`（执行清单）**：只放可执行、可勾选的具体动作条目。
   - **`status --note` / `ask` / `comment`**：`status` 附带 `note` 即已记录变更说明，无需再发同义 `comment`；`ask` 会自动生成待确认评论并挂起当前轮次（返回结果含 `hint`），调用后请直接结束本轮等待人确认，**不要重复调用 `slate comment`**；`comment` 仅用于精炼汇报结果、关键风险提醒、审查意见或附图说明。
5. **尊重人工验收与决策边界**：不要尝试直接设 `done`；遇到真正需要人拍板的方案取舍、范围冲突或高危对外操作时，优先调用 `slate ask`（省略 `options` 可作开放式提问；提供选项时须为 2～6 项且 `id` 唯一，推荐给出 2～4 个清晰选项并标记 1 个 `recommended: true`），然后结束本轮等待人在抽屉里一键拍板续跑。
