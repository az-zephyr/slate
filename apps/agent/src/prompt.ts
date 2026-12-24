import { statSync } from 'node:fs';
import path from 'node:path';
import type {
  CardAttachment,
  CardDecision,
  CardDetail,
  CardEvent,
  CardOutput,
  CardParticipant,
  CardSummary,
  DriverType,
  Project,
} from '@slate/contracts';
import { resolveUserPath } from './local.js';
import type { SessionBinding } from './sessions.js';
import type { PreparedWorkspace } from './workspace.js';

const MAX_INITIAL_HISTORY_EVENTS = 30;
const MAX_INLINE_CHILDREN = 20;
export const MAX_TIMELINE_COMMENT_CHARS = 600;
export const MAX_REPLY_QUOTE_CHARS = 240;
export const MAX_OUTPUT_SUMMARY_CHARS = 240;

function isInitialSnapshotRedundantEvent(ev: CardEvent): boolean {
  if (
    ev.type === 'card_created' ||
    ev.type === 'card_updated' ||
    ev.type === 'output_added' ||
    ev.type === 'decision_created'
  ) {
    return true;
  }
  if (ev.type === 'status_changed') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    return !note;
  }
  return false;
}

function previousEventCursor(serverSeq: string): string {
  const seq = BigInt(serverSeq);
  return (seq > 0n ? seq - 1n : 0n).toString();
}

function isSelfAuthoredEvent(ev: CardEvent, identity: { agentId?: string; agentName: string }): boolean {
  if (ev.actorKind !== 'agent') return false;
  // Keep system-injected failure/stop notices posted by AgentLoop on behalf of this agent.
  if (typeof ev.data.relatesTo === 'string' && ev.data.relatesTo.trim()) return false;
  return identity.agentId ? ev.actorId === identity.agentId : ev.actorName === identity.agentName;
}

function getReplyToId(ev: CardEvent): string | null {
  return typeof ev.data.replyTo === 'string' && ev.data.replyTo.trim() ? ev.data.replyTo.trim() : null;
}

function findReplyThreadRoot(target: CardEvent, eventsById: Map<string, CardEvent>): CardEvent | null {
  const visited = new Set<string>([target.id]);
  let current = target;
  while (true) {
    const parentId = getReplyToId(current);
    if (!parentId || visited.has(parentId)) break;
    const parent = eventsById.get(parentId);
    if (!parent) break;
    visited.add(parent.id);
    current = parent;
  }
  return current.id === target.id ? null : current;
}

function formatReplyExcerpt(ev: CardEvent): string {
  const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
  const atts = ev.attachments ?? [];
  if (text) {
    const compact = text.replace(/\s+/g, ' ');
    const body =
      compact.length > MAX_REPLY_QUOTE_CHARS
        ? `${compact.slice(0, MAX_REPLY_QUOTE_CHARS).trimEnd()}…（原文共 ${text.length} 字，完整内容可运行 \`slate events ${previousEventCursor(ev.serverSeq)} 1\` 查看）`
        : compact;
    return atts.length > 0 ? `${body}（含 ${atts.length} 个附件）` : body;
  }
  if (atts.length > 0) {
    const names = atts
      .slice(0, 3)
      .map(a => a.filename)
      .join('、');
    const suffix = atts.length > 3 ? ` 等 ${atts.length} 个附件` : '';
    return `发送了附件：${names}${suffix}`;
  }
  return '发表了评论';
}

function formatReplyQuoteLines(ev: CardEvent, eventsById: Map<string, CardEvent>, indent = ''): string[] {
  const replyToId = getReplyToId(ev);
  if (!replyToId) return [];

  const target = eventsById.get(replyToId);
  if (!target) {
    return [`${indent}> 回复较早评论（id=${replyToId}，已超出最近动态窗口；需要原文可运行 \`slate events\` 查询）`];
  }

  const targetActor = formatActorLabel(target.actorKind, target.actorName);
  const lines = [`${indent}> 回复 #${target.serverSeq}（${targetActor}）：${formatReplyExcerpt(target)}`];

  const root = findReplyThreadRoot(target, eventsById);
  if (root) {
    const rootActor = formatActorLabel(root.actorKind, root.actorName);
    lines.push(`${indent}> 所属主题 #${root.serverSeq}（${rootActor}）：${formatReplyExcerpt(root)}`);
  }
  return lines;
}

