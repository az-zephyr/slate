import type { CardEvent, EventTargetResponse } from '@slate/contracts';

export const COMMENTS_PAGE_SIZE = 20;
export const COMMENT_COLLAPSE_THRESHOLD_PX = 280;
export const COMMENT_COLLAPSE_PREVIEW_PX = 220;

export function getCommentReplyToId(ev: CardEvent): string | null {
  const raw = ev.data.replyTo;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Default-expanded comment IDs:
 * - Always expand the latest comment.
 * - If the latest comment is from a human, also expand the immediately preceding
 *   agent comment so the most recent Q&A round remains readable.
 */
export function getDefaultExpandedCommentIds(comments: readonly CardEvent[]): Set<string> {
  const expanded = new Set<string>();
  const last = comments[comments.length - 1];
  if (!last) return expanded;
  expanded.add(last.id);

  if (last.actorKind === 'human') {
    for (let i = comments.length - 2; i >= 0; i -= 1) {
      const prev = comments[i];
      if (prev?.actorKind === 'agent') {
        expanded.add(prev.id);
        break;
      }
    }
  }
  return expanded;
}

export function sliceVisibleComments(
  comments: readonly CardEvent[],
  showAll: boolean,
  pageSize = COMMENTS_PAGE_SIZE,
): { visibleComments: CardEvent[]; hiddenCount: number } {
  if (showAll || comments.length <= pageSize) {
    return { visibleComments: [...comments], hiddenCount: 0 };
  }
  const hiddenCount = comments.length - pageSize;
  return {
    visibleComments: comments.slice(hiddenCount),
    hiddenCount,
  };
}

export interface CommentResponseBadge {
  response: EventTargetResponse;
  kind: 'status' | 'updated';
}

/**
 * Simplify response pills on a comment:
 * - Hide `responded` when a subsequent comment from the same agent already appears
 *   in the feed (avoids redundant green badges).
 * - Downgrade `responded` to `updated` when the agent updated the card without
 *   posting a follow-up comment.
 */
export function getVisibleCommentResponses(
  comments: readonly CardEvent[],
  commentIndex: number,
): CommentResponseBadge[] {
  const ev = comments[commentIndex];
  if (!ev?.responses || ev.responses.length === 0) return [];

  const result: CommentResponseBadge[] = [];
  for (const r of ev.responses) {
    if (r.status === 'responded') {
      const hasFollowUpComment = comments.slice(commentIndex + 1).some(next => {
        if (next.actorKind !== 'agent' || next.actorId !== r.agentId) return false;
        const nextReplyTo = getCommentReplyToId(next);
        return !nextReplyTo || nextReplyTo === ev.id;
      });
      if (hasFollowUpComment) continue;
      result.push({ response: r, kind: 'updated' });
      continue;
    }
    result.push({ response: r, kind: 'status' });
  }
  return result;
}

/**
 * Build a compact plain-text single-line excerpt for reply quote bars.
 */
export function formatCommentExcerpt(ev: CardEvent, attachmentFallback: string, maxLen = 84): string {
  const raw = typeof ev.data.text === 'string' ? ev.data.text : '';
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return (ev.attachments?.length ?? 0) > 0 ? attachmentFallback : '';
  }
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}
