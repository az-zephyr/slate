import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureWorktree, isGitRepoWithCommit, resolveCardWorktreeTarget, resolveUserPath } from './git-worktree.mjs';

const ALLOWED_STATUSES = new Set(['todo', 'doing', 'review']);
const LIST_STATUSES = new Set(['todo', 'doing', 'review', 'done']);
const READ_ONLY_COMMANDS = new Set(['list', 'read', 'show', 'events', 'agents']);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const DEFAULT_READ_EVENT_LIMIT = 30;
const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 200;
const MAX_READ_CHILDREN = 20;
const STRIPPED_EVENT_DATA_KEYS = new Set(['mentions', 'targetActorIds', 'routingReason']);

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
    '说明：只读查看当前项目可用的协作者 Agent 列表（含 id、driver、在线状态与当前执行中的卡片）。',
    '选项：--online 仅列出当前在线且已启用的 Agent。',
    '示例：slate agents --online',
  ].join('\n'),
  create: [
    "用法：slate create <<'JSON' ... JSON",
    '说明：新建任务卡片或为当前卡拆分子卡（传 parentId）；不允许直接创建为 done 状态。',
    '字段：title(必填), body?, status?(todo|doing|review), priority?(high|medium|low), tags?, checklist?, parentId?, defaultAgentId?, attachmentIds?',
    "示例：slate create <<'JSON'",
    '{"title":"补齐接口单测","body":"为卡片更新接口补齐并发冲突单测。","parentId":"<parentCardId>","tags":["后端"]}',
    'JSON',
  ].join('\n'),
  update: [
    "用法：slate update [cardId] <<'JSON' ... JSON",
    '说明：编辑卡片正文、标题、优先级、标签或清单（自动留痕只读审计）。并发场景推荐带 expectedVersion 与 checklistOps。',
    '字段：title?, body?, priority?, tags?, checklist?, checklistOps?, expectedVersion?, parentId?, defaultAgentId?, summary?',
    'checklistOps 增量操作（不能与 checklist 同时传入）：',
    '  {"op":"add","text":"新增项","id?":"c3","done?":false}',
    '  {"op":"update","id":"c1","done":true,"text?":"修正文案"}',
    '  {"op":"remove","id":"c2"}',
    "示例：slate update <<'JSON'",
    '{"expectedVersion":3,"checklistOps":[{"op":"update","id":"c1","done":true}],"summary":"完成第一项"}',
    'JSON',
  ].join('\n'),
  status: [
    '用法：slate status <todo|doing|review> [cardId] [<<\'JSON\' {"note":"..."} JSON]',
    '说明：流转卡片状态（done 仅由人验收）。附带 note 即已记录时间线说明，无需再发同义 slate comment。',
    "示例：slate status review <<'JSON'",
    '{"note":"已完成实现并通过 pnpm check，请验收"}',
    'JSON',
  ].join('\n'),
  comment: [
    "用法：slate comment [cardId] <<'JSON' ... JSON",
    '说明：在卡片评论区发表精炼进展、审查意见、附图说明或普通回复（text 与 attachmentIds 至少提供其一）。',
    '字段：text?, attachmentIds?, replyTo?, relatesTo?',
    "示例：slate comment <<'JSON'",
    '{"text":"已完成回归验证，附截图如下","attachmentIds":["<attachmentId>"]}',
    'JSON',
  ].join('\n'),
  output: [
    "用法：slate output [cardId] <<'JSON' ... JSON",
    '      slate output [cardId] --file <filePath> [--filename <名称>] [--summary <摘要>] [--mime <mime>] [--branch <branch>] [--url <url>]',
    '说明：挂载交付产出。支持三种方式：',
    '  1) 托管文档报告：JSON 传入 filename + content（长篇调研/方案 Markdown，上限 200K 字符，可选 mimeType），文件名直接作为展示名、自动托管落盘不修改原目录；',
    '  2) 托管文件/图片：直接传 --file <本地文件>（上限 20MB，可用 --filename 指定可读展示文件名，自动上传并挂载到产出区），或先 slate upload 后传 attachmentId；',
    '  3) 目录路径/分支/外链：JSON 传入 path/branch/url（可选 label/summary）。',
    '字段：filename?, content?, mimeType?, attachmentId?, path?, branch?, url?, label?(仅纯外链/分支时按需提供), summary?',
    "示例：slate output <<'JSON'",
    '{"filename":"项目全景架构盘点.md","summary":"完成只读架构盘点并标记 P0 风险","content":"# 项目全景架构\\n..."}',
    'JSON',
    '      slate output --file ./architecture.png --filename "系统架构图.png" --summary "模块依赖关系"',
    "      slate output <<'JSON'",
    '{"path":"apps/api/src/domain/cards.ts","branch":"slate/a1b2/codex","summary":"新增乐观锁与局部清单更新"}',
    'JSON',
  ].join('\n'),
  ask: [
    "用法：slate ask [cardId] <<'JSON' ... JSON",
    '说明：遇到需要人工拍板的取舍/阻塞时发起结构化待确认决策。调用后会自动写入评论并暂停当前轮次，无需再调用 slate comment。',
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
    '说明：在项目绑定含提交历史的 Git 仓库时，按需为当前 Agent 创建或复用独立 Git worktree 与隔离分支（slate/<cardShort>/<driver>-<actorShort>），并自动上报给看板协作者状态；仅需调研/方案/评审/文档时无需调用。',
    '示例：slate worktree',
  ].join('\n'),
};

