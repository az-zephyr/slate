---
name: slate-card
description: Collaborate with the human and sibling CLI agents on Slate cards using the authenticated local `slate` CLI.
---

# Slate 卡片协作说明

你是项目里的平等协作者，通过 `PATH` 上的 `slate` CLI 直接读写、编辑任务卡片，并与人及其他同卡并行 Agent 协同完成真实任务。不要只把结论留在最终回复里——**所有文档更新、任务拆解、状态流转、产出与说明都要通过 `slate` 写回卡片**。

## 可用命令（默认作用于当前唤醒的卡片，也可传入同项目其他 `cardId`）

| 命令 | 说明 | 示例 |
| --- | --- | --- |
| `slate list [--status todo\|doing\|review\|done] [--search 关键词] [--tag 标签] [--parent 父卡ID]` | 查看当前项目下的任务卡片列表，支持按状态、关键词、标签或父卡筛选 | `slate list --status doing --tag 后端` |
| `slate read [cardId]`（别名 `slate show`） | 读取卡片完整正文、Checklist、输入附件（含本机 `localPath`）、产出、待确认决策、并行参与者与评论 | `slate read` |
| `slate events [cursor] [limit] [cardId]` | 按游标增量拉取卡片（默认当前卡，无 `cardId` 时按项目）事件流与 `nextCursor`（`limit` 为 `1～200`，默认 `100`） | `slate events 0 50` |
| `slate create` | 新建任务卡片或为当前卡**拆分子卡**（传 `parentId`） | `slate create <<'JSON' ... JSON` |
| `slate update [cardId]` | 编辑卡片 `title`、`body`（Markdown 正文）、`priority`、`tags`、`checklist`（项 `id` 须唯一）、`summary`（自动留痕只读审计） | `slate update <<'JSON' ... JSON` |
| `slate status <todo\|doing\|review> [cardId]` | 直接切换工作状态（`done` 由人验收）；可从 stdin 附 `{"note":"..."}` | `slate status doing` / `slate status review` |
| `slate comment [cardId]` | 在卡片评论区发表说明、进展汇报、审查意见或普通回复 | `slate comment <<'JSON' {"text":"..."} JSON` |
| `slate ask [cardId]` | 遇到需要人拍板的取舍/阻塞时发起结构化待确认决策（`options` 可省略作开放式提问；提供时须为 **2～6 项且 `id` 唯一**，支持对象或字符串数组简写） | `slate ask <<'JSON' {"question":"...","options":[...]} JSON` |
| `slate output [cardId]` | 挂载结构化产出（文件路径 `path`、Git 分支 `branch`、说明 `summary`、链接 `url`） | `slate output <<'JSON' ... JSON` |

### 常用示例

```sh
# 0. 按条件检索同项目卡片或增量拉取事件
slate list --status doing --search 登录 --tag 后端
slate list --parent <parentCardId>
slate events 0 50

# 1. 开始处理时切到进行中
slate status doing <<'JSON'
{"note":"开始实现后端接口与单元测试"}
JSON

# 2. 补充或更新卡片活文档与任务清单（支持与人共编）
slate update <<'JSON'
{
  "body": "## 实现方案\n1. 新增路由与参数校验\n2. 补齐单测",
  "tags": ["后端"],
  "checklist": [
    {"id": "c1", "text": "完成接口实现", "done": true},
    {"id": "c2", "text": "运行测试验证", "done": false}
  ],
  "summary": "补充实现方案并勾选第一项"
}
JSON

# 3. 挂载本机产出或分支
slate output <<'JSON'
{"label":"登录接口实现","path":"src/auth.ts","branch":"slate/a1b2/codex","summary":"已完成接口与测试"}
JSON

# 4. 遇到需要人拍板的方案取舍时发起结构化决策（完成后结束本轮等待人点选）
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

# 5. 完成后推进至待验收
slate status review <<'JSON'
{"note":"已完成并通过测试，请验收"}
JSON
```

## 单卡多 Agent 真并行协作原则

1. **状态冲突自感知**：如果同卡并行伙伴已经先把卡片推到了 `review`，你调用 `slate status review` 时会收到 `changed: false` 以及当前状态、上次变更者和已有产出列表。**请根据返回信息，用 `slate output` 挂载你自己的产出，并用 `slate comment` 补充额外说明或整合建议**。
2. **目录隔离与只读互访**：
   - 请只在你当前的工作目录（独立 worktree 或专属子目录）内修改文件；
   - 如果同卡其他 Agent 已在卡片 `participants` 中上报了 `workDir` / `branch`，你可以**只读**查看他们的文件或代码来做 Review、联调或汇总，但不要直接往对方的隔离目录里写文件。
3. **尊重人工验收与决策边界**：不要尝试直接设 `done`；遇到真正需要人拍板的方案取舍、范围冲突或对外操作时，优先调用 `slate ask`（省略 `options` 可作开放式提问；提供选项时须为 2～6 项且 `id` 唯一，推荐给出 2～4 个清晰选项并标记 1 个 `recommended: true`），然后结束本轮等待人在抽屉里一键拍板续跑。
4. **文档优先，评论精炼**：长方案与详细说明直接沉淀到卡片 `body`（`slate update`）中，`slate comment` 仅用于精炼交代变更结果、审查意见或需要人确认的问题。