function formatTimelineCommentText(ev: CardEvent, text: string): string {
  if (text.length <= MAX_TIMELINE_COMMENT_CHARS) {
    return text.replace(/\n+/g, '\n  ');
  }
  const clipped = text.slice(0, MAX_TIMELINE_COMMENT_CHARS).trimEnd().replace(/\n+/g, '\n  ');
  return `${clipped}…（已截断，原文共 ${text.length} 字；完整内容可运行 \`slate events ${previousEventCursor(ev.serverSeq)} 1\` 查看）`;
}

function formatActorLabel(actorKind: 'human' | 'agent', actorName: string): string {
  if (actorKind === 'human') {
    const trimmed = actorName.trim();
    return !trimmed || trimmed === '我' ? '用户' : trimmed;
  }
  return actorName;
}

function formatAttachmentBullet(a: CardAttachment, indent = ''): string {
  return `${indent}- [${a.kind === 'image' ? '图片' : '文件'}] ${a.filename}（${a.mimeType}，${a.sizeBytes} bytes）-> ${a.localPath}`;
}

function resolveEventAttachments(card: CardDetail, event: CardEvent): CardAttachment[] {
  const hydrated = card.events.find(e => e.id === event.id)?.attachments;
  if (hydrated && hydrated.length > 0) return hydrated;
  return event.attachments ?? [];
}