function resolveHelp(command) {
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
    '  comment  发表评论或附图说明',
    '  output   挂载交付产出（托管 Markdown 报告 content、--file 上传文件/截图、或仓库路径/分支）',
    '  ask      发起结构化人工决策并挂起等待确认',
    '  upload   托管本机图片或普通文件（供卡片附件或评论附件引用；任务交付物请用 output）',
    '  worktree 按需为改代码任务申请或复用独立 Git worktree 与隔离分支',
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

function assertWritable(defaults, command) {
  if (defaults.readOnly && !READ_ONLY_COMMANDS.has(command)) {
    throw new Error(
      `只读模式下禁止执行 \`slate ${command}\`；当前仅允许只读查询命令：list, read, events, agents。如需修改看板，请在最终 \`\`\`slate-json\`\`\` 代码块的 proposals 中提出待确认提案。`,
    );
  }
}

function parseReadArgs(argv, defaultCardId) {
  let cardId;
  let eventLimit = DEFAULT_READ_EVENT_LIMIT;
  let withRevisions = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--with-revisions') {
      withRevisions = true;
    } else if (token === '--events') {
      const raw = argv[i + 1];
      if (!raw) throw new Error('参数 --events 缺少值（需为 0~200 的整数）');
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
        throw new Error('参数 --events 必须是 0~200 之间的整数');
      }
      eventLimit = parsed;
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`不支持的 read 参数：${token}（运行 slate read --help 查看用法）`);
    } else if (!cardId) {
      cardId = token;
    } else {
      throw new Error(`多余的 read 参数：${token}（运行 slate read --help 查看用法）`);
    }
  }

  const targetCardId = cardId ?? defaultCardId;
  if (!targetCardId) throw new Error('请提供 cardId（用法：slate read <cardId>）');
  return { cardId: targetCardId, eventLimit, withRevisions };
}

function parseUploadArgs(argv, defaults) {
  let filePath;
  let bindCard = false;
  let bindCardId;
  let filename;
  let mimeType;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--bind-card' || token === '--card') {
      bindCard = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        bindCardId = next;
        i += 1;
      }
    } else if (token === '--filename') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --filename 缺少值');
      filename = next;
      i += 1;
    } else if (token === '--mime') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --mime 缺少值');
      mimeType = next;
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`不支持的 upload 参数：${token}（运行 slate upload --help 查看用法）`);
    } else if (!filePath) {
      filePath = token;
    } else {
      throw new Error(`多余的 upload 参数：${token}（运行 slate upload --help 查看用法）`);
    }
  }

  if (!filePath) {
    throw new Error(
      'upload 用法：slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mimeType>]',
    );
  }
  const projectId = defaults.projectId;
  if (!projectId) throw new Error('缺少 projectId');

  const targetCardId = bindCard ? (bindCardId ?? defaults.cardId) : undefined;
  if (bindCard && !targetCardId) {
    throw new Error('使用 --bind-card 时需要提供 cardId（或在卡片上下文中调用）');
  }

  return { filePath, projectId, cardId: targetCardId, filename, mimeType };
}

