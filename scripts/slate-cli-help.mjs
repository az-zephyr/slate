const COMMAND_HELP = {
  list: [
    '用法：slate list [--status todo|doing|review|done] [--search 关键词] [--tag 标签] [--parent 父卡ID] [--limit <1~200>] [--offset <0+>]',
    '说明：列出当前项目的精简任务卡片索引与状态分布（默认排除已归档卡片，默认返回前 30 条；查看单卡详情请用 slate read <cardId>）。',
    '选项：',
    '  --limit <1~200>  单次最多返回条数（默认 30）',
    '  --offset <0+>    翻页偏移量（默认 0）',
    '示例：slate list --status doing --tag 后端',
    '      slate list --limit 50 --offset 50',
  ].join('\n'),
  read: [
    '用法：slate read [cardId] [--events <0~200>] [--with-revisions]',
    '说明：读取卡片精简快照（正文、清单、附件、产出、待确认决策、参与者与最近 N 条事件，默认 N=30 且不含全量 revisions 快照）。',
    '选项：',
    '  --events <0~200>  返回最近多少条事件（默认 30；传 0 跳过事件查询，更早历史请用 slate events 分页拉取）',
    '  --with-revisions  附带只读审计快照列表 revisions（默认省略以节省上下文）',
    '示例：slate read',
    '      slate read --events 0',
    '      slate read <cardId> --events 50',
  ].join('\n'),
  events: [
    '用法：slate events [cursor] [limit] [cardId]',
    '说明：按单调游标增量拉取事件时间线与 nextCursor（默认当前卡；无 cardId 时按项目拉取）。',
    '参数：cursor 为非负整数（默认 0），limit 为 1~200（默认 100）。',
    '示例：slate events 0 50',
  ].join('\n'),
  agents: [
    '用法：slate agents [--online]',
    '      slate agents spawn [--driver <driver>] [--name <名称>] [--project <projectId>]',
    '说明：查看当前项目可用的协作者 Agent 列表（含 id、driver、在线状态与当前执行中的卡片），或拉起新的本机 Agent 实例（只读模式下禁止 spawn）。',
    '选项：',
    '  --online            仅列出当前在线且已启用的 Agent',
    '  activeCards 为空表示当前没有执行中的卡片。实例可跨卡并发，列表不显示剩余并发量或模型额度。',
    '  点名续聊沿用原 id。只指定驱动时优先复用合适的已有实例，spawn 始终申请新实例。',
    '  spawn --driver      指定驱动（省略时默认与当前 Agent 相同驱动）',
    '  spawn --name        可选显示名称（省略时自动生成如 "<Driver> #2"）',
    '  spawn --project     可选绑定项目 ID（不传为全局实例）',
    '示例：slate agents --online',
    '      slate agents spawn',
    '      slate agents spawn --driver codex --name "Codex #2"',
  ].join('\n'),
  create: [
    "用法：slate create <<'JSON' ... JSON",
    '说明：新建任务卡片或为当前卡拆分子卡（传 parentId）；不允许直接创建为 done 状态。传入 mentions（目标 agentId 数组）可显式唤醒对应在线 Agent。',
    '字段：title(必填), body?, status?(todo|doing|review), priority?(high|medium|low), tags?, checklist?, parentId?, defaultAgentId?, mentions?, attachmentIds?',
    "示例：slate create <<'JSON'",
    '{"title":"补齐接口单测","body":"为卡片更新接口补齐并发冲突单测。","parentId":"<parentCardId>","mentions":["<agentId>"],"tags":["后端"]}',
    'JSON',
  ].join('\n'),
  update: [
    "用法：slate update [cardId] <<'JSON' ... JSON",
    '说明：编辑卡片正文、标题、优先级、标签或清单（系统自动生成审计记录，无需附带说明）。并发场景推荐带 expectedVersion 与 checklistOps。',
    '字段：title?, body?, priority?, tags?, checklist?, checklistOps?, expectedVersion?, parentId?, defaultAgentId?',
    'checklistOps 增量操作（不能与 checklist 同时传入）：',
    '  {"op":"add","text":"新增项","id?":"c3","done?":false}',
    '  {"op":"update","id":"c1","done":true,"text?":"修正文案"}',
    '  {"op":"remove","id":"c2"}',
    "示例：slate update <<'JSON'",
    '{"expectedVersion":3,"checklistOps":[{"op":"update","id":"c1","done":true}]}',
    'JSON',
  ].join('\n'),
  status: [
    '用法：slate status <todo|doing|review> [cardId]',
    '说明：流转卡片状态（done 仅由人验收）；完成汇报或验收说明请通过 slate comment 发表。',
    '示例：slate status doing',
    '      slate status review',
  ].join('\n'),
  comment: [
    "用法：slate comment [cardId] <<'JSON' ... JSON",
    '说明：在卡片评论区发表完成总结、进展汇报、审查意见、附图说明或普通回复（用户主阅读区；text 与 attachmentIds 至少提供其一）。回复特定评论可传 replyTo（支持序号如 "#42" 或完整评论 UUID）；传入 mentions（目标 agentId 数组）可显式唤醒其他在线 Agent（自动排除自身，不传 mentions 不触发同伴）。',
    '字段：text?, attachmentIds?, replyTo?, mentions?, relatesTo?',
    "示例：slate comment <<'JSON'",
    '{"text":"请协助复核本分支改动","mentions":["<agentId>"],"replyTo":"#42"}',
    'JSON',
  ].join('\n'),
  output: [
    "用法：slate output [cardId] <<'JSON' ... JSON",
    '      slate output [cardId] --file <filePath> [--filename <名称>] [--summary <简短说明>] [--mime <mime>] [--branch <branch>] [--url <url>]',
    '      slate output [cardId] --delete <outputId>',
    '说明：挂载或移除卡片产出物（支持托管文档、文件/图片、仓库路径、Git 分支或外部链接）。支持：',
    '  1) 托管文档报告：JSON 传入 filename + content（长篇调研/方案 Markdown，上限 200K 字符，可选 mimeType），文件名直接作为展示名、自动托管落盘不修改原目录；',
    '  2) 托管文件/图片：直接传 --file <本地文件>（上限 20MB，可用 --filename 指定可读展示文件名，自动上传并挂载到产出区），或先 slate upload 后传 attachmentId；',
    '  3) 外部链接或显式文件引用：JSON 传入 url / path / branch（可选 label/summary）；',
    '  4) 移除产出：传 --delete <outputId>（自动留痕审计记录，outputId 可通过 slate read 获取）。',
    '字段：filename?, content?, mimeType?, attachmentId?, path?, branch?, url?, label?(仅纯外链/分支时按需提供), summary?',
    "示例：slate output <<'JSON'",
    '{"filename":"项目全景架构盘点.md","summary":"只读架构盘点与风险清单","content":"# 项目全景架构\\n..."}',
    'JSON',
    '      slate output --file ./architecture.png --filename "系统架构图.png" --summary "模块依赖关系"',
    '      slate output --delete <outputId>',
  ].join('\n'),
  ask: [
    "用法：slate ask [cardId] <<'JSON' ... JSON",
    '说明：在卡片决策区发起结构化待确认决策，并写入 decision_created 审计事件（不会自动发表评论，也不会中断当前进程）；用户拍板后会写入 decision_resolved 事件并唤醒提问 Agent。',
    '字段：question(必填), context?, options?(可省略作开放式提问；提供时须为 2~6 项且 id 唯一，支持对象或字符串简写)',
    "示例：slate ask <<'JSON'",
    '{"question":"是否保留旧接口兼容？","options":[{"id":"keep","label":"保留兼容","recommended":true},{"id":"drop","label":"直接移除"}]}',
    'JSON',
  ].join('\n'),
  upload: [
    '用法：slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mimeType>]',
    '说明：托管本机图片或普通文件（上限 20MB）。默认返回未绑定 id 供 slate comment / slate create 的 attachmentIds 使用，加 --bind-card 直接挂到卡片附件区；交付任务报告或制品请优先使用 slate output --file <路径>。',
    '示例：slate upload ./screenshot.png',
    '      slate upload ./spec.pdf --bind-card',
  ].join('\n'),
  worktree: [
    '用法：slate worktree [cardId]',
    '说明：当项目绑定了含提交历史的 Git 仓库且隔离模式非 shared 时，为当前卡片创建或复用独立 Git worktree 与专属分支（slate/<cardShort>），并自动上报给协作者状态。',
    '示例：slate worktree',
  ].join('\n'),
};

