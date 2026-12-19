import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_CANDIDATES = ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GIT_EXEC_OPTIONS = { encoding: 'utf8', timeout: 15_000, windowsHide: true } as const;

let resolvedGitBin: string | undefined;

async function execGit(args: string[]): Promise<string> {
  if (resolvedGitBin) {
    const { stdout } = await execFileAsync(resolvedGitBin, args, GIT_EXEC_OPTIONS);
    return stdout;
  }
  for (const bin of GIT_CANDIDATES) {
    try {
      const { stdout } = await execFileAsync(bin, args, GIT_EXEC_OPTIONS);
      resolvedGitBin = bin;
      return stdout;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT' && code !== 'EPERM') throw err;
    }
  }
  const { stdout } = await execFileAsync('git', args, GIT_EXEC_OPTIONS);
  return stdout;
}

function resolveUserPath(rawPath: string): string {
  const p = rawPath.trim();
  if (p === '~') return homedir();
  return p.startsWith('~/') || p.startsWith('~\\') ? path.resolve(homedir(), p.slice(2)) : path.resolve(p);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function tryRemoveCleanWorktree(repoDir: string, worktreeDir: string): Promise<'removed' | 'skipped'> {
  let statusOut: string;
  try {
    statusOut = await execGit(['-C', worktreeDir, 'status', '--porcelain']);
  } catch {
    return 'skipped';
  }
  if (statusOut.trim().length > 0) {
    return 'skipped';
  }
  try {
    await execGit(['-C', repoDir, 'worktree', 'remove', '--force', worktreeDir]);
    return 'removed';
  } catch {
    return 'skipped';
  }
}

async function cleanupCardWorktrees(
  repoDir: string,
  cardShort: string,
): Promise<{ removedWorktrees: number; skippedDirtyWorktrees: number }> {
  const cardWorktreeDir = path.join(repoDir, '.slate-worktrees', cardShort);
  try {
    if (!(await stat(cardWorktreeDir)).isDirectory()) {
      return { removedWorktrees: 0, skippedDirtyWorktrees: 0 };
    }
  } catch {
    return { removedWorktrees: 0, skippedDirtyWorktrees: 0 };
  }

  let removedWorktrees = 0;
  let skippedDirtyWorktrees = 0;

  if (await pathExists(path.join(cardWorktreeDir, '.git'))) {
    // Per-card worktree layout: .slate-worktrees/<cardShort>
    const outcome = await tryRemoveCleanWorktree(repoDir, cardWorktreeDir);
    if (outcome === 'removed') {
      removedWorktrees += 1;
    } else {
      skippedDirtyWorktrees += 1;
    }
  } else {
    // Legacy per-actor layout: .slate-worktrees/<cardShort>/<actorShort>
    let entries: Dirent[];
    try {
      entries = await readdir(cardWorktreeDir, { withFileTypes: true });
    } catch {
      return { removedWorktrees: 0, skippedDirtyWorktrees: 0 };
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const outcome = await tryRemoveCleanWorktree(repoDir, path.join(cardWorktreeDir, entry.name));
      if (outcome === 'removed') {
        removedWorktrees += 1;
      } else {
        skippedDirtyWorktrees += 1;
      }
    }
    await rmdir(cardWorktreeDir).catch(() => {});
  }

  if (removedWorktrees > 0) {
    await execGit(['-C', repoDir, 'worktree', 'prune']).catch(() => {});
  }

  return { removedWorktrees, skippedDirtyWorktrees };
}

export interface CardWorkspaceCleanupResult {
  removedWorktrees: number;
  skippedDirtyWorktrees: number;
  removedPaths: string[];
}

export async function cleanupCardWorkspaceFiles(options: {
  cardId: string;
  projectRootPath?: string | null;
  sandboxRoot: string;
  localDir: string;
}): Promise<CardWorkspaceCleanupResult> {
  const { cardId } = options;
  if (!UUID_RE.test(cardId)) {
    return { removedWorktrees: 0, skippedDirtyWorktrees: 0, removedPaths: [] };
  }

  const cardShort = cardId.slice(0, 8);
  const removedPaths: string[] = [];
  let removedWorktrees = 0;
  let skippedDirtyWorktrees = 0;

  // 1. Project-scoped worktrees (.slate-worktrees/<cardShort> or legacy <cardShort>/*) & isolated actor dirs (.slate-actors/<cardShort>)
  const rawRoot = options.projectRootPath?.trim();
  if (rawRoot) {
    const resolvedRoot = resolveUserPath(rawRoot);
    try {
      if ((await stat(resolvedRoot)).isDirectory()) {
        const wt = await cleanupCardWorktrees(resolvedRoot, cardShort);
        removedWorktrees = wt.removedWorktrees;
        skippedDirtyWorktrees = wt.skippedDirtyWorktrees;

        const actorDir = path.join(resolvedRoot, '.slate-actors', cardShort);
        if (await pathExists(actorDir)) {
          await rm(actorDir, { recursive: true, force: true }).catch(() => {});
          removedPaths.push(actorDir);
        }
      }
    } catch {
      /* project root missing or inaccessible */
    }
  }

  // 2. Sandbox directory (<sandboxRoot>/cards/<cardId>)
  const sandboxCardDir = path.join(path.resolve(options.sandboxRoot), 'cards', cardId);
  if (await pathExists(sandboxCardDir)) {
    await rm(sandboxCardDir, { recursive: true, force: true }).catch(() => {});
    removedPaths.push(sandboxCardDir);
  }

  // 3. Per-card launcher bins (<localDir>/bins/*-<cardId>)
  const binsRoot = path.join(path.resolve(options.localDir), 'bins');
  try {
    const binEntries = await readdir(binsRoot);
    const suffix = `-${cardId}`;
    for (const name of binEntries) {
      if (!name.endsWith(suffix)) continue;
      const target = path.join(binsRoot, name);
      await rm(target, { recursive: true, force: true }).catch(() => {});
      removedPaths.push(target);
    }
  } catch {
    /* bins dir may not exist */
  }

  // 4. Per-card runtime config files (<localDir>/runtimes/*-<cardId>.json)
  const runtimesRoot = path.join(path.resolve(options.localDir), 'runtimes');
  try {
    const runtimeEntries = await readdir(runtimesRoot);
    const suffix = `-${cardId}.json`;
    for (const name of runtimeEntries) {
      if (!name.endsWith(suffix)) continue;
      const target = path.join(runtimesRoot, name);
      await rm(target, { force: true }).catch(() => {});
      removedPaths.push(target);
    }
  } catch {
    /* runtimes dir may not exist */
  }

  return { removedWorktrees, skippedDirtyWorktrees, removedPaths };
}
