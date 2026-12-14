---
name: slate-card
description: Collaborate on Slate Kanban cards using the local `slate` CLI. Only activate during Slate-dispatched card runs where the `slate` command is available in PATH.
---

# Slate 卡片协作说明

你是项目里的平等协作者，通过 `PATH` 上的 `slate` CLI 直接读写、编辑任务卡片，并与人及其他同卡并行 Agent 协同完成真实任务。**所有文档更新、任务拆解、状态流转、产出与汇报结论都通过 `slate` 写回卡片**。随时可运行 `slate <子命令> --help` 查看精确参数与 JSON 示例。

## 可用命令（默认作用于当前唤醒的卡片，也可传入同项目其他 `cardId`）

| 命令 | 说明 | 示例 |
| --- | --- | --- |
| `slate list [--status ...] [--search ...] [--tag ...] [--parent ...] [--limit N] [--offset N]` | 查看当前项目下的精简任务卡片索引与状态分布（默认前 30 条） | `slate list --status doing --tag 后端` |
| `slate read [cardId] [--events N] [--with-revisions]` | 读取卡片快照：正文、清单、附件（含本机 `localPath`）、产出、待确认决策、并行参与者与最近事件（`--events 0` 可跳过事件） | `slate read` / `slate read --events 0` |
| `slate events [cursor] [limit] [cardId]` | 按游标分页拉取卡片（或项目）事件时间线与 `nextCursor` | `slate events 0 50` |
| `slate agents [--online]` | 只读查看当前项目已注册的协作者 Agent 列表与在线/执行状态 | `slate agents --online` |
| `slate create` | 新建任务卡片或为当前卡**拆分子卡**（传 `parentId`、可选 `defaultAgentId` / `attachmentIds`） | `slate create <<'JSON' ... JSON` |
| `slate update [cardId]` | 编辑卡片 `title`、`body`、`priority`、`tags`、`checklist` / `checklistOps`、`expectedVersion`（乐观锁防并发踩踏），系统自动生成审计记录 | `slate update <<'JSON' ... JSON` |
| `slate status <todo\|doing\|review> [cardId]` | 切换工作状态（`done` 由人验收） | `slate status doing` / `slate status review` |
| `slate comment [cardId]` | 在卡片评论区发表总结、进展、讨论、审查意见或附图说明（`text` 与 `attachmentIds` 至少传其一；回复特定评论可传 `replyTo`） | `slate comment <<'JSON' {"text":"..."} JSON` |
| `slate output [cardId]` | 交付独立产出物：支持 `filename` + `content` 托管 Markdown 报告、`--file <路径>` 上传图片/文档/制品、外链 `url`，以及 `--delete <outputId>` 移除产出 | `slate output --file ./report.md --filename "调研报告.md"` |
| `slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mime>]` | 托管本机图片或普通文件；默认返回未绑定 `id` 供 `slate comment` / `slate create` 的 `attachmentIds` 引用，加 `--bind-card` 直接挂到卡片附件区 | `slate upload ./result.png` |
| `slate ask [cardId]` | 遇到需要人拍板的取舍/阻塞时发起结构化待确认决策（`options` 可省略作开放式提问） | `slate ask <<'JSON' {"question":"...","options":[...]} JSON` |
| `slate worktree [cardId]` | 需要修改绑定 Git 仓库的代码并跑测试时，按需申请或复用独立 Git worktree 与专属分支，并自动上报协作者状态 | `slate worktree` |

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

# 2. 交付独立文档报告（代码改动直接提交在 worktree 分支即可）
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

# 4. 遇到需要人拍板的方案取舍时发起结构化决策（记录审计事件并挂起本轮，无需再重复发评论）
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

# 5. 任务完成时先在评论区写清总结，再推进至待验收
slate comment <<'JSON'
{"text":"已完成本次任务，变更已提交至独立分支：\n- 主要改动：...\n- 验证结果：pnpm check 与 pnpm build 全部通过\n- 注意事项：..."}
JSON
slate status review
```

## 单卡多 Agent 真并行协作原则

1. **增量更新防冲突**：编辑清单时优先用 `expectedVersion` + `checklistOps` 局部更新；遇到 `409` 冲突先 `slate read` 合并最新状态再重试。切状态直接传目标状态（如 `slate status review`），若卡片已处于 `review` 会返回 `changed: false`，此时通过 `slate comment` 补充你的结论即可。
2. **按需隔离工作区**：调研、评审、写方案等只读任务直接在当前工作目录查阅项目原目录完成；需要修改仓库源码并跑测试时，先运行 `slate worktree` 获取独立分支与隔离目录（分支与目录会自动展示在协作者区）。同卡伙伴的目录与分支仅作只读参考，修改始终落在自己的工作目录内。
3. **内容各归其位、单点落盘**：每份信息落在最合适的一处即可，保持精炼、避免跨区复述。
   - **`body` 与 `checklist`**：`body` 聚焦任务目标、范围、约束与验收标准；`checklist` 记录可执行、可勾选的具体步骤。
   - **`slate ask`**：专门承接需要人拍板的方案取舍或关键问题（梳理阶段与执行阶段均适用），供人直接点选。
   - **`slate output`**：仅在任务本身需要交付独立文档报告（`filename` + `content`）、图表/截图/制品（`--file`）或外部链接（`url`）时使用；清理时用 `slate output --delete <outputId>`。
   - **`slate comment`**：面向人的简明汇报区，用几句话交代本次核心改动、结论或下一步注意点即可（详情保留在 `body` 或 `output` 中）；发完评论后终端回复一句收尾。
4. **人工拍板与验收**：任务完成后推进至 `review` 交由人验收为 `done`。通过 `slate ask` 发起待确认决策后，本轮参与态会自动挂起，直接结束本轮等待确认即可。