export function resolveHelp(command) {
  if (command === 'show') return COMMAND_HELP.read;
  return COMMAND_HELP[command] ?? null;
}

export function formatUsage(readOnly = false) {
  if (readOnly) {
    return [
      '用法（只读模式）：slate <list|read|events|agents> [args]',
      '  list    筛选当前项目任务卡片',
      '  read    读取单张卡片快照（默认不含全量 revisions，默认最近 30 条事件）',
      '  events  按游标分页拉取事件时间线',
      '  agents  查看当前项目协作者 Agent 列表',
      '运行 slate <子命令> --help 查看详细参数。只读模式禁止写操作。',
    ].join('\n');
  }
  return [
    '用法：slate <list|read|events|agents|create|update|status|comment|output|ask|upload|worktree> [args] < json',
    '  list     筛选当前项目任务卡片',
    '  read     读取卡片当前快照（默认不含 revisions，默认最近 30 条事件）',
    '  events   按游标增量拉取事件时间线',
    '  agents   查看项目协作者 Agent 列表与在线状态',
    '  create   新建任务卡片或拆分子卡',
    '  update   编辑卡片内容或通过 checklistOps 增量更新清单（支持 expectedVersion 乐观锁）',
    '  status   切换状态（todo|doing|review）',
    '  comment  发表完成总结、进展汇报、审查意见或附图说明（用户主阅读区）',
    '  output   挂载或移除卡片产出物（托管报告 content、--file 上传文件、仓库路径/分支或外链）',
    '  ask      在卡片决策区发起结构化人工决策（不自动发评论，不中断当前进程）',
    '  upload   托管本机图片或普通文件（供卡片附件或评论附件引用；任务交付物请用 output）',
    '  worktree 为当前 Agent 创建或复用独立 Git worktree 与隔离分支',
    '运行 slate <子命令> --help 查看具体参数与 JSON 示例。',
  ].join('\n');
}

