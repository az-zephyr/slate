export const CHECKLIST_MAX_ITEMS = 100;
export const CHECKLIST_TEXT_MAX_LENGTH = 500;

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
