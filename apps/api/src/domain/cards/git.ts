import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type {
  CardGitDiffQuery,
  CardGitFile,
  CardGitFileDiff,
  CardGitFileStatus,
  CardGitSummary,
} from '@slate/contracts';
import type { Pool } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { execGit } from './workspace-cleanup.js';

const MAX_UNTRACKED_FILES = 50;
const MAX_DIFF_BYTES = 200 * 1024;
const MAX_DIFF_LINES = 2000;
const BASE_DIFF_ARGS = ['-c', 'core.quotePath=false', 'diff', '-U3', '-M', '--no-ext-diff', '--no-color'];

async function tryGit(args: string[]): Promise<string | null> {
  try {
    return await execGit(args);
  } catch {
    return null;
  }
}

function resolveUserPath(rawPath: string): string {
  const p = rawPath.trim();
  if (p === '~') return homedir();
  return p.startsWith('~/') || p.startsWith('~\\') ? path.resolve(homedir(), p.slice(2)) : path.resolve(p);
}

function isPathInsideRoot(root: string, target: string): boolean {
  const cmpRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const cmpTarget = process.platform === 'win32' ? target.toLowerCase() : target;
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  return cmpTarget === cmpRoot || cmpTarget.startsWith(prefix);
}

export function normalizeGitRelativePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const unified = rawPath.replace(/\\/g, '/').trim();
  if (!unified || unified.startsWith('/') || /^[A-Za-z]:\//.test(unified)) return null;
  const normalized = path.posix.normalize(unified);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized;
}

function mapStatus(code: string): Exclude<CardGitFileStatus, '?'> {
  const first = code[0]?.toUpperCase();
  if (first === 'A') return 'A';
  if (first === 'D') return 'D';
  if (first === 'R' || first === 'C') return 'R';
  return 'M';
}

export function parseGitDiffFilesZ(nameStatusOut: string, numstatOut: string): CardGitFile[] {
  const statsByPath = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  if (numstatOut) {
    const tokens = numstatOut.split('\0');
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i++];
      if (!token) continue;
      const t1 = token.indexOf('\t');
      const t2 = t1 === -1 ? -1 : token.indexOf('\t', t1 + 1);
      if (t1 === -1 || t2 === -1) continue;
      const addRaw = token.slice(0, t1);
      const delRaw = token.slice(t1 + 1, t2);
      const rest = token.slice(t2 + 1);
      const binary = addRaw === '-' || delRaw === '-';
      const stats = {
        additions: binary ? 0 : Number.parseInt(addRaw, 10) || 0,
        deletions: binary ? 0 : Number.parseInt(delRaw, 10) || 0,
        binary,
      };
      if (rest.length === 0) {
        i += 1;
        const newPath = tokens[i++];
        if (newPath) statsByPath.set(newPath, stats);
      } else {
        statsByPath.set(rest, stats);
      }
    }
  }

  if (!nameStatusOut) return [];
  const tokens = nameStatusOut.split('\0');
  const files: CardGitFile[] = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) continue;
    const isRename = code[0] === 'R' || code[0] === 'C';
    const oldPath = isRename ? tokens[i++] : undefined;
    const filePath = tokens[i++];
    if (!filePath) continue;
    const stats = statsByPath.get(filePath);
    files.push({
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status: mapStatus(code),
      additions: stats?.additions ?? 0,
      deletions: stats?.deletions ?? 0,
      binary: stats?.binary ?? false,
    });
  }
  return files;
}

export function parseUntrackedFilesZ(
  output: string,
  existingPaths: ReadonlySet<string>,
  limit = MAX_UNTRACKED_FILES,
): { files: CardGitFile[]; total: number; truncated: boolean } {
  if (!output) return { files: [], total: 0, truncated: false };
  const files: CardGitFile[] = [];
  let total = 0;
  for (const filePath of output.split('\0')) {
    if (!filePath || existingPaths.has(filePath)) continue;
    total += 1;
    if (files.length < limit) {
      files.push({ path: filePath, status: '?', additions: null, deletions: null, binary: false });
    }
  }
  return { files, total, truncated: total > files.length };
}