function normalizeAskOptions(rawOptions) {
  if (rawOptions === undefined) return undefined;
  if (!Array.isArray(rawOptions)) {
    throw new Error('ask 的 options 必须是数组（可省略，提供时为 2～6 个选项）');
  }
  if (rawOptions.length === 0) return undefined;
  if (rawOptions.length < 2 || rawOptions.length > 6) {
    throw new Error('ask 的 options 数量必须为 2～6 项（或省略作开放式提问）');
  }

  const normalized = [];
  const seenIds = new Set();
  for (let idx = 0; idx < rawOptions.length; idx += 1) {
    const opt = rawOptions[idx];
    let item;
    if (typeof opt === 'string') {
      const label = opt.trim();
      if (!label) {
        throw new Error(`ask 第 ${idx + 1} 个选项不能为空`);
      }
      item = { id: `opt-${idx + 1}`, label, recommended: idx === 0 };
    } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
      if (typeof opt.label !== 'string' || !opt.label.trim()) {
        throw new Error(`ask 第 ${idx + 1} 个选项缺少非空 label`);
      }
      const id = typeof opt.id === 'string' && opt.id.trim() ? opt.id.trim() : `opt-${idx + 1}`;
      item = {
        id,
        label: opt.label.trim(),
        ...(typeof opt.description === 'string' && opt.description.trim()
          ? { description: opt.description.trim() }
          : {}),
        recommended: Boolean(opt.recommended),
      };
    } else {
      throw new Error(`ask 第 ${idx + 1} 个选项必须是字符串或对象`);
    }

    if (seenIds.has(item.id)) {
      throw new Error(`ask 的选项 id 重复：${item.id}`);
    }
    seenIds.add(item.id);
    normalized.push(item);
  }

  return normalized;
}

function parseOutputArgs(argv, defaults) {
  let cardId = defaults.cardId;
  let cardIdSet = false;
  let filePath;
  let label;
  let summary;
  let filename;
  let mimeType;
  let branch;
  let url;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--file') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --file 缺少文件路径');
      filePath = val;
      i += 1;
    } else if (token === '--label') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --label 缺少名称');
      label = val;
      i += 1;
    } else if (token === '--summary') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --summary 缺少摘要');
      summary = val;
      i += 1;
    } else if (token === '--filename') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --filename 缺少文件名');
      filename = val;
      i += 1;
    } else if (token === '--mime') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --mime 缺少 MIME 类型');
      mimeType = val;
      i += 1;
    } else if (token === '--branch') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --branch 缺少分支名');
      branch = val;
      i += 1;
    } else if (token === '--url') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --url 缺少链接');
      url = val;
      i += 1;
    } else if (token.startsWith('--')) {
      throw new Error(`不支持的 output 参数：${token}（运行 slate output --help 查看用法）`);
    } else if (!cardIdSet) {
      cardId = token;
      cardIdSet = true;
    } else {
      throw new Error(`多余的 output 参数：${token}（运行 slate output --help 查看用法）`);
    }
  }

  return { cardId, filePath, label, summary, filename, mimeType, branch, url };
}

async function uploadLocalFile(request, { filePath, projectId, cardId, filename, mimeType }) {
  const resolvedPath = path.resolve(filePath);
  let info;
  try {
    info = await stat(resolvedPath);
  } catch {
    throw new Error(`找不到要上传的文件：${filePath}`);
  }
  if (!info.isFile()) {
    throw new Error(`上传目标不是普通文件：${filePath}`);
  }
  if (info.size === 0) {
    throw new Error(`附件文件为空，无法上传：${filePath}`);
  }
  if (info.size > MAX_UPLOAD_BYTES) {
    throw new Error(`单个附件不能超过 ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))}MB（当前 ${info.size} bytes）`);
  }

  const content = await readFile(resolvedPath);
  const qs = new URLSearchParams({
    projectId,
    filename: filename ?? path.basename(resolvedPath),
  });
  if (cardId) qs.set('cardId', cardId);
  if (mimeType) qs.set('mimeType', mimeType);

  return request(`/attachments?${qs.toString()}`, {
    method: 'POST',
    rawBody: content,
    contentType: mimeType ?? 'application/octet-stream',
  });
}

function compactListCard(card) {
  if (!card || typeof card !== 'object') return card;
  const out = {
    id: card.id,
    title: card.title,
    status: card.status,
    priority: card.priority,
    tags: Array.isArray(card.tags) ? card.tags : [],
    checklist: `${card.checklistDone ?? 0}/${card.checklistTotal ?? 0}`,
    updatedAt: card.updatedAt,
  };
  if (card.parentId) out.parentId = card.parentId;
  if (typeof card.bodyPreview === 'string' && card.bodyPreview.trim()) {
    out.bodyPreview = card.bodyPreview.slice(0, 100);
  }
  if (card.pendingDecisionCount > 0) out.pendingDecisionCount = card.pendingDecisionCount;
  if (card.outputCount > 0) out.outputCount = card.outputCount;
  if (card.commentCount > 0) out.commentCount = card.commentCount;
  if (card.attachmentCount > 0) out.attachmentCount = card.attachmentCount;
  const runningAgents = Array.isArray(card.participants)
    ? card.participants.filter(p => p?.processing && typeof p.agentName === 'string').map(p => p.agentName)
    : [];
  if (runningAgents.length > 0) out.runningAgents = runningAgents;
  return out;
}

