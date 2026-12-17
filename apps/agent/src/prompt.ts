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
  identity: { agentId?: string; agentName: string },
): { workDir: string; branch: string } | null {
  if (workspace.branch) return null;
  const self = findSelfParticipant(participants, identity.agentId, identity.agentName);
  if (!self?.branch || !isExistingDir(self.workDir)) return null;
  return { workDir: self.workDir, branch: self.branch };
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
    const head = text || (attLines.length > 0 ? '发送了以下附件：' : '发表了评论');
    const quoteLines = formatReplyQuoteLines(ev, eventsById, indent);
    return [head, ...quoteLines, ...attLines].join('\n');
  }

  if (ev.type === 'card_clarify_requested') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const base =
      '当前处于正式执行前的「任务梳理」阶段（尚未进入实现）。请只读了解项目现状，将这张卡片整理成精炼、可执行的任务说明；若有需要用户拍板的关键取舍，通过 `slate ask` 提出（保持当前状态，待用户确认后再开始执行）。';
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
    if (lines.length === 1) lines.push('- 已确认，请继续推进。');
    return lines.join('\n');
  }

  if (ev.type === 'status_changed') {
    const note = typeof ev.data.note === 'string' ? ev.data.note.trim() : '';
    const toStatus = typeof ev.data.toStatus === 'string' ? ev.data.toStatus : card.status;
    if (toStatus === 'doing') {
      const base = '用户已将此任务移入「进行中」并指派给你开始执行';
      return note ? `${base}：${note}` : `${base}。`;
    }
    return `用户将卡片状态调整为 ${toStatus}${note ? `：${note}` : '。'}`;
  }

  if (ev.type === 'card_created') {
    return '用户新建了任务卡片并指派给你开始执行。';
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
  return [`连续发来 ${triggerEvents.length} 条消息，请一并处理：`, '', ...items].join('\n');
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

  if (ev.type === 'agent_stop_requested') {
    const target = typeof ev.data.agentName === 'string' ? ev.data.agentName : 'Agent';
    return `- ${actor} 请求停止 ${target}`;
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
  const summary = o.summary ? ` — ${o.summary}` : '';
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
  const details: string[] = [p.driver, p.state];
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
  const existingWorktree = findExistingParticipantWorktree(card.participants, workspace, { agentId, agentName });
  const cardAttachmentsById = new Map((card.attachments ?? []).map(a => [a.id, a]));
  const eventsById = new Map<string, CardEvent>();
  for (const ev of triggerEvents) eventsById.set(ev.id, ev);
  for (const ev of card.events) eventsById.set(ev.id, ev);
  const triggerBlock = formatTriggerSection(card, triggerEvents, eventsById);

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
      `卡片状态：${card.status} · v${card.version} · cardId=${card.id}${commentSeqMeta}（需核对最新内容可运行 \`slate read --events 0\`）`,
    ];
    if (existingWorktree) {
      metaLines.push(
        `你此前已为本卡创建过独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}），如需继续改代码请直接在该目录中操作。`,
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
  if (card.parentId) cardMetaLines.push(`- 父卡片：${card.parentId}`);
  if (card.defaultAgentId) cardMetaLines.push(`- 默认负责 Agent：${card.defaultAgentId}`);
  if (singleTriggerCommentSeq) cardMetaLines.push(`- 触发评论：#${singleTriggerCommentSeq}`);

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

  const historyEvents = card.events.filter(e => !triggerEventIds.has(e.id));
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
    `- 协作者：${agentName}（${driver}）`,
    `- 协作规范：${workspace.skillPath}（通过 PATH 上的 \`slate\` CLI 读写卡片；审计历史 revisions 默认省略）`,
    `- 工作目录：${workspace.workDir}${workspace.branch ? `（Git 分支：${workspace.branch}）` : ''}`,
  ];
  if (projectRoot && path.resolve(workspace.workDir) !== path.resolve(projectRoot)) {
    envLines.push(`- 项目原目录（只读查阅/参考）：${projectRoot}`);
  }
  if (existingWorktree) {
    envLines.push(
      `- 你此前已为本卡创建过独立 Git worktree：${existingWorktree.workDir}（分支：${existingWorktree.branch}），如需继续改代码请直接在该目录中操作。`,
    );
  } else if (gitAvailable && !workspace.branch && project?.parallelMode !== 'shared') {
    envLines.push(
      '- 非改代码任务请直接只读查阅项目目录并在专属目录完成；如需修改代码仓库并跑测试，可运行 slate worktree 申请独立 Git 分支与隔离目录。',
    );
  }
  if (siblings.length > 0) {
    envLines.push(
      `- 同卡协作者（仅只读查看对方目录/分支，勿直接修改对方工作区）：\n${siblings.map(s => `  ${formatSiblingBullet(s)}`).join('\n')}`,
    );
  }
  sections.push(`## 协作环境\n${envLines.join('\n')}`);

  return sections.join('\n\n');
}
