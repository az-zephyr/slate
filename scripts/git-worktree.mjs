import { execFileSync } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

let gitBin;

export function execGit(args, options = {}) {
  const execOptions = { windowsHide: true, ...options };
  if (gitBin) return execFileSync(gitBin, args, execOptions);
  for (const bin of ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']) {
    try {
      const out = execFileSync(bin, args, execOptions);
      gitBin = bin;
      return out;
    } catch (err) {
      if (err?.code !== 'EPERM' && err?.code !== 'ENOENT') throw err;
    }
  }
  return execFileSync('git', args, execOptions);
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

export async function ensureGitInfoExclude(dir, patterns) {
  const entries = [...new Set((patterns ?? []).map(p => String(p).trim()).filter(Boolean))];
  if (entries.length === 0) return false;

  let rawCommonDir;
  try {
    rawCommonDir = String(
      execGit(['-C', dir, 'rev-parse', '--git-common-dir'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    ).trim();
  } catch {
    return false;
  }
  if (!rawCommonDir) return false;

  const excludePath = path.join(path.resolve(dir, rawCommonDir), 'info', 'exclude');
  await mkdir(path.dirname(excludePath), { recursive: true });
  let existing = '';
  try {
    existing = await readFile(excludePath, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const lines = new Set(existing.split(/\r?\n/).map(line => line.trim()));
  const missing = entries.filter(entry => !lines.has(entry));
  if (missing.length === 0) return false;

  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  await writeFile(excludePath, `${existing}${prefix}${missing.join('\n')}\n`, 'utf8');
  return true;
}

export function resolveCardWorktreeTarget(repoDir, { cardId }) {
  const c = String(cardId).slice(0, 8);
  return { worktreeDir: path.join(repoDir, '.slate-worktrees', c), branch: `slate/${c}` };
}

export async function ensureWorktree(repoDir, worktreeDir, branch) {
  const rel = path.relative(repoDir, worktreeDir);
  if (rel === '.slate-worktrees' || rel.startsWith(`.slate-worktrees${path.sep}`)) {
    await ensureGitInfoExclude(repoDir, ['.slate-worktrees/']);
  }
  try {
    if ((await stat(worktreeDir)).isDirectory()) {
      try {
        await stat(path.join(worktreeDir, '.git'));
        return { ok: true, created: false, workDir: worktreeDir, branch };
      } catch {
        return { ok: false, created: false, error: `目标路径已存在但不是有效的 Git worktree：${worktreeDir}` };
      }
    }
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