function compactCardListResponse(cards, { limit, offset }) {
  if (!Array.isArray(cards)) return cards;
  const counts = { todo: 0, doing: 0, review: 0, done: 0 };
  for (const card of cards) {
    if (card && typeof card.status === 'string' && card.status in counts) {
      counts[card.status] += 1;
    }
  }
  const total = cards.length;
  const sliced = cards.slice(offset, offset + limit);
  const truncated = offset + sliced.length < total;
  return {
    total,
    offset,
    limit,
    truncated,
    counts,
    cards: sliced.map(compactListCard),
    ...(truncated
      ? {
          hint: `共 ${total} 张匹配卡片，当前展示第 ${offset + 1}~${offset + sliced.length} 张；可用 --status/--search/--tag/--parent 细化筛选，或传 --offset ${offset + sliced.length} --limit ${limit} 翻页，查看单卡详情请用 slate read <cardId>`,
        }
      : {}),
  };
}

function compactAttachment(a) {
  if (!a || typeof a !== 'object') return a;
  return {
    id: a.id,
    filename: a.filename,
    kind: a.kind,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    localPath: a.localPath,
  };
}

function compactEventData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (STRIPPED_EVENT_DATA_KEYS.has(key)) continue;
    if (value === undefined) continue;
    if (key === 'mentionNames' && Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

function compactEventItem(ev, { includeCardId = false } = {}) {
  if (!ev || typeof ev !== 'object') return ev;
  const out = {
    id: ev.id,
    serverSeq: ev.serverSeq,
    ...(includeCardId && ev.cardId ? { cardId: ev.cardId } : {}),
    type: ev.type,
    actorKind: ev.actorKind,
    actorName: ev.actorName,
    data: compactEventData(ev.data),
    createdAt: ev.createdAt,
  };
  if (Array.isArray(ev.attachments) && ev.attachments.length > 0) {
    out.attachments = ev.attachments.map(compactAttachment);
  }
  return out;
}

function compactReadCard(card, { withRevisions = false } = {}) {
  if (!card || typeof card !== 'object' || Array.isArray(card) || typeof card.id !== 'string') return card;
  const out = {
    id: card.id,
    ...(card.parentId ? { parentId: card.parentId } : {}),
    ...(card.defaultAgentId ? { defaultAgentId: card.defaultAgentId } : {}),
    title: card.title,
    status: card.status,
    priority: card.priority,
    tags: Array.isArray(card.tags) ? card.tags : [],
    body: card.body ?? '',
    checklist: Array.isArray(card.checklist)
      ? card.checklist.map(item => ({ id: item.id, text: item.text, done: Boolean(item.done) }))
      : [],
    version: card.version,
    updatedAt: card.updatedAt,
  };

  if (Array.isArray(card.outputs) && card.outputs.length > 0) {
    out.outputs = card.outputs.map(o => ({
      id: o.id,
      label: o.label,
      ...(o.path ? { path: o.path } : {}),
      ...(o.branch ? { branch: o.branch } : {}),
      ...(o.summary ? { summary: o.summary } : {}),
      ...(o.url ? { url: o.url } : {}),
      ...(o.attachment ? { attachment: compactAttachment(o.attachment) } : {}),
      actorName: o.actorName,
      createdAt: o.createdAt,
    }));
  }

  if (Array.isArray(card.attachments) && card.attachments.length > 0) {
    out.attachments = card.attachments.map(compactAttachment);
  }

  if (Array.isArray(card.decisions)) {
    const pending = card.decisions
      .filter(d => d?.status === 'pending')
      .map(d => ({
        id: d.id,
        agentName: d.agentName,
        question: d.question,
        ...(d.context ? { context: d.context } : {}),
        options: d.options,
        createdAt: d.createdAt,
      }));
    if (pending.length > 0) out.decisions = pending;
  }

  if (Array.isArray(card.participants) && card.participants.length > 0) {
    out.participants = card.participants.map(p => ({
      agentName: p.agentName,
      driver: p.driver,
      state: p.state,
      ...(p.processing ? { processing: true } : {}),
      ...(p.workDir ? { workDir: p.workDir } : {}),
      ...(p.branch ? { branch: p.branch } : {}),
      ...(p.activityText ? { activityText: p.activityText } : {}),
    }));
  }

  if (Array.isArray(card.children) && card.children.length > 0) {
    const visibleChildren = card.children.slice(0, MAX_READ_CHILDREN).map(c => ({
      id: c.id,
      title: c.title,
      status: c.status,
      priority: c.priority,
      tags: Array.isArray(c.tags) ? c.tags : [],
      checklist: `${c.checklistDone ?? 0}/${c.checklistTotal ?? 0}`,
      ...(c.pendingDecisionCount > 0 ? { pendingDecisions: c.pendingDecisionCount } : {}),
    }));
    out.children = visibleChildren;
    if (card.children.length > visibleChildren.length) {
      out.childrenTotal = card.children.length;
      out.childrenTruncated = true;
    }
  }

  if (Array.isArray(card.events)) {
    out.events = card.events.map(ev => compactEventItem(ev, { includeCardId: false }));
  }
  if (card.eventsTruncated) {
    out.eventsTruncated = true;
    if (typeof card.totalEventCount === 'number') out.totalEventCount = card.totalEventCount;
  }
  if (withRevisions && Array.isArray(card.revisions)) {
    out.revisions = card.revisions;
  } else if (card.revisionsOmitted) {
    out.revisionsOmitted = true;
  }
  return out;
}

function compactEventsPage(page, { cardScoped }) {
  if (!page || typeof page !== 'object' || !Array.isArray(page.events)) return page;
  return {
    events: page.events.map(ev => compactEventItem(ev, { includeCardId: !cardScoped })),
    nextCursor: page.nextCursor,
    hasMore: Boolean(page.hasMore),
  };
}

function compactCardMutation(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card) || typeof card.id !== 'string') return card;
  const out = {
    id: card.id,
    title: card.title,
    status: card.status,
    priority: card.priority,
    tags: Array.isArray(card.tags) ? card.tags : [],
    version: card.version,
    updatedAt: card.updatedAt,
  };
  if (card.parentId) out.parentId = card.parentId;
  if (card.defaultAgentId) out.defaultAgentId = card.defaultAgentId;
  if (Array.isArray(card.checklist)) {
    out.checklist = card.checklist.map(item => ({
      id: item.id,
      text: item.text,
      done: Boolean(item.done),
    }));
  }
  return out;
}

