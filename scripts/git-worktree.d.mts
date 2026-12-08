import type { ExecFileSyncOptions } from 'node:child_process';

export function execGit(args: string[], options?: ExecFileSyncOptions): string | Buffer;
export function resolveUserPath(rawPath: string): string;
export function isGitRepoWithCommit(dir: string): boolean;
export function ensureGitInfoExclude(dir: string, patterns: string[]): Promise<boolean>;
export function resolveCardWorktreeTarget(
  repoDir: string,
  target: { cardId: string; agentId: string; driver: string },
): { worktreeDir: string; branch: string };
export function ensureWorktree(
  repoDir: string,
  worktreeDir: string,
  branch: string,
): Promise<
  { ok: true; created: boolean; workDir: string; branch: string } | { ok: false; created: false; error: string }
>;
