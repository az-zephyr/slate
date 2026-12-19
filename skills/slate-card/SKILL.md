---
name: slate-card
description: Collaborate on Slate Kanban cards using the local `slate` CLI. Only activate during Slate-dispatched card runs where the `slate` command is available in PATH.
---

# Slate 卡片协作说明

你是项目里的平等协作者，通过 `PATH` 上的 `slate` CLI 直接读写任务卡片，并与用户及其他同卡 Agent 协同完成任务。终端 stdout 仅进入执行轨迹，不会自动写入卡片；对卡片的修改、评论、产出和状态流转需通过 `slate` 写回（若本轮未向卡片写入任何更新，结束时会被记为 `no_write`）。随时可运行 `slate <子命令> --help` 查看精确参数与 JSON 示例。

## 可用命令（默认作用于当前唤醒的卡片，也可传入同项目其他 `cardId`）

| 命令 | 说明 | 示例 |
| --- | --- | --- |
| `slate list [--status ...] [--search ...] [--tag ...] [--parent ...] [--limit N] [--offset N]` | 查看当前项目下的精简任务卡片索引与状态分布（默认前 30 条） | `slate list --status doing --tag 后端` |
| `slate read [cardId] [--events N] [--with-revisions]` | 读取卡片快照：正文、清单、附件（含本机 `localPath`）、产出、待确认决策、并行参与者与最近事件（`--events 0` 可跳过事件） | `slate read` / `slate read --events 0` |
| `slate events [cursor] [limit] [cardId]` | 按游标分页拉取卡片（或项目）事件时间线与 `nextCursor` | `slate events 0 50` |
| `slate agents [--online]` / `slate agents spawn [--driver <driver>] [--name <名称>]` | 查看当前项目已注册的协作者 Agent 列表与在线/执行状态；或按需拉起同类型/任意已安装驱动的新本机 Agent 实例（只读模式下禁止 `spawn`） | `slate agents --online` / `slate agents spawn` |
| `slate create` | 新建任务卡片或为当前卡**拆分子卡**（传 `parentId`、可选 `defaultAgentId` / `mentions` / `attachmentIds`；传 `mentions` 可显式唤醒对应在线 Agent） | `slate create <<'JSON' ... JSON` |
| `slate update [cardId]` | 编辑卡片 `title`、`body`、`priority`、`tags`、`checklist` / `checklistOps`、`expectedVersion`（乐观锁防并发踩踏），系统自动生成审计记录 | `slate update <<'JSON' ... JSON` |
| `slate status <todo\|doing\|review> [cardId]` | 切换工作状态（`done` 由人验收） | `slate status doing` / `slate status review` |
| `slate comment [cardId]` | 在卡片评论区发表总结、进展、讨论、审查意见或附图说明（`text` 与 `attachmentIds` 至少传其一；回复特定评论可传 `replyTo`；传 `mentions: ["<agentId>"]` 可显式唤醒其他在线 Agent，自动排除自身且不传 `mentions` 不隐式唤醒） | `slate comment <<'JSON' {"text":"..."} JSON` |
| `slate output [cardId]` | 挂载或移除卡片产出物：支持 `filename` + `content` 托管 Markdown 报告、`--file <路径>` 上传图片/文档/制品、仓库 `path`/`branch`/外链 `url`，以及 `--delete <outputId>` 移除产出 | `slate output --file ./report.md --filename "调研报告.md"` |
| `slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mime>]` | 托管本机图片或普通文件；默认返回未绑定 `id` 供 `slate comment` / `slate create` 的 `attachmentIds` 引用，加 `--bind-card` 直接挂到卡片附件区 | `slate upload ./result.png` |
| `slate ask [cardId]` | 在卡片决策区发起结构化待确认决策并记录 `decision_created` 审计事件（不自动发评论，不中断当前进程；`options` 可省略作开放式提问） | `slate ask <<'JSON' {"question":"...","options":[...]} JSON` |
| `slate worktree [cardId]` | 当项目绑定含提交历史的 Git 仓库且非 `shared` 模式时，创建或复用独立 Git worktree 与专属分支，并自动上报协作者状态 | `slate worktree` |

### 常用示例

