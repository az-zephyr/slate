import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createTestDatabase } from './test-database.js';

function git(cwd: string, args: string[]) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  for (const bin of ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']) {
    try {
      return execFileSync(bin, ['-C', cwd, ...args], { encoding: 'utf8', env });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EPERM' && code !== 'ENOENT') throw err;
    }
  }
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
}

describe('Card archive workspace cleanup', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('safely removes clean per-card worktrees, actor dirs, sandbox, bins, and runtimes on archive while preserving dirty worktrees and other cards', async () => {
    const db = await createTestDatabase('archive-cleanup');
    const tmp = mkdtempSync(path.join(tmpdir(), 'slate-archive-cleanup-'));
    const repoDir = path.join(tmp, 'repo');
    const sandboxRoot = path.join(tmp, 'sandbox');
    const localDir = path.join(tmp, 'local');
    const uploadsRoot = path.join(localDir, 'uploads');

    const app = await createApp({ pool: db.pool, sandboxRoot, localDir, uploadsRoot });
    cleanups.push(async () => {
      await app.close();
      await db.cleanup();
      rmSync(tmp, { recursive: true, force: true });
    });

    // Set up a real git repo with one initial commit + gitignore for node_modules
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, ['init']);
    writeFileSync(path.join(repoDir, '.gitignore'), 'node_modules/\n.slate-worktrees/\n.slate-actors/\n');
    writeFileSync(path.join(repoDir, 'README.md'), '# demo\n');
    git(repoDir, ['add', '.gitignore', 'README.md']);
    git(repoDir, ['commit', '-m', 'init']);

    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: { name: 'Repo Project', rootPath: repoDir, parallelMode: 'worktree' },
      })
    ).json();

    const cleanCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Clean Per-Card Archive' },
      })
    ).json();
    const dirtyCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Dirty Per-Card Archive' },
      })
    ).json();
    const legacyCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Legacy Per-Actor Archive' },
      })
    ).json();
    const otherCard = (
      await app.inject({
        method: 'POST',
        url: '/v1/cards',
        payload: { projectId: project.id, title: 'Keep Alive' },
      })
    ).json();

    const cleanShort = (cleanCard.id as string).slice(0, 8);
    const dirtyShort = (dirtyCard.id as string).slice(0, 8);
    const legacyShort = (legacyCard.id as string).slice(0, 8);
    const otherShort = (otherCard.id as string).slice(0, 8);
    const agentA = '11111111-1111-4111-8111-111111111111';
    const agentB = '22222222-2222-4222-8222-222222222222';

    // 1. New per-card clean worktree (.slate-worktrees/<cardShort>, with gitignored node_modules) -> MUST be removed
    const cleanWt = path.join(repoDir, '.slate-worktrees', cleanShort);
    mkdirSync(path.dirname(cleanWt), { recursive: true });
    git(repoDir, ['worktree', 'add', '-b', `slate/${cleanShort}`, cleanWt, 'HEAD']);
    mkdirSync(path.join(cleanWt, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(cleanWt, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

    // 2. New per-card dirty worktree (.slate-worktrees/<cardShort>, with uncommitted file) -> MUST be preserved
    const dirtyWt = path.join(repoDir, '.slate-worktrees', dirtyShort);
    git(repoDir, ['worktree', 'add', '-b', `slate/${dirtyShort}`, dirtyWt, 'HEAD']);
    writeFileSync(path.join(dirtyWt, 'uncommitted.txt'), 'do not lose me\n');

    // 3. Legacy per-actor worktrees (.slate-worktrees/<cardShort>/<actorShort>): clean removed, dirty preserved
    const legacyCleanWt = path.join(repoDir, '.slate-worktrees', legacyShort, agentA.slice(0, 8));
    mkdirSync(path.dirname(legacyCleanWt), { recursive: true });
    git(repoDir, ['worktree', 'add', '-b', `slate/${legacyShort}/codex-11111111`, legacyCleanWt, 'HEAD']);
    const legacyDirtyWt = path.join(repoDir, '.slate-worktrees', legacyShort, agentB.slice(0, 8));
    git(repoDir, ['worktree', 'add', '-b', `slate/${legacyShort}/claude-22222222`, legacyDirtyWt, 'HEAD']);
    writeFileSync(path.join(legacyDirtyWt, 'uncommitted.txt'), 'legacy uncommitted\n');

    // 4. Another card's per-card worktree -> MUST be preserved
    const otherWt = path.join(repoDir, '.slate-worktrees', otherShort);
    git(repoDir, ['worktree', 'add', '-b', `slate/${otherShort}`, otherWt, 'HEAD']);

    // 5. .slate-actors, sandbox, bins, runtimes for target card & other card
    const actorDir = path.join(repoDir, '.slate-actors', cleanShort);
    const otherActorDir = path.join(repoDir, '.slate-actors', otherShort);
    const sandboxDir = path.join(sandboxRoot, 'cards', cleanCard.id);
    const otherSandboxDir = path.join(sandboxRoot, 'cards', otherCard.id);
    const binDir = path.join(localDir, 'bins', `${agentA}-${cleanCard.id}`);
    const otherBinDir = path.join(localDir, 'bins', `${agentA}-${otherCard.id}`);
    const runtimeFile = path.join(localDir, 'runtimes', `${agentA}-${cleanCard.id}.json`);
    const otherRuntimeFile = path.join(localDir, 'runtimes', `${agentA}-${otherCard.id}.json`);

    for (const dir of [actorDir, otherActorDir, sandboxDir, otherSandboxDir, binDir, otherBinDir]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'marker.txt'), 'ok');
    }
    mkdirSync(path.dirname(runtimeFile), { recursive: true });
    writeFileSync(runtimeFile, '{}');
    writeFileSync(otherRuntimeFile, '{}');

    // Archive clean, dirty, and legacy cards
    for (const id of [cleanCard.id, dirtyCard.id, legacyCard.id]) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/cards/${id}/archive`,
        payload: { archived: true },
      });
      expect(res.statusCode).toBe(200);
    }

    // Clean per-card worktree + actor + sandbox + bins + runtimes removed
    expect(existsSync(cleanWt)).toBe(false);
    expect(existsSync(actorDir)).toBe(false);
    expect(existsSync(sandboxDir)).toBe(false);
    expect(existsSync(binDir)).toBe(false);
    expect(existsSync(runtimeFile)).toBe(false);

    // Dirty per-card worktree preserved; committed branch preserved
    expect(existsSync(path.join(dirtyWt, 'uncommitted.txt'))).toBe(true);
    const branches = git(repoDir, ['branch', '--list']);
    expect(branches).toContain(`slate/${cleanShort}`);
    expect(branches).toContain(`slate/${dirtyShort}`);

    // Legacy per-actor cleanup: clean removed, dirty preserved
    expect(existsSync(legacyCleanWt)).toBe(false);
    expect(existsSync(path.join(legacyDirtyWt, 'uncommitted.txt'))).toBe(true);

    // Other card's directories untouched
    expect(existsSync(otherWt)).toBe(true);
    expect(existsSync(otherActorDir)).toBe(true);
    expect(existsSync(otherSandboxDir)).toBe(true);
    expect(existsSync(otherBinDir)).toBe(true);
    expect(existsSync(otherRuntimeFile)).toBe(true);
  });
});
