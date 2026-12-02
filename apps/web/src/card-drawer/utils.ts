export const CHECKLIST_MAX_ITEMS = 100;
export const CHECKLIST_TEXT_MAX_LENGTH = 500;
export const CARD_MAX_TAGS = 20;
export const TAG_MAX_LENGTH = 40;
export const CARD_TITLE_MAX_LENGTH = 200;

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
