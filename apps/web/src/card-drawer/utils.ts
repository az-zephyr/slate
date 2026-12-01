/**
 * Format an ISO timestamp for compact display in card drawer timelines,
 * decisions, and comments (HH:MM on the current day, M/D HH:MM otherwise).
 */
export function formatEventTime(isoStr: string): string {
  const d = new Date(isoStr);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}