function isExistingDir(dirPath: string | null | undefined): dirPath is string {
  if (!dirPath) return false;
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function findSelfParticipant(
  participants: CardParticipant[],
  agentId: string | undefined,
  agentName: string,
): CardParticipant | undefined {
  return participants.find(p => (agentId ? p.agentId === agentId : p.agentName === agentName));
}

export function findExistingParticipantWorktree(
  participants: CardParticipant[],
  workspace: PreparedWorkspace,
): { workDir: string; branch: string } | null {
  if (workspace.branch) return null;
  const match = participants.find(p => p.branch && isExistingDir(p.workDir));
  return match?.branch && match.workDir ? { workDir: match.workDir, branch: match.branch } : null;
}

function formatTriggerEventText(
  card: CardDetail,
  ev: CardEvent,
  eventsById: Map<string, CardEvent>,
  indent = '',
): string {
  const atts = resolveEventAttachments(card, ev);
  const attLines = atts.map(a => formatAttachmentBullet(a, indent));

  if (ev.type === 'comment') {
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
    const baseHead = text || (attLines.length > 0 ? '发送了以下附件：' : '发表了评论');
    const head =
      ev.actorKind === 'agent' ? `协作者 ${ev.actorName}（agentId=${ev.actorId}）提及了你：\n${baseHead}` : baseHead;
    const quoteLines = formatReplyQuoteLines(ev, eventsById, indent);
    return [head, ...quoteLines, ...attLines].join('\n');
  }

  if (ev.type === 'agent_start_requested') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const targetIds = Array.isArray(ev.data.targetActorIds) ? ev.data.targetActorIds : [];
    const agentNames = Array.isArray(ev.data.agentNames)
      ? ev.data.agentNames.filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
      : [];
    const base =
      targetIds.length > 1 && agentNames.length > 1
        ? `用户请求同时唤醒本卡全部协作者开始执行（共 ${agentNames.length} 位：${agentNames.join('、')}）。`
        : '用户请求开始执行当前卡片。';
    return note ? `${base}\n\n用户补充说明：${note}` : base;
  }

  if (ev.type === 'agent_retry_requested') {
    const previousOutcome = typeof ev.data.previousOutcome === 'string' ? ev.data.previousOutcome : '';
    const previousSummary = typeof ev.data.previousSummary === 'string' ? ev.data.previousSummary.trim() : '';
    const outcomeMap: Record<string, string> = {
      failed: '执行失败',
      no_write: '未写入卡片更新',
      stopped: '已停止',
    };
    const outcomeLabel = outcomeMap[previousOutcome] ?? '';
    const detail = outcomeLabel
      ? previousSummary
        ? `（上轮状态：${outcomeLabel}；摘要：${previousSummary}）`
        : `（上轮状态：${outcomeLabel}）`
      : previousSummary
        ? `（上轮摘要：${previousSummary}）`
        : '';
    return `用户请求重试上一轮执行${detail}。`;
  }

  if (ev.type === 'card_clarify_requested') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const base = `用户发起了正式执行前的卡片梳理请求（当前状态：${card.status}）。本轮约束：对项目代码仅只读查阅，不修改仓库代码，不推进卡片状态。`;
    return note ? `${base}\n\n用户补充说明：${note}` : base;
  }

  if (ev.type === 'decision_resolved') {
    const question = typeof ev.data.question === 'string' ? ev.data.question.trim() : '';
    const selectedLabel = typeof ev.data.selectedOptionLabel === 'string' ? ev.data.selectedOptionLabel.trim() : '';
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const lines = [
      question ? `用户已拍板决策「${question}」：` : '用户已拍板待确认决策：',
      ...(selectedLabel ? [`- 选择方案：${selectedLabel}`] : []),
      ...(note ? [`- 补充说明：${note}`] : []),
    ];
    if (lines.length === 1) lines.push('- 用户已确认（未附补充说明）。');
    return lines.join('\n');
  }

  if (ev.type === 'status_changed') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const fromStatus = typeof ev.data.fromStatus === 'string' ? ev.data.fromStatus : '';
    const toStatus = typeof ev.data.toStatus === 'string' ? ev.data.toStatus : card.status;
    const transition = fromStatus
      ? `用户将卡片状态从 ${fromStatus} 调整为 ${toStatus}`
      : `用户将卡片状态调整为 ${toStatus}`;
    return `${transition}${note ? `：${note}` : '。'}`;
  }

  if (ev.type === 'card_created') {
    if (ev.actorKind === 'agent') {
      return `协作者 ${ev.actorName}（agentId=${ev.actorId}）新建了卡片（当前状态：${card.status}）并提及了你。`;
    }
    const routing = ev.data.routingReason === 'mention' ? '并提及了你' : '并触发了默认负责 Agent';
    return `用户新建了卡片（当前状态：${card.status}）${routing}。`;
  }

  return `${formatActorLabel(ev.actorKind, ev.actorName)} 触发了事件（${ev.type}）。`;
}

function formatTriggerSection(
  card: CardDetail,
  triggerEvents: CardEvent[],
  eventsById: Map<string, CardEvent>,
): string {
  if (triggerEvents.length === 1) {
    return formatTriggerEventText(card, triggerEvents[0]!, eventsById);
  }
  const items = triggerEvents.map((ev, idx) => {
    const body = formatTriggerEventText(card, ev, eventsById, '   ');
    const [firstLine, ...rest] = body.split('\n');
    const idTag = ev.type === 'comment' ? ` [#${ev.serverSeq}]` : '';
    return [`${idx + 1}. ${firstLine}${idTag}`, ...rest.map(l => (l.startsWith('   ') ? l : `   ${l}`))].join('\n');
  });
  return [`期间连续收到 ${triggerEvents.length} 条触发事件：`, '', ...items].join('\n');
}

