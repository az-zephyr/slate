const MAX_READ_CHILDREN = 20;
const STRIPPED_EVENT_DATA_KEYS = new Set(['mentions', 'targetActorIds', 'routingReason']);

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

export function compactCardListResponse(cards, { limit, offset }) {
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

export function compactReadCard(card, { withRevisions = false } = {}) {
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
      agentId: p.agentId,
      agentName: p.agentName,
      driver: p.driver,
      processing: Boolean(p.processing),
      ...(!p.processing && p.lastOutcome && p.lastOutcome !== 'completed' ? { lastOutcome: p.lastOutcome } : {}),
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

export function compactEventsPage(page, { cardScoped }) {
  if (!page || typeof page !== 'object' || !Array.isArray(page.events)) return page;
  return {
    events: page.events.map(ev => compactEventItem(ev, { includeCardId: !cardScoped })),
    nextCursor: page.nextCursor,
    hasMore: Boolean(page.hasMore),
  };
}

export function compactCardMutation(card) {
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

export function compactOutputMutation(res) {
  if (!res || typeof res !== 'object' || Array.isArray(res)) {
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
  if (res.output && typeof res.output === 'object') {
    return {
      output: res.output,
      ...(card ? { card } : {}),
    };
  }
  if (res.removedOutput && typeof res.removedOutput === 'object') {
    return {
      ok: true,
      removedOutput: res.removedOutput,
      ...(card ? { card } : {}),
    };
  }
  return res;
}
