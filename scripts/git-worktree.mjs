import { execFileSync } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

let gitBin;

export function execGit(args, options = {}) {
  if (gitBin) return execFileSync(gitBin, args, options);
  for (const bin of ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']) {
    try {
      const out = execFileSync(bin, args, options);
      gitBin = bin;
      return out;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'ENOENT') throw err;
    }
  }
  return execFileSync('git', args, options);
}

export function resolveUserPath(rawPath) {
  const p = rawPath.trim();
  if (p === '~') return homedir();
  return p.startsWith('~/') || p.startsWith('~\\') ? path.resolve(homedir(), p.slice(2)) : path.resolve(p);
}

const tryGit = args => {
  try {
    execGit(args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export const isGitRepoWithCommit = dir =>
  tryGit(['-C', dir, 'rev-parse', '--is-inside-work-tree']) && tryGit(['-C', dir, 'rev-parse', '--verify', 'HEAD']);

export function resolveCardWorktreeTarget(repoDir, { cardId, agentId, driver }) {
  const [c, a] = [String(cardId).slice(0, 8), String(agentId).slice(0, 8)];
  return { worktreeDir: path.join(repoDir, '.slate-worktrees', c, a), branch: `slate/${c}/${driver}-${a}` };
}

export async function ensureWorktree(repoDir, worktreeDir, branch) {
  try {
    if ((await stat(worktreeDir)).isDirectory()) return { ok: true, created: false, workDir: worktreeDir, branch };
    return { ok: false, created: false, error: `目标路径已存在但不是目录：${worktreeDir}` };
  } catch {
    /* create below */
  }
  await mkdir(path.dirname(worktreeDir), { recursive: true });
  try {
    tryGit(['-C', repoDir, 'worktree', 'prune']);
    const hasBranch = tryGit(['-C', repoDir, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    const addArgs = hasBranch ? [worktreeDir, branch] : ['-b', branch, worktreeDir, 'HEAD'];
    execGit(['-C', repoDir, 'worktree', 'add', ...addArgs], { stdio: 'pipe' });
    return { ok: true, created: true, workDir: worktreeDir, branch };
  } catch (err) {
    const msg = err?.stderr ? String(err.stderr).trim() : '';
    return { ok: false, created: false, error: msg || (err instanceof Error ? err.message : '创建 Git worktree 失败') };
  }
}
