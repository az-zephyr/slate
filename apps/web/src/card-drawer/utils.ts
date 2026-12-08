import type { AgentInfo, CardEvent, ChecklistOp } from '@slate/contracts';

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

export function formatChecklistMutationError(err: unknown, fallback: string): ChecklistMutationNotice {
  if (isVersionConflictError(err)) {
    return {
      message: '清单已被其他协作者更新，已为你刷新最新内容，请核对后再操作',
      isConflict: true,
    };
  }
  return {
    message: err instanceof Error && err.message ? err.message : fallback,
    isConflict: false,
  };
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
}): CommentRoutingHint {
  const { mentions, replyTo, effectiveDefaultAgent, hasEnabledAgent, projectId, agentById } = params;

  if (mentions.length > 0) {
    const blocked: string[] = [];
    const names: string[] = [];
    for (const id of mentions) {
      const ag = agentById.get(id);
      if (!isAgentEligibleForProject(ag, projectId)) blocked.push(ag ? ag.name : id.slice(0, 6));
      else if (ag && !names.includes(ag.name)) names.push(ag.name);
    }
    if (blocked.length > 0) {
      return { text: `${blocked.join('、')} 已暂停或不可用，请先移除再发表`, blockedByDisabledMention: true };
    }
    return { text: `将唤醒 ${names.join('、')}`, blockedByDisabledMention: false };
  }

  if (replyTo?.actorKind === 'agent') {
    const eligible = isAgentEligibleForProject(agentById.get(replyTo.actorId), projectId);
    return {
      text: eligible ? `将回复 ${replyTo.actorName}` : `仅记录评论（${replyTo.actorName} 已暂停）`,
      blockedByDisabledMention: false,
    };
  }

  if (effectiveDefaultAgent) {
    return { text: `默认唤醒 ${effectiveDefaultAgent.name}`, blockedByDisabledMention: false };
  }

  return {
    text: hasEnabledAgent ? '输入 @ 可指派 Agent' : '暂无启用中的 Agent，评论将仅作记录',
    blockedByDisabledMention: false,
  };
}