function formatTimelineEvent(
  ev: CardEvent,
  cardAttachmentsById: Map<string, CardAttachment>,
  eventsById: Map<string, CardEvent>,
): string {
  const actor = formatActorLabel(ev.actorKind, ev.actorName);

  if (ev.type === 'comment') {
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
    const attLines = (ev.attachments ?? []).map(a => formatAttachmentBullet(a, '  '));
    const replyToId = getReplyToId(ev);
    const replyTarget = replyToId ? eventsById.get(replyToId) : undefined;
    const replyTag = replyToId ? (replyTarget ? `（回复 #${replyTarget.serverSeq}）` : '（回复较早评论）') : '';
    if (text) {
      const firstLine = `- ${actor}${replyTag}：${formatTimelineCommentText(ev, text)} [#${ev.serverSeq}]`;
      return [firstLine, ...attLines].join('\n');
    }
    return [`- ${actor}${replyTag} 发送了附件 [#${ev.serverSeq}]：`, ...attLines].join('\n');
  }

  if (ev.type === 'card_updated') {
    const summary =
      typeof ev.data.summary === 'string' && ev.data.summary.trim() ? ev.data.summary.trim() : '更新了卡片';
    if (ev.data.attachmentAction === 'added' && typeof ev.data.attachmentId === 'string') {
      const att = cardAttachmentsById.get(ev.data.attachmentId);
      return att ? `- ${actor} ${summary} -> ${att.localPath}` : `- ${actor} ${summary}`;
    }
    const fields = Array.isArray(ev.data.changedFields)
      ? ev.data.changedFields.filter((f): f is string => typeof f === 'string' && f !== 'attachments')
      : [];
    const meta: string[] = [];
    if (fields.length > 0) meta.push(fields.join(', '));
    if (typeof ev.data.version === 'number') meta.push(`v${ev.data.version}`);
    return meta.length > 0 ? `- ${actor} ${summary}（${meta.join(' · ')}）` : `- ${actor} ${summary}`;
  }

  if (ev.type === 'status_changed') {
    const from = typeof ev.data.fromStatus === 'string' ? ev.data.fromStatus : '';
    const to = typeof ev.data.toStatus === 'string' ? ev.data.toStatus : '';
    const note = typeof ev.data.note === 'string' && ev.data.note.trim() ? `：${ev.data.note.trim()}` : '';
    const transition = from && to ? `将状态从 ${from} 改为 ${to}` : `变更了状态（${to || '未知'}）`;
    return `- ${actor} ${transition}${note}`;
  }

  if (ev.type === 'output_added') {
    const output =
      ev.data.output && typeof ev.data.output === 'object' ? (ev.data.output as Partial<CardOutput>) : null;
    const label = output?.label ?? '产出';
    const summary = output?.summary ? `（${output.summary}）` : '';
    const target = output?.attachment?.localPath ?? output?.path ?? output?.branch ?? output?.url ?? '';
    return `- ${actor} 添加了产出「${label}」${summary}${target ? ` -> ${target}` : ''}`;
  }

  if (ev.type === 'card_created') {
    return `- ${actor} 创建了卡片`;
  }

  if (ev.type === 'agent_start_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    const note = typeof ev.data.note === 'string' && ev.data.note.trim() ? `：${ev.data.note.trim()}` : '';
    return `- ${actor} 请求启动 ${target}${note}`;
  }

  if (ev.type === 'agent_stop_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    return `- ${actor} 请求停止 ${target}`;
  }

  if (ev.type === 'agent_retry_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    return `- ${actor} 请求重试 ${target}`;
  }

  if (ev.type === 'card_clarify_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    const note = typeof ev.data.note === 'string' && ev.data.note.trim() ? `：${ev.data.note.trim()}` : '';
    return `- ${actor} 请求 ${target} 梳理卡片${note}`;
  }

  if (ev.type === 'decision_created') {
    const question =
      typeof ev.data.question === 'string' && ev.data.question.trim() ? `：${ev.data.question.trim()}` : '';
    return `- ${actor} 发起了待确认决策${question}`;
  }

  if (ev.type === 'decision_resolved') {
    const question =
      typeof ev.data.question === 'string' && ev.data.question.trim() ? `「${ev.data.question.trim()}」` : '';
    const selectedLabel =
      typeof ev.data.selectedOptionLabel === 'string' && ev.data.selectedOptionLabel.trim()
        ? ev.data.selectedOptionLabel.trim()
        : '';
    const note = typeof ev.data.note === 'string' && ev.data.note.trim() ? ev.data.note.trim() : '';
    const parts = [selectedLabel, note].filter(Boolean);
    const detail = parts.length > 0 ? `：${parts.join(' — ')}` : '';
    return `- ${actor} 拍板了决策${question}${detail}`;
  }

  return `- ${actor}（${ev.type}）`;
}