function compactOutputMutation(res) {
  if (!res || typeof res !== 'object' || Array.isArray(res) || !res.output || typeof res.output !== 'object') {
    return res;
  }
  const card =
    res.card && typeof res.card === 'object'
      ? {
          id: res.card.id,
          status: res.card.status,
          version: res.card.version,
          outputCount: Array.isArray(res.card.outputs) ? res.card.outputs.length : res.card.outputCount,
        }
      : undefined;
  return {
    output: res.output,
    ...(card ? { card } : {}),
  };
}

export function createSlateCommand(request, defaults) {
  return async (command, argv = [], inputObj = undefined) => {
    assertWritable(defaults, command);

    if (command === 'list') {
      const qs = new URLSearchParams();
      if (defaults.projectId) qs.set('projectId', defaults.projectId);
      let limit = DEFAULT_LIST_LIMIT;
      let offset = 0;
      for (let i = 0; i < argv.length; i += 2) {
        const flag = argv[i];
        const val = argv[i + 1];
        if (!val) throw new Error(`参数 ${flag} 缺少值`);
        if (flag === '--status') {
          if (!LIST_STATUSES.has(val)) {
            throw new Error('list --status 仅支持 todo|doing|review|done');
          }
          qs.set('status', val);
        } else if (flag === '--search') qs.set('search', val);
        else if (flag === '--tag') qs.set('tag', val);
        else if (flag === '--parent') qs.set('parentId', val);
        else if (flag === '--limit') {
          const parsed = Number(val);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIST_LIMIT) {
            throw new Error(`list --limit 必须是 1~${MAX_LIST_LIMIT} 之间的整数`);
          }
          limit = parsed;
        } else if (flag === '--offset') {
          const parsed = Number(val);
          if (!Number.isInteger(parsed) || parsed < 0) {
            throw new Error('list --offset 必须是非负整数');
          }
          offset = parsed;
        } else throw new Error(`不支持的 list 参数：${flag}`);
      }
      const res = await request(`/cards?${qs.toString()}`);
      return compactCardListResponse(res, { limit, offset });
    }

    if (command === 'read' || command === 'show') {
      const { cardId, eventLimit, withRevisions } = parseReadArgs(argv, defaults.cardId);
      const qs = new URLSearchParams({
        includeRevisions: withRevisions ? 'true' : 'false',
        eventLimit: String(eventLimit),
      });
      return compactReadCard(await request(`/cards/${cardId}?${qs.toString()}`), { withRevisions });
    }

    if (command === 'events') {
      const cursor = argv[0] ?? '0';
      const limit = Number(argv[1] ?? 100);
      const cardId = argv[2] ?? defaults.cardId;
      if (!/^\d+$/.test(cursor) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new Error('events 参数格式：slate events [cursor] [limit] [cardId]');
      }
      const qs = new URLSearchParams({ cursor, limit: String(limit) });
      if (cardId) qs.set('cardId', cardId);
      else if (defaults.projectId) qs.set('projectId', defaults.projectId);
      return compactEventsPage(await request(`/events?${qs.toString()}`), { cardScoped: Boolean(cardId) });
    }

    if (command === 'agents') {
      let onlineOnly = false;
      for (const flag of argv) {
        if (flag === '--online') onlineOnly = true;
        else throw new Error(`不支持的 agents 参数：${flag}（运行 slate agents --help 查看用法）`);
      }
      const qs = new URLSearchParams();
      if (defaults.projectId) qs.set('projectId', defaults.projectId);
      const suffix = qs.size > 0 ? `/agents?${qs.toString()}` : '/agents';
      const res = await request(suffix);
      if (!res || !Array.isArray(res.agents)) return res;
      const filtered = onlineOnly ? res.agents.filter(a => a.online && a.enabled !== false) : res.agents;
      return {
        agents: filtered.map(a => ({
          id: a.id,
          name: a.name,
          driver: a.driver,
          enabled: a.enabled,
          online: a.online,
          loginState: a.loginState,
          activeCards: Array.isArray(a.activeCards) ? a.activeCards : [],
        })),
      };
    }

    if (command === 'create') {
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('create 需要从 stdin 传入 JSON 对象（至少包含 title）');
      }
      const body = { projectId: defaults.projectId, ...inputObj };
      if (!body.projectId) throw new Error('缺少 projectId');
      return compactCardMutation(await request('/cards', { method: 'POST', body }));
    }

    if (command === 'update') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('update 需要从 stdin 传入 JSON 对象');
      }
      return compactCardMutation(await request(`/cards/${cardId}`, { method: 'PATCH', body: inputObj }));
    }

    if (command === 'status') {
      const nextStatus = argv[0];
      const cardId = argv[1] ?? defaults.cardId;
      if (!nextStatus || !ALLOWED_STATUSES.has(nextStatus)) {
        throw new Error('status 用法：slate status <todo|doing|review> [cardId]（可从 stdin 附 {"note":"..."}）');
      }
      if (!cardId) throw new Error('请提供 cardId');
      const note = inputObj && typeof inputObj.note === 'string' ? inputObj.note : undefined;
      return request(`/cards/${cardId}/status`, {
        method: 'POST',
        body: { status: nextStatus, ...(note ? { note } : {}) },
      });
    }

    if (command === 'comment') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      const hasText = typeof inputObj?.text === 'string' && inputObj.text.trim().length > 0;
      const hasAttachments = Array.isArray(inputObj?.attachmentIds) && inputObj.attachmentIds.length > 0;
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj) || (!hasText && !hasAttachments)) {
        throw new Error('comment 需要从 stdin 传入 {"text":"..."} 或 {"attachmentIds":["..."]}');
      }
      return request(`/cards/${cardId}/comments`, { method: 'POST', body: inputObj });
    }

    if (command === 'output') {
      const parsed = parseOutputArgs(argv, defaults);
      if (!parsed.cardId) throw new Error('请提供 cardId');

      if (parsed.filePath) {
        if (!defaults.projectId) throw new Error('缺少 projectId，无法上传产出文件');
        const uploaded = await uploadLocalFile(request, {
          filePath: parsed.filePath,
          projectId: defaults.projectId,
          filename: parsed.filename,
          mimeType: parsed.mimeType,
        });
        const baseInput = inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj) ? inputObj : {};
        const explicitLabel =
          parsed.label?.trim() || (typeof baseInput.label === 'string' && baseInput.label.trim()) || '';
        const body = {
          ...baseInput,
          ...(explicitLabel ? { label: explicitLabel } : {}),
          attachmentId: uploaded.id,
          ...(parsed.summary ? { summary: parsed.summary } : {}),
          ...(parsed.branch ? { branch: parsed.branch } : {}),
          ...(parsed.url ? { url: parsed.url } : {}),
        };
        return compactOutputMutation(await request(`/cards/${parsed.cardId}/outputs`, { method: 'POST', body }));
      }

      const hasOutputIdentity =
        inputObj &&
        typeof inputObj === 'object' &&
        !Array.isArray(inputObj) &&
        ['filename', 'label', 'attachmentId', 'path', 'branch', 'url'].some(
          key => typeof inputObj[key] === 'string' && inputObj[key].trim().length > 0,
        );
      if (!hasOutputIdentity) {
        throw new Error(
          'output 需要从 stdin 传入含 filename/label/attachmentId/path/branch/url 之一的 JSON，或使用 --file <本地文件>',
        );
      }
      return compactOutputMutation(
        await request(`/cards/${parsed.cardId}/outputs`, { method: 'POST', body: inputObj }),
      );
    }

    if (command === 'ask') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (
        !inputObj ||
        typeof inputObj !== 'object' ||
        Array.isArray(inputObj) ||
        typeof inputObj.question !== 'string' ||
        !inputObj.question.trim()
      ) {
        throw new Error(
          'ask 需要从 stdin 传入 {"question":"...", "context?":"...", "options?":[{"id":"a","label":"...","description?":"...","recommended?":true}]}',
        );
      }
      const payload = {
        question: inputObj.question.trim(),
        ...(typeof inputObj.context === 'string' && inputObj.context.trim()
          ? { context: inputObj.context.trim() }
          : {}),
      };
      const options = normalizeAskOptions(inputObj.options);
      if (options) {
        payload.options = options;
      }
      return request(`/cards/${cardId}/decisions`, { method: 'POST', body: payload });
    }

    if (command === 'upload') {
      const { filePath, projectId, cardId, filename, mimeType } = parseUploadArgs(argv, defaults);
      const uploaded = await uploadLocalFile(request, { filePath, projectId, cardId, filename, mimeType });
      return {
        ...uploaded,
        hint: cardId
          ? '已直接挂载到卡片输入附件区。'
          : '已上传未绑定附件：可将 id 填入 slate comment 的 attachmentIds 数组作为评论附图、slate output 的 attachmentId 作为产出文件，或 slate create 的 attachmentIds；如需直接挂载到当前卡片资料区，请加 --bind-card。',
      };
    }

    if (command === 'worktree') {
      if (argv[0]?.startsWith('-')) {
        throw new Error(`不支持的 worktree 参数：${argv[0]}（运行 slate worktree --help 查看用法）`);
      }
      if (argv.length > 1) {
        throw new Error(`多余的 worktree 参数：${argv[1]}（运行 slate worktree --help 查看用法）`);
      }
      const targetCardId = argv[0] ?? defaults.cardId;
      if (!targetCardId) throw new Error('请提供 cardId（用法：slate worktree [cardId]）');
      const currentWorkDir = defaults.workDir ?? process.cwd();

      let { projectRoot: rawRootPath, parallelMode, agentId, driver } = defaults;
      if ((rawRootPath === undefined || (rawRootPath && parallelMode === undefined)) && defaults.projectId) {
        const project = await request(`/projects/${defaults.projectId}`);
        rawRootPath ??= project?.rootPath ?? null;
        parallelMode ??= project?.parallelMode;
      }

      if (!rawRootPath || !String(rawRootPath).trim()) {
        return {
          ok: false,
          reason: 'no_root_path',
          workDir: currentWorkDir,
          hint: '当前项目未绑定本机目录，请直接在专属目录中工作并通过 slate output 交付',
        };
      }

      const projectRoot = resolveUserPath(String(rawRootPath));
      if (parallelMode === 'shared') {
        return {
          ok: false,
          reason: 'shared_mode',
          workDir: projectRoot,
          projectRoot,
          hint: '当前工作空间隔离模式为「直接改原目录」(shared)，请直接在当前项目目录中工作',
        };
      }

      if (!isGitRepoWithCommit(projectRoot)) {
        return {
          ok: false,
          reason: 'not_git_repo',
          workDir: currentWorkDir,
          projectRoot,
          hint: '当前项目未绑定 Git 仓库，请直接在专属目录中工作并通过 slate output 交付',
        };
      }

      if (!agentId || !driver) {
        const me = await request('/agents/me');
        agentId ??= me?.id;
        driver ??= me?.driver;
      }
      if (!agentId || !driver) {
        throw new Error('缺少 agentId 或 driver，无法生成 worktree 分支名称');
      }

      const { worktreeDir, branch } = resolveCardWorktreeTarget(projectRoot, {
        cardId: targetCardId,
        agentId,
        driver,
      });
      const result = await ensureWorktree(projectRoot, worktreeDir, branch);
      if (!result.ok) throw new Error(result.error);

      await request(`/cards/${targetCardId}/processing`, {
        method: 'POST',
        body: {
          workDir: result.workDir,
          branch: result.branch,
          activityText: result.created ? `已创建独立分支 ${result.branch}` : `已复用独立分支 ${result.branch}`,
        },
      });

      return {
        ok: true,
        workDir: result.workDir,
        branch: result.branch,
        created: result.created,
        projectRoot,
      };
    }

    throw new Error(
      `未知 slate 子命令：${command}。可用命令：list, read, events, agents, create, update, status, comment, output, ask, upload, worktree（运行 slate --help 查看说明）`,
    );
  };
}

