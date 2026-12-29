export type DiffLineKind = 'hunk' | 'add' | 'del' | 'context' | 'meta';

export interface ParsedDiffLine {
  key: string;
  kind: DiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const SKIP_PREFIXES = [
  'diff --git ',
  'index ',
  '--- ',
  '+++ ',
  'old mode ',
  'new mode ',
  'new file mode ',
  'deleted file mode ',
  'similarity index ',
  'rename from ',
  'rename to ',
];

export function parseUnifiedDiff(diffText: string): ParsedDiffLine[] {
  if (!diffText) return [];
  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.at(-1) === '') rawLines.pop();

  const parsed: ParsedDiffLine[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let seq = 0;

  for (const line of rawLines) {
    const match = HUNK_HEADER_RE.exec(line);
    if (match) {
      inHunk = true;
      oldLine = Number.parseInt(match[1] ?? '0', 10);
      newLine = Number.parseInt(match[2] ?? '0', 10);
      parsed.push({ key: `h-${++seq}`, kind: 'hunk', oldLine: null, newLine: null, text: line });
      continue;
    }
    if (!inHunk) {
      if (SKIP_PREFIXES.some(prefix => line.startsWith(prefix))) continue;
      parsed.push({ key: `m-${++seq}`, kind: 'meta', oldLine: null, newLine: null, text: line });
      continue;
    }
    if (line.startsWith('+')) {
      const n = newLine++;
      parsed.push({ key: `a-${n}-${++seq}`, kind: 'add', oldLine: null, newLine: n, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      const o = oldLine++;
      parsed.push({ key: `d-${o}-${++seq}`, kind: 'del', oldLine: o, newLine: null, text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      parsed.push({ key: `m-${++seq}`, kind: 'meta', oldLine: null, newLine: null, text: line });
    } else {
      const o = oldLine++;
      const n = newLine++;
      parsed.push({
        key: `c-${o}-${n}-${++seq}`,
        kind: 'context',
        oldLine: o,
        newLine: n,
        text: line.startsWith(' ') ? line.slice(1) : line,
      });
    }
  }
  return parsed;
}

export function splitGitFilePath(filePath: string): { dir: string; name: string } {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? { dir: '', name: filePath } : { dir: filePath.slice(0, idx), name: filePath.slice(idx + 1) };
}

export function formatGitFileMentionSnippet(filePath: string): string {
  const clean = filePath.trim();
  return clean ? `\`${clean}\`` : '';
}

export function appendCommentSnippet(existingText: string, snippet: string): string {
  const clean = snippet.trim();
  if (!clean) return existingText;
  if (!existingText.trim()) return `${clean} `;
  return `${existingText}${/\s$/.test(existingText) ? '' : ' '}${clean} `;
}

export function summarizeGitLineStats(files: ReadonlyArray<{ additions: number | null; deletions: number | null }>): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    if (file.additions !== null) additions += file.additions;
    if (file.deletions !== null) deletions += file.deletions;
  }
  return { additions, deletions };
}
