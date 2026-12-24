import {
  type AgentInfo,
  CARD_MAX_PARTICIPANTS,
  type CardEvent,
  type ChecklistOp,
  COMMENT_MAX_MENTIONS,
} from '@slate/contracts';

export type PatchCardFn = (
  body: Record<string, unknown>,
  options?: {
    onError?: (message: string, err: unknown) => void;
    refreshOnConflict?: boolean;
  },
) => Promise<boolean>;

/**
 * Format an ISO timestamp for compact display in card drawer timelines,
 * decisions, and comments (HH:MM on the current day, M/D HH:MM otherwise).
 */
export function formatEventTime(isoStr: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const d = new Date(isoStr);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return time;
  if (locale === 'en') {
    const date = d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
    return `${date} ${time}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function isAgentEligibleForProject(agent: AgentInfo | null | undefined, projectId: string): boolean {
  if (!agent?.enabled) return false;
  return !agent.projectId || agent.projectId === projectId;
}

export function filterEligibleAgentsForProject(
  agents: readonly AgentInfo[],
  projectId: string | null | undefined,
): AgentInfo[] {
  return projectId ? agents.filter(a => isAgentEligibleForProject(a, projectId)) : agents.filter(a => a.enabled);
}

export interface ChecklistMutationNotice {
  message: string;
  isConflict: boolean;
}

export function buildChecklistOpPatch(
  expectedVersion: number,
  op: ChecklistOp,
): { expectedVersion: number; checklistOps: [ChecklistOp] } {
  return { expectedVersion, checklistOps: [op] };
}

export function isVersionConflictError(err: unknown): boolean {
  return err instanceof Error && 'status' in err && (err as { status?: unknown }).status === 409;
}

export function formatChecklistMutationError(
  err: unknown,
  fallback: string,
  locale: 'zh-CN' | 'en' = 'zh-CN',
): ChecklistMutationNotice {
  if (isVersionConflictError(err)) {
    return {
      message:
        locale === 'en'
          ? 'The checklist was updated by another collaborator. Refreshed to the latest version—please review and retry.'
          : '清单已被其他协作者更新，已为你刷新最新内容，请核对后再操作',
      isConflict: true,
    };
  }
  return {
    message: err instanceof Error && err.message ? err.message : fallback,
    isConflict: false,
  };
}

const ALL_MENTION_KEYWORDS = ['all', 'everyone', '所有人', '全部', '全员'] as const;

export type MentionOption = { kind: 'all'; agents: AgentInfo[] } | { kind: 'agent'; agent: AgentInfo };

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
 * Select enabled project agents targeted by `@All`, respecting both the
 * per-comment mention cap and the single-card participant limit (keeping
 * already-joined participants first, then preferring online agents).
 */
export function getAllMentionTargets(
  projectAgents: readonly AgentInfo[],
  maxMentions = COMMENT_MAX_MENTIONS,
  participantIds?: readonly string[],
): AgentInfo[] {
  const enabled = projectAgents.filter(a => a.enabled);
  const existingSet = new Set(participantIds ?? []);
  if (existingSet.size === 0) {
    if (enabled.length <= maxMentions) return enabled;
    return [...enabled.filter(a => a.online), ...enabled.filter(a => !a.online)].slice(0, maxMentions);
  }
  const joinedEnabled = enabled.filter(a => existingSet.has(a.id));
  const newEnabled = enabled.filter(a => !existingSet.has(a.id));
  const remainingSlots = Math.max(0, CARD_MAX_PARTICIPANTS - existingSet.size);
  const pickedNew =
    newEnabled.length <= remainingSlots
      ? newEnabled
      : [...newEnabled.filter(a => a.online), ...newEnabled.filter(a => !a.online)].slice(0, remainingSlots);
  return [...joinedEnabled, ...pickedNew].slice(0, maxMentions);
}

/**
 * Whether the `@All` option should appear for the current `@` query.
 * Only shown when at least 2 enabled agents exist in the project.
 */
export function matchesAllMentionQuery(query: string | null, enabledCount: number): boolean {
  if (query === null || enabledCount < 2) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return ALL_MENTION_KEYWORDS.some(keyword => keyword.includes(q));
}

/**
 * Build the `@` mention popover option list, placing `@All` at the top when
 * multiple enabled agents exist and the query matches.
 */
export function buildMentionOptions(
  projectAgents: readonly AgentInfo[],
  query: string | null,
  maxMentions = COMMENT_MAX_MENTIONS,
  participantIds?: readonly string[],
): MentionOption[] {
  if (query === null) return [];
  const options: MentionOption[] = [];
  const allTargets = getAllMentionTargets(projectAgents, maxMentions, participantIds);
  if (matchesAllMentionQuery(query, allTargets.length)) {
    options.push({ kind: 'all', agents: allTargets });
  }
  for (const agent of filterMentionCandidates(projectAgents, query)) {
    options.push({ kind: 'agent', agent });
  }
  return options;
}

/**
 * Merge newly selected mention IDs into the current selection without
 * duplicates, respecting the maximum mention count.
 */
export function mergeMentionIds(
  currentIds: readonly string[],
  addedIds: readonly string[],
  maxMentions = COMMENT_MAX_MENTIONS,
): string[] {
  const next = [...currentIds];
  for (const id of addedIds) {
    if (next.length >= maxMentions) break;
    if (!next.includes(id)) next.push(id);
  }
  return next;
}

/**
 * Check whether an agent is currently processing the given card (ignoring
 * concurrent work on other cards).
 */
export function isAgentBusyOnCard(agent: Pick<AgentInfo, 'activeCards'>, cardId: string): boolean {
  return agent.activeCards.some(c => c.cardId === cardId);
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
 * Compute a concise comment composer wake hint based on explicit mentions,
 * reply target, or the card's effective default agent.
 */
export function getCommentRoutingHint(params: {
  mentions: readonly string[];
  replyTo: Pick<CardEvent, 'actorKind' | 'actorId' | 'actorName'> | null;
  effectiveDefaultAgent: AgentInfo | null;
  hasEnabledAgent: boolean;
  projectId: string;
  agentById: ReadonlyMap<string, AgentInfo>;
  locale?: 'zh-CN' | 'en';
}): CommentRoutingHint {
  const { mentions, replyTo, effectiveDefaultAgent, hasEnabledAgent, projectId, agentById, locale = 'zh-CN' } = params;
  const isEn = locale === 'en';
  const sep = isEn ? ', ' : '、';

  if (mentions.length > 0) {
    const blocked: string[] = [];
    const names: string[] = [];
    for (const id of mentions) {
      const ag = agentById.get(id);
      if (!isAgentEligibleForProject(ag, projectId)) blocked.push(ag ? ag.name : id.slice(0, 6));
      else if (ag && !names.includes(ag.name)) names.push(ag.name);
    }
    if (blocked.length > 0) {
      return {
        text: isEn
          ? `${blocked.join(sep)} paused or unavailable — remove before posting`
          : `${blocked.join(sep)} 已暂停或不可用，请先移除再发表`,
        blockedByDisabledMention: true,
      };
    }
    return {
      text: isEn ? `Will wake ${names.join(sep)}` : `将唤醒 ${names.join(sep)}`,
      blockedByDisabledMention: false,
    };
  }

  if (replyTo?.actorKind === 'agent') {
    const eligible = isAgentEligibleForProject(agentById.get(replyTo.actorId), projectId);
    return {
      text: eligible
        ? isEn
          ? `Replying to ${replyTo.actorName}`
          : `将回复 ${replyTo.actorName}`
        : isEn
          ? `Comment only (${replyTo.actorName} paused)`
          : `仅记录评论（${replyTo.actorName} 已暂停）`,
      blockedByDisabledMention: false,
    };
  }

  if (effectiveDefaultAgent) {
    return {
      text: isEn ? `Default wake: ${effectiveDefaultAgent.name}` : `默认唤醒 ${effectiveDefaultAgent.name}`,
      blockedByDisabledMention: false,
    };
  }

  return {
    text: hasEnabledAgent
      ? isEn
        ? 'Type @ to assign an agent'
        : '输入 @ 可指派 Agent'
      : isEn
        ? 'No enabled agents; comment will be recorded only'
        : '暂无启用中的 Agent，评论将仅作记录',
    blockedByDisabledMention: false,
  };
}
