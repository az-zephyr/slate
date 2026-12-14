import type { CardEvent } from '@slate/contracts';

const COMMENTS_PAGE_SIZE = 20;
export const REPLY_PREVIEW_SIZE = 2;
export const COMMENT_COLLAPSE_THRESHOLD_PX = 280;

function getCommentReplyToId(ev: CardEvent): string | null {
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

interface CommentThread {
  root: CardEvent;
  replies: { event: CardEvent; target: CardEvent | null }[];
  lastActivityIndex: number;
}

// Events arrive in server order. Order top-level threads newest-first by latest
// activity while keeping replies inside each thread chronological.
export function getCommentThreads(
  comments: readonly CardEvent[],
  showAll: boolean,
  expandedIds: ReadonlySet<string>,
  replyingToId: string | null,
) {
  const byId = new Map<string, { event: CardEvent; thread: CommentThread }>();
  const threads: CommentThread[] = [];
  const visible = new Set<CommentThread>();
  for (const [index, event] of comments.entries()) {
    const parentId = getCommentReplyToId(event);
    const parent = parentId ? byId.get(parentId) : undefined;
    const thread = parent?.thread ?? { root: event, replies: [], lastActivityIndex: index };
    if (parent) {
      const target = parent.event === thread.root ? null : parent.event;
      thread.replies.push({ event, target });
      thread.lastActivityIndex = index;
    } else {
      threads.push(thread);
    }
    byId.set(event.id, { event, thread });
    // Page by recent activity, keeping old roots together with new replies.
    if (
      showAll ||
      index >= comments.length - COMMENTS_PAGE_SIZE ||
      event.id === replyingToId ||
      expandedIds.has(thread.root.id)
    ) {
      visible.add(thread);
    }
  }

  const visibleThreads = threads
    .filter(thread => visible.has(thread))
    .sort((a, b) => b.lastActivityIndex - a.lastActivityIndex)
    .map(({ root, replies }) => {
      const preview = replies.slice(-REPLY_PREVIEW_SIZE);
      const editingEarlierReply = replies.slice(0, -REPLY_PREVIEW_SIZE).some(row => row.event.id === replyingToId);
      const expanded = expandedIds.has(root.id) || editingEarlierReply;
      return {
        root,
        replies: expanded ? replies : preview,
        replyCount: replies.length,
        expanded,
        editingEarlierReply,
      };
    });
  return { visibleThreads, hiddenCount: threads.length - visibleThreads.length };
}