function formatOutputBullet(o: CardOutput): string {
  const target = o.attachment?.localPath ?? o.path ?? o.url ?? '';
  const extras: string[] = [];
  if (o.branch) extras.push(`branch=${o.branch}`);
  if (o.actorName) extras.push(`by ${formatActorLabel(o.actorKind, o.actorName)}`);
  const meta = extras.length > 0 ? `（${extras.join('，')}）` : '';
  const compactSummary = (o.summary?.trim() ?? '').replace(/\s+/g, ' ');
  const summaryText =
    compactSummary.length > MAX_OUTPUT_SUMMARY_CHARS
      ? `${compactSummary.slice(0, MAX_OUTPUT_SUMMARY_CHARS).trimEnd()}…`
      : compactSummary;
  const summary = summaryText ? ` — ${summaryText}` : '';
  return `- ${o.label}${meta}${summary}${target ? ` -> ${target}` : ''}`;
}

function formatDecisionBullet(d: CardDecision): string {
  const opts = d.options.length > 0 ? `（选项：${d.options.map(o => `${o.id}:${o.label}`).join(' / ')}）` : '';
  const ctx = d.context ? `\n  背景：${d.context}` : '';
  return `- [${d.id}] ${d.question}${opts}${ctx}`;
}

function formatChildBullet(c: CardSummary): string {
  const extra: string[] = [`${c.checklistDone}/${c.checklistTotal}`];
  if (c.pendingDecisionCount > 0) extra.push(`待确认 ${c.pendingDecisionCount}`);
  extra.push(`id=${c.id}`);
  return `- [${c.status}] ${c.title}（${extra.join('，')}）`;
}

function formatSiblingBullet(p: CardParticipant): string {
  const details: string[] = [`agentId=${p.agentId}`, p.driver, p.processing ? '执行中' : '空闲'];
  if (!p.processing && p.lastOutcome && p.lastOutcome !== 'completed') {
    details.push(`上轮：${p.lastOutcome}`);
  }
  if (p.workDir) details.push(`目录 ${p.workDir}`);
  if (p.branch) details.push(`分支 ${p.branch}`);
  if (p.activityText) details.push(p.activityText);
  return `- ${p.agentName}（${details.join('，')}）`;
}

