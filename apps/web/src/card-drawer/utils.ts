import type { AgentInfo, CardEvent, CardParticipant } from '@slate/contracts';

export const CHECKLIST_MAX_ITEMS = 100;
export const CHECKLIST_TEXT_MAX_LENGTH = 500;
export const CARD_MAX_TAGS = 20;
export const TAG_MAX_LENGTH = 40;
export const CARD_TITLE_MAX_LENGTH = 200;
export const CARD_BODY_MAX_LENGTH = 50000;

export type CardTitleSavePlan =
  | { action: 'noop' }
  | { action: 'save'; title: string }
  | { action: 'error'; message: string };

export function planCardTitleSave(draft: string, currentTitle: string): CardTitleSavePlan {
  const title = draft.trim();
  if (!title || title === currentTitle) return { action: 'noop' };
  if (title.length > CARD_TITLE_MAX_LENGTH) {
    return { action: 'error', message: `卡片标题最多 ${CARD_TITLE_MAX_LENGTH} 字` };
  }
  return { action: 'save', title };
}

export type CardBodySavePlan =
  | { action: 'noop' }
  | { action: 'save'; body: string }
  | { action: 'error'; message: string };

export function planCardBodySave(draft: string, currentBody: string): CardBodySavePlan {
  if (draft === currentBody) return { action: 'noop' };
  if (draft.trim().length > CARD_BODY_MAX_LENGTH) {
    return { action: 'error', message: `任务正文最多 ${CARD_BODY_MAX_LENGTH} 字` };
  }
  return { action: 'save', body: draft };
}

export type TagValidationResult =
  | { ok: true; tag: string; nextTags: string[] }
  | { ok: false; reason: 'empty' | 'duplicate' | 'max_items' | 'max_length'; message?: string };

export function validateNewTag(rawTag: string, existingTags: readonly string[]): TagValidationResult {
  const tag = rawTag.trim();
  if (!tag) return { ok: false, reason: 'empty' };
  if (tag.length > TAG_MAX_LENGTH) {
    return { ok: false, reason: 'max_length', message: `标签最多 ${TAG_MAX_LENGTH} 个字符` };
  }
  if (existingTags.includes(tag)) {
    return { ok: false, reason: 'duplicate', message: `标签「${tag}」已存在` };
  }
  if (existingTags.length >= CARD_MAX_TAGS) {
    return {
      ok: false,
      reason: 'max_items',
      message: `标签最多支持 ${CARD_MAX_TAGS} 个，请先移除不需要的标签`,
    };
  }
  return { ok: true, tag, nextTags: [...existingTags, tag] };
}

export type ChildCardTitleValidationResult =
  | { ok: true; title: string }
  | { ok: false; reason: 'empty' | 'max_length'; message?: string };

export function validateChildCardTitle(rawTitle: string): ChildCardTitleValidationResult {
  const title = rawTitle.trim();
  if (!title) return { ok: false, reason: 'empty' };
  if (title.length > CARD_TITLE_MAX_LENGTH) {
    return { ok: false, reason: 'max_length', message: `子卡片标题最多 ${CARD_TITLE_MAX_LENGTH} 字` };
  }
  return { ok: true, title };
}

let checklistFallbackSeq = 0;

/**
 * Generate a collision-resistant checklist item ID (`<= 64` chars) that never
 * duplicates any existing ID on the card, even across rapid same-millisecond adds.
 */