function finalizeDiff(filePath: string, rawDiff: string, overflow: boolean): CardGitFileDiff {
  if (rawDiff.includes('\0') || /(?:^|\n)(?:Binary files .+ differ|GIT binary patch)(?:\r?\n|$)/.test(rawDiff)) {
    return { path: filePath, diff: '', binary: true, truncated: false };
  }
  let text = rawDiff;
  let truncated = overflow;
  if (Buffer.byteLength(text, 'utf8') > MAX_DIFF_BYTES) {
    text = Buffer.from(text, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8');
    truncated = true;
  }
  const lines = text.split('\n');
  if (lines.length > MAX_DIFF_LINES) {
    text = lines.slice(0, MAX_DIFF_LINES).join('\n');
    truncated = true;
  }
  return { path: filePath, diff: text, binary: false, truncated };
}

async function execGitDiff(args: string[], allowExitCode1 = false): Promise<{ diff: string; overflow: boolean }> {
  try {
    return { diff: await execGit(args), overflow: false };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: unknown };
    if (allowExitCode1 && e.code === 1 && typeof e.stdout === 'string') {
      return { diff: e.stdout, overflow: false };
    }
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { diff: typeof e.stdout === 'string' ? e.stdout : '', overflow: true };
    }
    throw err;
  }
}

async function resolveCardGitContext(pool: Pool, cardId: string) {
  const row = (
    await pool.query<{ id: string; root_path: string }>(
      'SELECT c.id, p.root_path FROM cards c JOIN projects p ON p.id = c.project_id WHERE c.id = $1',
      [cardId],
    )
  ).rows[0];
  if (!row) throw new HttpError(404, 'Card not found');

  const rawRoot = row.root_path?.trim();
  if (!rawRoot) return null;
  const repoDir = resolveUserPath(rawRoot);
  if (
    !(await stat(repoDir).then(
      s => s.isDirectory(),
      () => false,
    ))
  )
    return null;

  const [inside, hasHead] = await Promise.all([
    tryGit(['-C', repoDir, 'rev-parse', '--is-inside-work-tree']),
    tryGit(['-C', repoDir, 'rev-parse', '--verify', 'HEAD']),
  ]);
  if (inside?.trim() !== 'true' || !hasHead?.trim()) return null;

  const cardShort = cardId.slice(0, 8);
  const cardBranch = `slate/${cardShort}`;
  const worktreeDir = path.join(repoDir, '.slate-worktrees', cardShort);
  const [branchRef, worktreeInside] = await Promise.all([
    tryGit(['-C', repoDir, 'show-ref', '--verify', `refs/heads/${cardBranch}`]),
    stat(worktreeDir)
      .then(s => (s.isDirectory() ? tryGit(['-C', worktreeDir, 'rev-parse', '--is-inside-work-tree']) : null))
      .catch(() => null),
  ]);

  const branchExists = Boolean(branchRef?.trim());
  const worktreeExists = worktreeInside?.trim() === 'true';
  if (!branchExists && !worktreeExists) return null;

  const baseBranch = (await tryGit(['-C', repoDir, 'symbolic-ref', '--short', 'HEAD']))?.trim() || null;
  const baseRef = baseBranch ? `refs/heads/${baseBranch}` : 'HEAD';
  const branchRefName = `refs/heads/${cardBranch}`;
  const mergeBase = branchExists
    ? (await tryGit(['-C', repoDir, 'merge-base', baseRef, branchRefName]))?.trim() || null
    : null;

  return {
    repoDir,
    cardBranch,
    branchRefName,
    worktreeDir,
    branchExists,
    worktreeExists,
    baseBranch,
    baseRef,
    mergeBase,
  };
}

async function isBranchMergedIntoBase(
  repoDir: string,
  baseRef: string,
  branchRefName: string,
  mergeBase: string | null,
): Promise<boolean> {
  if (!mergeBase) return false;
  const tip = (await tryGit(['-C', repoDir, 'rev-parse', '--verify', branchRefName]))?.trim();
  if (!tip || tip !== mergeBase) return false;
  const parentsOut = await tryGit(['-C', repoDir, 'rev-list', '--parents', '-n', '1', tip]);
  if (!parentsOut || parentsOut.trim().split(/\s+/).length < 2) return false;
  const firstParentSlice = await tryGit(['-C', repoDir, 'rev-list', '--first-parent', baseRef, '--not', `${tip}^@`]);
  if (firstParentSlice === null) return false;
  return !firstParentSlice.split(/\r?\n/).includes(tip);
}