export function buildPrompt(options: {
  agentName: string;
  driver: DriverType;
  card: CardDetail;
  event: CardEvent;
  coalescedEvents?: CardEvent[];
  workspace: PreparedWorkspace;
  binding?: SessionBinding;
  project?: Project;
  agentId?: string;
}) {
  const { agentName, driver, card, event, coalescedEvents, workspace, binding, project, agentId } = options;
  const triggerEvents = coalescedEvents && coalescedEvents.length > 0 ? coalescedEvents : [event];
  const triggerEventIds = new Set(triggerEvents.map(e => e.id));
  const existingWorktree = findExistingParticipantWorktree(card.participants, workspace);
  const cardAttachmentsById = new Map((card.attachments ?? []).map(a => [a.id, a]));
  const eventsById = new Map<string, CardEvent>();
  for (const ev of triggerEvents) eventsById.set(ev.id, ev);
  for (const ev of card.events) eventsById.set(ev.id, ev);
  const triggerBlock = formatTriggerSection(card, triggerEvents, eventsById);

  const referenceHint =
    '正文中的 #数字 会渲染为评论跳转链接（亦可用于 replyTo）；面向用户引用评论或提交时需带出要点，避免只写编号。';
  const singleTriggerCommentSeq =
    triggerEvents.length === 1 && triggerEvents[0]!.type === 'comment' ? triggerEvents[0]!.serverSeq : null;

  if (binding) {
    const lastSeq = BigInt(binding.lastEventSeq);
    const sinceLastEvents = card.events.filter(e => BigInt(e.serverSeq) > lastSeq);
    const eventsGap = Boolean(
      card.eventsTruncated && (card.events.length === 0 || BigInt(card.events[0]!.serverSeq) > lastSeq + 1n),
    );
    const addedEvents = sinceLastEvents.filter(
      e => !triggerEventIds.has(e.id) && !isSelfAuthoredEvent(e, { agentId, agentName }),
    );

    const commentSeqMeta = singleTriggerCommentSeq ? ` · 触发评论=#${singleTriggerCommentSeq}` : '';
    const metaLines = [
      `卡片状态：${card.status} · v${card.version} · cardId=${card.id}${commentSeqMeta}（最新内容可按需运行 \`slate read --events 0\` 查看）`,
      referenceHint,
    ];
    if (existingWorktree) {
      metaLines.push(
        `当前进程目录：${workspace.workDir}；本卡已有独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}）。`,
      );
    }

    const sections: string[] = [triggerBlock, `---\n${metaLines.join('\n')}`];
    if (eventsGap) {
      sections.push(`更早动态已省略，需要时可运行 \`slate events ${binding.lastEventSeq} 50\` 补齐。`);
    }
    if (addedEvents.length > 0) {
      sections.push(
        `## 期间动态\n${addedEvents.map(ev => formatTimelineEvent(ev, cardAttachmentsById, eventsById)).join('\n')}`,
      );
    }
    return sections.join('\n\n');
  }

  const selfParticipant = findSelfParticipant(card.participants, agentId, agentName);
  const siblings = card.participants.filter(p => p !== selfParticipant);

  const projectRoot =
    workspace.projectRoot !== undefined
      ? workspace.projectRoot
      : project?.rootPath?.trim()
        ? resolveUserPath(project.rootPath)
        : null;
  const gitAvailable = Boolean(workspace.gitAvailable);

  const cardMetaLines = [
    `- 标题：${card.title}`,
    `- 状态：${card.status} | 优先级：${card.priority} | 版本：v${card.version} | ID：${card.id}`,
  ];
  if (card.tags.length > 0) cardMetaLines.push(`- 标签：${card.tags.map(t => `#${t}`).join(' ')}`);
  if (card.parent) {
    cardMetaLines.push(`- 父卡片：[${card.parent.status}] ${card.parent.title}（id=${card.parent.id}）`);
  } else if (card.parentId) {
    cardMetaLines.push(`- 父卡片：${card.parentId}`);
  }
  if (singleTriggerCommentSeq) cardMetaLines.push(`- 触发评论：#${singleTriggerCommentSeq}`);

  cardMetaLines.push(`- ${referenceHint}`);

  const sections: string[] = [triggerBlock, `---\n## 卡片信息\n${cardMetaLines.join('\n')}`];

  if (card.body.trim()) {
    sections.push(`## 任务正文\n${card.body.trim()}`);
  }

  if (card.checklist.length > 0) {
    const checklistLines = card.checklist.map(item => `- [${item.done ? 'x' : ' '}] [${item.id}] ${item.text}`);
    sections.push(`## 任务清单\n${checklistLines.join('\n')}`);
  }

  if (card.attachments && card.attachments.length > 0) {
    sections.push(`## 卡片附件\n${card.attachments.map(a => formatAttachmentBullet(a)).join('\n')}`);
  }

  if (card.outputs.length > 0) {
    sections.push(`## 已有产出\n${card.outputs.map(formatOutputBullet).join('\n')}`);
  }

  const pendingDecisions = card.decisions.filter(d => d.status === 'pending');
  if (pendingDecisions.length > 0) {
    sections.push(`## 待确认决策\n${pendingDecisions.map(formatDecisionBullet).join('\n')}`);
  }

  if (card.children.length > 0) {
    const visibleChildren = card.children.slice(0, MAX_INLINE_CHILDREN);
    const childrenHeading =
      card.children.length > visibleChildren.length
        ? `## 子卡片（共 ${card.children.length} 张，仅展示前 ${visibleChildren.length} 张；更多请运行 \`slate list --parent ${card.id}\`）`
        : '## 子卡片';
    sections.push(`${childrenHeading}\n${visibleChildren.map(formatChildBullet).join('\n')}`);
  }

  const historyEvents = card.events.filter(e => !triggerEventIds.has(e.id) && !isInitialSnapshotRedundantEvent(e));
  let visibleHistory = historyEvents;
  let eventsTruncated = Boolean(card.eventsTruncated);
  if (historyEvents.length > MAX_INITIAL_HISTORY_EVENTS) {
    visibleHistory = historyEvents.slice(-MAX_INITIAL_HISTORY_EVENTS);
    eventsTruncated = true;
  }
  if (visibleHistory.length > 0 || eventsTruncated) {
    const totalCount = card.totalEventCount ?? card.events.length;
    const historyHeading = eventsTruncated
      ? `## 最近动态（共 ${totalCount} 条，仅展示最近 ${visibleHistory.length} 条；更早历史请运行 \`slate events\`）`
      : '## 最近动态';
    const historyBody = visibleHistory.map(ev => formatTimelineEvent(ev, cardAttachmentsById, eventsById)).join('\n');
    sections.push(historyBody ? `${historyHeading}\n${historyBody}` : historyHeading);
  }

  const envLines = [
    `- 协作者：${agentName}（${driver}${agentId ? `，agentId=${agentId}` : ''}）`,
    `- 协作规范：${workspace.skillPath}（审计历史 revisions 默认省略）`,
  ];
  if (project) {
    const desc = project.description.trim();
    envLines.push(`- 所属项目：${project.name}${desc ? `（${desc}）` : ''}`);
  }
  if (workspace.branch) {
    envLines.push(`- 工作目录：${workspace.workDir}（独立 Git worktree，分支：${workspace.branch}）`);
    if (projectRoot && path.resolve(workspace.workDir) !== path.resolve(projectRoot)) {
      envLines.push(`- 项目原目录（只读参考）：${projectRoot}`);
    }
  } else if (projectRoot && path.resolve(workspace.workDir) === path.resolve(projectRoot)) {
    envLines.push(`- 工作目录：${workspace.workDir}（共享项目原目录，parallelMode=shared）`);
  } else if (projectRoot) {
    envLines.push(`- 工作目录：${workspace.workDir}（当前卡片专属隔离目录，非 Git 工作区）`);
    envLines.push(
      `- 项目原目录（只读参考，${gitAvailable ? '含 Git 仓库' : '非 Git 仓库或尚无提交'}）：${projectRoot}`,
    );
    if (existingWorktree) {
      envLines.push(`- 本卡已有独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}）`);
    } else if (gitAvailable && project?.parallelMode !== 'shared') {
      envLines.push(`- 隔离策略：parallelMode=${project?.parallelMode ?? 'auto'}（支持 \`slate worktree\`）`);
    }
  } else {
    envLines.push(`- 工作目录：${workspace.workDir}（独立沙箱目录；当前项目未绑定本地代码目录）`);
  }
  if (siblings.length > 0) {
    envLines.push(`- 同卡协作者：\n${siblings.map(s => `  ${formatSiblingBullet(s)}`).join('\n')}`);
  }
  sections.push(`## 协作环境\n${envLines.join('\n')}`);

  return sections.join('\n\n');
}