export function createChecklistItemId(existingIds: Iterable<string> = [], randomUuid?: () => string): string {
  const taken = new Set(existingIds);
  const uuidSource =
    randomUuid ?? (typeof globalThis.crypto?.randomUUID === 'function' ? () => globalThis.crypto.randomUUID() : null);

  if (uuidSource) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const compact = uuidSource().replace(/-/g, '').slice(0, 12);
      if (!compact) continue;
      const candidate = `chk-${compact}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  for (;;) {
    checklistFallbackSeq += 1;
    const candidate = `chk-${Date.now().toString(36)}-${checklistFallbackSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Format an ISO timestamp for compact display in card drawer timelines,
 * decisions, and comments (HH:MM on the current day, M/D HH:MM otherwise).
 */
export function formatEventTime(isoStr: string): string {
  const d = new Date(isoStr);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function isAgentEligibleForProject(agent: AgentInfo | null | undefined, projectId: string): boolean {
  if (!agent?.enabled) return false;
  return !agent.projectId || agent.projectId === projectId;
}

/**
 * Filter project agents eligible for `@` mention autocomplete (enabled only,
 * aligned with server-side `resolveMentionAgents`).
 */
export function filterMentionCandidates(projectAgents: readonly AgentInfo[], query: string | null): AgentInfo[] {
  if (query === null) return [];
  const q = query.toLowerCase();
  return projectAgents.filter(
    a => a.enabled && (a.name.toLowerCase().includes(q) || a.driver.toLowerCase().includes(q)),
  );
}

/**
 * Resolve the effective enabled default agent for a card, matching server-side
 * `getEffectiveCardDefaultAgent` (enabled card default > enabled project default).
 */
export function getEffectiveDefaultAgent(
  cardDefaultAgent: AgentInfo | null,
  projectDefaultAgent: AgentInfo | null,
  projectId: string,
): AgentInfo | null {
  if (isAgentEligibleForProject(cardDefaultAgent, projectId)) return cardDefaultAgent;
  if (isAgentEligibleForProject(projectDefaultAgent, projectId)) return projectDefaultAgent;
  return null;
}

export interface CommentRoutingHint {
  text: string;
  blockedByDisabledMention: boolean;
}

/**
 * Compute the comment composer wake/routing hint in lockstep with server-side
 * `addComment` routing rules so disabled or cross-project agents are never
 * advertised as wake targets.
 */
export function getCommentRoutingHint(params: {
  mentions: readonly string[];
  replyTo: Pick<CardEvent, 'actorKind' | 'actorId' | 'actorName'> | null;
  cardDefaultAgent: AgentInfo | null;
  defaultAgent: AgentInfo | null;
  participants: readonly Pick<CardParticipant, 'agentId' | 'agentName'>[];
  projectId: string;
  projectAgents: readonly AgentInfo[];
  agentById: ReadonlyMap<string, AgentInfo>;
}): CommentRoutingHint {
  const { mentions, replyTo, cardDefaultAgent, defaultAgent, participants, projectId, projectAgents, agentById } =
    params;

  const replyAgent = replyTo?.actorKind === 'agent' ? (agentById.get(replyTo.actorId) ?? null) : null;
  const replyAgentEligible = replyTo?.actorKind === 'agent' && isAgentEligibleForProject(replyAgent, projectId);

  if (mentions.length > 0) {
    const blockedNames: string[] = [];
    const wakeNames: string[] = [];
    const wakeIds = new Set<string>();

    for (const id of mentions) {
      const ag = agentById.get(id);
      if (!ag || !isAgentEligibleForProject(ag, projectId)) {
        blockedNames.push(ag ? ag.name : id.slice(0, 6));
      } else if (!wakeIds.has(ag.id)) {
        wakeIds.add(ag.id);
        wakeNames.push(ag.name);
      }
    }

    if (blockedNames.length > 0) {
      return {
        text: `${blockedNames.join('、')} 已暂停或不可用，请先移除再发表`,
        blockedByDisabledMention: true,
      };
    }

    if (replyAgentEligible && replyAgent && !wakeIds.has(replyAgent.id)) {
      wakeNames.push(replyAgent.name);
    }

    return { text: `将唤醒 ${wakeNames.join('、')}`, blockedByDisabledMention: false };
  }

  if (replyTo && replyTo.actorKind === 'agent') {
    if (replyAgentEligible) {
      return { text: `将唤醒 ${replyTo.actorName}`, blockedByDisabledMention: false };
    }
    return { text: `仅记录评论（${replyTo.actorName} 已暂停）`, blockedByDisabledMention: false };
  }

  if (isAgentEligibleForProject(cardDefaultAgent, projectId) && cardDefaultAgent) {
    return { text: `默认唤醒 ${cardDefaultAgent.name}`, blockedByDisabledMention: false };
  }

  const enabledParticipants = participants.filter(p => isAgentEligibleForProject(agentById.get(p.agentId), projectId));
  if (enabledParticipants.length === 1) {
    return { text: `默认唤醒 ${enabledParticipants[0]!.agentName}`, blockedByDisabledMention: false };
  }

  if (isAgentEligibleForProject(defaultAgent, projectId) && defaultAgent) {
    return { text: `默认唤醒 ${defaultAgent.name}`, blockedByDisabledMention: false };
  }

  if (projectAgents.some(a => a.enabled)) {
    return { text: '输入 @ 可指定 Agent', blockedByDisabledMention: false };
  }
  return { text: '暂无启用中的 Agent，评论将仅作记录', blockedByDisabledMention: false };
}