export async function getCardGitSummary(pool: Pool, cardId: string): Promise<CardGitSummary> {
  const ctx = await resolveCardGitContext(pool, cardId);
  if (!ctx) {
    return {
      available: false,
      branch: null,
      baseBranch: null,
      merged: false,
      commitsAhead: 0,
      commitsBehind: 0,
      files: [],
      untrackedTotal: 0,
      untrackedTruncated: false,
    };
  }

  let commitsAhead = 0;
  let commitsBehind = 0;
  if (ctx.branchExists && ctx.baseBranch !== ctx.cardBranch) {
    const countsOut = await tryGit([
      '-C',
      ctx.repoDir,
      'rev-list',
      '--left-right',
      '--count',
      `${ctx.baseRef}...${ctx.branchRefName}`,
    ]);
    if (countsOut) {
      const [behindRaw, aheadRaw] = countsOut.trim().split(/\s+/);
      commitsBehind = Number.parseInt(behindRaw ?? '0', 10) || 0;
      commitsAhead = Number.parseInt(aheadRaw ?? '0', 10) || 0;
    }
  }

  let files: CardGitFile[] = [];
  let untrackedTotal = 0;
  let untrackedTruncated = false;

  if (ctx.worktreeExists) {
    const diffTarget = ctx.mergeBase ?? 'HEAD';
    const [nameOut, numstatOut, untrackedOut] = await Promise.all([
      tryGit(['-C', ctx.worktreeDir, '-c', 'core.quotePath=false', 'diff', '--name-status', '-z', '-M', diffTarget]),
      tryGit(['-C', ctx.worktreeDir, '-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '-M', diffTarget]),
      tryGit(['-C', ctx.worktreeDir, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    const tracked = parseGitDiffFilesZ(nameOut ?? '', numstatOut ?? '');
    const untracked = parseUntrackedFilesZ(untrackedOut ?? '', new Set(tracked.map(f => f.path)));
    files = [...tracked, ...untracked.files];
    untrackedTotal = untracked.total;
    untrackedTruncated = untracked.truncated;
  } else if (ctx.branchExists && ctx.mergeBase && ctx.baseBranch !== ctx.cardBranch) {
    const range = `${ctx.mergeBase}..${ctx.branchRefName}`;
    const [nameOut, numstatOut] = await Promise.all([
      tryGit(['-C', ctx.repoDir, '-c', 'core.quotePath=false', 'diff', '--name-status', '-z', '-M', range]),
      tryGit(['-C', ctx.repoDir, '-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '-M', range]),
    ]);
    files = parseGitDiffFilesZ(nameOut ?? '', numstatOut ?? '');
  }

  const merged =
    ctx.branchExists && ctx.baseBranch !== ctx.cardBranch && commitsAhead === 0
      ? await isBranchMergedIntoBase(ctx.repoDir, ctx.baseRef, ctx.branchRefName, ctx.mergeBase)
      : false;

  return {
    available: true,
    branch: ctx.cardBranch,
    baseBranch: ctx.baseBranch,
    merged,
    commitsAhead,
    commitsBehind,
    files,
    untrackedTotal,
    untrackedTruncated,
  };
}

export async function getCardGitFileDiff(
  pool: Pool,
  cardId: string,
  query: CardGitDiffQuery,
): Promise<CardGitFileDiff> {
  const relPath = normalizeGitRelativePath(query.path);
  if (!relPath) throw new HttpError(400, 'Invalid relative Git file path');

  const ctx = await resolveCardGitContext(pool, cardId);
  if (!ctx) throw new HttpError(404, 'No Git worktree or branch found for this card');

  if (ctx.worktreeExists) {
    const untrackedOut = await tryGit([
      '-C',
      ctx.worktreeDir,
      '-c',
      'core.quotePath=false',
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      relPath,
    ]);
    if (untrackedOut?.split('\0').includes(relPath)) {
      const realRoot = await realpath(ctx.worktreeDir);
      let realTarget: string;
      try {
        realTarget = await realpath(path.resolve(ctx.worktreeDir, relPath));
      } catch {
        throw new HttpError(404, 'File not found in card worktree');
      }
      if (!isPathInsideRoot(realRoot, realTarget)) {
        throw new HttpError(403, 'Path escapes the card worktree boundary');
      }
      const res = await execGitDiff(
        ['-C', ctx.worktreeDir, ...BASE_DIFF_ARGS, '--no-index', '--', '/dev/null', relPath],
        true,
      );
      return finalizeDiff(relPath, res.diff, res.overflow);
    }

    const diffTarget = ctx.mergeBase ?? 'HEAD';
    const res = await execGitDiff(['-C', ctx.worktreeDir, ...BASE_DIFF_ARGS, diffTarget, '--', relPath]);
    return finalizeDiff(relPath, res.diff, res.overflow);
  }

  if (!ctx.branchExists || !ctx.mergeBase || ctx.baseBranch === ctx.cardBranch) {
    throw new HttpError(404, 'No Git diff available for this card');
  }
  const res = await execGitDiff([
    '-C',
    ctx.repoDir,
    ...BASE_DIFF_ARGS,
    `${ctx.mergeBase}..${ctx.branchRefName}`,
    '--',
    relPath,
  ]);
  return finalizeDiff(relPath, res.diff, res.overflow);
}