export async function loadRuntime(configFile) {
  const configInfo = await stat(configFile);
  if (!configInfo.isFile()) {
    throw new Error('运行配置必须是本机普通文件');
  }
  const runtime = JSON.parse(await readFile(configFile, 'utf8'));
  const credInfo = await stat(runtime.credentialFile);
  if (!credInfo.isFile()) {
    throw new Error('凭据文件必须是本机普通文件');
  }
  const cred = JSON.parse(await readFile(runtime.credentialFile, 'utf8'));
  const base = new URL(cred.apiBase);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error('仅允许连接本机回环 Slate API');
  }
  return { runtime, cred };
}

async function detectReadOnlyHint(configFile) {
  try {
    const info = await stat(configFile);
    if (!info.isFile()) return false;
    const parsed = JSON.parse(await readFile(configFile, 'utf8'));
    return Boolean(parsed?.readOnly);
  } catch {
    return false;
  }
}

export async function main(
  configFile,
  argv = process.argv.slice(2),
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  fetcher = fetch,
) {
  try {
    const [command, ...rest] = argv;
    if (!command || command === '--help' || command === '-h') {
      const readOnly = await detectReadOnlyHint(configFile);
      stdout.write(`${formatUsage(readOnly)}\n`);
      return 0;
    }

    if (rest.includes('--help') || rest.includes('-h')) {
      const help = resolveHelp(command);
      if (help) {
        stdout.write(`${help}\n`);
        return 0;
      }
      throw new Error(
        `未知 slate 子命令：${command}。可用命令：list, read, events, agents, create, update, status, comment, output, ask, upload, worktree（运行 slate --help 查看说明）`,
      );
    }

    const { runtime, cred } = await loadRuntime(configFile);
    const defaults = {
      cardId: runtime.cardId,
      projectId: runtime.projectId,
      agentId: runtime.agentId ?? cred.agentId,
      driver: runtime.driver ?? cred.driver,
      projectRoot: runtime.projectRoot,
      parallelMode: runtime.parallelMode,
      workDir: runtime.workDir,
      readOnly: Boolean(runtime.readOnly),
    };
    assertWritable(defaults, command);

    let inputObj;
    const outputUsesFile = command === 'output' && rest.includes('--file');
    const needsStdin =
      ['create', 'update', 'comment', 'ask'].includes(command) || (command === 'output' && !outputUsesFile);
    const optionalStdin = (command === 'status' || outputUsesFile) && !stdin.isTTY;
    if (needsStdin || optionalStdin) {
      let raw = '';
      for await (const chunk of stdin) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 512 * 1024) throw new Error('stdin JSON 过大（上限 512KB）');
      }
      if (raw.trim()) {
        try {
          inputObj = JSON.parse(raw);
        } catch {
          throw new Error(`stdin 必须是合法的 JSON 对象（运行 slate ${command} --help 查看示例）`);
        }
      } else if (needsStdin) {
        throw new Error(`${command} 需要通过 stdin 传入 JSON（运行 slate ${command} --help 查看示例）`);
      }
    }

    const request = async (suffix, opts = {}) => {
      const isRaw = opts.rawBody !== undefined;
      const response = await fetcher(`${cred.apiBase}${suffix}`, {
        method: opts.method ?? 'GET',
        headers: {
          authorization: `Bearer ${cred.token}`,
          ...(isRaw
            ? { 'content-type': opts.contentType ?? 'application/octet-stream' }
            : opts.body
              ? { 'content-type': 'application/json' }
              : {}),
        },
        body: isRaw ? opts.rawBody : opts.body ? JSON.stringify(opts.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(isRaw ? 60_000 : 15_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const err = new Error(formatApiError(response.status, payload, cred.token, command));
        err.payload = payload;
        throw err;
      }
      return payload;
    };

    const invoke = createSlateCommand(request, defaults);
    const result = await invoke(command, rest, inputObj);
    const serialized = stdout.isTTY ? JSON.stringify(result, null, 2) : JSON.stringify(result);
    stdout.write(`${serialized}\n`);
    return 0;
  } catch (error) {
    const code = error.code ?? error.cause?.code;
    const hint = ['EPERM', 'EACCES', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT'].includes(code) ? ` (${code})` : '';
    const msg = error.message || `slate 执行失败${hint}`;
    stderr.write(`${msg}${hint && !msg.includes(hint) ? hint : ''}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.env.SLATE_AGENT_CONFIG ?? path.resolve('.slate/runtime.json'));
}