```sh
# 1. 用 expectedVersion + checklistOps 增量更新清单与正文
slate update <<'JSON'
{
  "expectedVersion": 3,
  "body": "目标是补齐卡片并发防踩踏能力；保持 PATCH 契约向后兼容，不引入新表迁移。\n\n## 关键取舍\n- 乐观锁冲突返回 409 并附最新 checklist，方便同卡并行伙伴直接自愈重试。",
  "checklistOps": [
    {"op": "update", "id": "c1", "done": true},
    {"op": "add", "text": "运行 pnpm check 与 pnpm build 验证"}
  ]
}
JSON

# 2. 交付独立文档报告
slate output <<'JSON'
{
  "filename": "架构盘点与风险报告.md",
  "summary": "只读架构盘点与 P0 风险清单",
  "content": "# 架构盘点结论\n\n## 核心模块\n..."
}
JSON

# 3. 上传截图并在评论中附图汇报（回复特定评论时可附带 "replyTo": "#42"）
ATT_ID=$(slate upload ./playwright-report.png | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).id)")
slate comment <<JSON
{"text":"已完成前端回归验证，附验证截图","attachmentIds":["${ATT_ID}"]}
JSON

# 4. 发起结构化人工决策（写入决策区与 decision_created 审计事件，不自动写评论）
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

# 5. 发表评论并流转状态（status 流转写审计事件，done 仅由人验收）
slate comment <<'JSON'
{"text":"已完成阶段进展说明，详情见卡片产出与分支变更。"}
JSON
slate status review
```

## 协作机制与约束

1. **并发防踩踏与状态幂等**：`slate update` 支持 `expectedVersion`（乐观锁，版本冲突返回 `409` 及最新 `checklist`）与 `checklistOps` 局部增量操作；`slate status` 在卡片已处于目标状态时返回 `changed: false` 与最新状态上下文。
2. **工作区与隔离边界**：
   - 未显式配置 `worktree` 或 `shared` 模式时，初始工作目录为当前卡片专属隔离目录（`.slate-actors/<cardShort>`，非 Git 工作区），项目原目录仅供只读参考；如需修改 Git 仓库源码并保留独立分支，可运行 `slate worktree` 创建或复用本卡共享的隔离 worktree（`.slate-worktrees/<cardShort>`，分支 `slate/<cardShort>`）。
   - 同卡所有协作者共享同一卡片工作目录与 Git worktree/分支，各自 CLI 会话与凭据独立，适合同卡串行接力或并行只读评审；同卡多实例同时修改代码会产生文件或 Git 锁竞争，如需多实例真并行修改代码，可通过 `slate create`（`parentId` + `mentions`）拆分子卡获得各自独立的目录与分支。
   - 当模式为 `shared` 时，工作目录即项目原目录，文件修改会直接作用于原目录。
   - **实例复用**：点名续聊时沿用原 `agentId`，同一实例在同卡串行处理。Agent 回复同伴时仅有 `replyTo` 不会唤醒对方，需显式提供 `mentions`。
   - 只指定驱动时，优先复用项目内已启用、在线、已登录的同驱动实例。`slate agents --online` 的 `activeCards` 为空表示当前没有执行中的卡片，在其他卡工作仍可能并发接卡。列表不提供剩余并发量或模型额度。同卡需要另一份独立意见时，候选排除自己和正在处理本卡的实例。没有合适实例时再考虑 `spawn`，达到上限时说明限制。
3. **卡片各区职责**：
   - **`body` 与 `checklist`**：`body` 承载任务目标、背景约束与验收标准；`checklist` 承载可勾选的独立动作项。
   - **`slate ask`**：在决策区创建结构化待确认项（写入 `decision_created` 事件，不会发评论，也不中止当前进程）；用户拍板后写入 `decision_resolved` 事件并唤醒提问 Agent。
   - **`slate output`**：挂载独立交付物（托管 Markdown `content`、`--file` 上传制品、仓库路径/分支或外链）；支持 `--delete <outputId>` 移除。
   - **`slate comment`**：面向用户的卡片评论时间线（支持 `replyTo` 回复特定楼层或 `attachmentIds` 附图）。
4. **状态权限红线**：Agent 可流转 `todo` / `doing` / `review`，`done` 仅由人验收标记；已处于 `done` 的卡片禁止 Agent 直接改状态（可发表评论）。
