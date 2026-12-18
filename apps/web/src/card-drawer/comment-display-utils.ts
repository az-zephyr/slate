import type { CardEvent } from '@slate/contracts';

const COMMENTS_PAGE_SIZE = 20;
export const REPLY_PREVIEW_SIZE = 2;
export const COMMENT_COLLAPSE_THRESHOLD_PX = 180;

function getCommentReplyToId(ev: CardEvent): string | null {
  const raw = ev.data.replyTo;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

interface CommentThread {
  root: CardEvent;
  replies: { event: CardEvent; target: CardEvent | null }[];
  lastActivityIndex: number;
}

// Events arrive in server order. Order top-level threads newest-first by latest
// activity and order replies inside each thread newest-first so collapsed
// previews show the latest two replies and expanding reveals older ones below.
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
      const orderedReplies = [...replies].reverse();
      const preview = orderedReplies.slice(0, REPLY_PREVIEW_SIZE);
      const editingEarlierReply = orderedReplies.slice(REPLY_PREVIEW_SIZE).some(row => row.event.id === replyingToId);
      const expanded = expandedIds.has(root.id) || editingEarlierReply;
      return {
        root,
        replies: expanded ? orderedReplies : preview,
        replyCount: orderedReplies.length,
        expanded,
        editingEarlierReply,
      };
    });
  return { visibleThreads, hiddenCount: threads.length - visibleThreads.length };
}

export function normalizeQuoteSelection(selectedText: string): string {
  return selectedText
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/\n{3,}/g, '\n\n');
}

export function formatQuotedCommentText(selectedText: string, bodyText = ''): string {
  const normalized = normalizeQuoteSelection(selectedText);
  const trimmedBody = bodyText.trim();
  if (!normalized) return trimmedBody;

  const quoteBlock = normalized
    .split('\n')
    .map(line => (line.trim() ? `> ${line}` : '>'))
    .join('\n');

  if (!trimmedBody) return quoteBlock;
  return `${quoteBlock}\n\n${trimmedBody}`;
}