function redactToken(text, token) {
  if (!token) return text;
  return text.replaceAll(token, '[redacted]');
}

function formatZodIssue(issue) {
  if (!issue || typeof issue !== 'object') return String(issue);
  const pathStr = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : '(root)';
  if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys) && issue.keys.length > 0) {
    return `${pathStr}: 未知字段 ${issue.keys.join(', ')}（请删除未定义字段）`;
  }
  const msg =
    typeof issue.message === 'string' && issue.message.trim() ? issue.message.trim() : (issue.code ?? '参数不合法');
  return `${pathStr}: ${msg}`;
}

export function formatApiError(status, payload, token = '', command = '') {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const headline = `Slate API ${status}: ${String(safePayload.message ?? `HTTP ${status}`)}`;
  const lines = [headline];

  if (Array.isArray(safePayload.issues) && safePayload.issues.length > 0) {
    lines.push('参数校验明细：');
    for (const issue of safePayload.issues.slice(0, 20)) {
      lines.push(`  - ${formatZodIssue(issue)}`);
    }
    if (safePayload.issues.length > 20) {
      lines.push(`  - ... 另有 ${safePayload.issues.length - 20} 项校验错误`);
    }
  }

  if (typeof safePayload.currentVersion === 'number') {
    const expectedPart =
      typeof safePayload.expectedVersion === 'number' ? `（期望 v${safePayload.expectedVersion}）` : '';
    lines.push(`当前版本：v${safePayload.currentVersion}${expectedPart}`);
  }
  if (typeof safePayload.currentStatus === 'string' && !headline.includes(safePayload.currentStatus)) {
    lines.push(`当前状态：${safePayload.currentStatus}`);
  }
  if (Array.isArray(safePayload.existingIds) && safePayload.existingIds.length > 0) {
    lines.push(`已存在 ID：${safePayload.existingIds.join(', ')}`);
  }
  if (Array.isArray(safePayload.availableChecklistIds) && safePayload.availableChecklistIds.length > 0) {
    const formatted = safePayload.availableChecklistIds
      .slice(0, 30)
      .map(item => `${item.id}(${item.done ? '已完成' : '未完成'}: ${item.text})`)
      .join(', ');
    lines.push(`可用清单项：${formatted}`);
  }
  if (typeof safePayload.hint === 'string' && safePayload.hint.trim()) {
    lines.push(`提示：${safePayload.hint.trim()}`);
  }
  if (command && (status === 400 || status === 409) && resolveHelp(command)) {
    const helpCmd = command === 'show' ? 'read' : command;
    lines.push(`查看用法：slate ${helpCmd} --help`);
  }

  return redactToken(lines.join('\n'), token);
}
