import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CardGitFileDiff, CardGitSummary } from '@slate/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeGitRelativePath, parseGitDiffFilesZ, parseUntrackedFilesZ } from '../src/domain/cards/git.js';
import { createTestDatabase } from './test-database.js';

function git(cwd: string, args: string[]): string {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Slate Test',
    GIT_AUTHOR_EMAIL: 'slate@example.test',
    GIT_COMMITTER_NAME: 'Slate Test',
    GIT_COMMITTER_EMAIL: 'slate@example.test',
  };
  for (const bin of ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']) {
    try {
      return execFileSync(bin, ['-C', cwd, ...args], { encoding: 'utf8', env, windowsHide: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EPERM' && code !== 'ENOENT') throw err;
    }
  }
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, windowsHide: true });
}

function initTempGitRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'slate-git-repo-'));
  git(dir, ['init', '-b', 'main']);
  writeFileSync(path.join(dir, 'README.md'), '# Demo\nline 1\nline 2\n', 'utf8');
  writeFileSync(path.join(dir, 'old-name.txt'), 'alpha\nbeta\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'chore: initial commit']);
  return dir;
}

describe('card git parsers', () => {
  it('validates relative paths and rejects escapes', () => {
    expect(normalizeGitRelativePath('src/app.ts')).toBe('src/app.ts');
    expect(normalizeGitRelativePath('src\\nested\\中文 文件.ts')).toBe('src/nested/中文 文件.ts');
    expect(normalizeGitRelativePath('/etc/passwd')).toBeNull();
    expect(normalizeGitRelativePath('C:\\Windows\\win.ini')).toBeNull();
    expect(normalizeGitRelativePath('../secret.txt')).toBeNull();
    expect(normalizeGitRelativePath('bad\0name.ts')).toBeNull();
  });

  it('parses NUL-delimited diff files and truncates untracked lists', () => {
    const files = parseGitDiffFilesZ(
      'M\0src/app.ts\0R100\0old name.txt\0docs/新 名称.txt\0A\0logo.png\0',
      '12\t3\tsrc/app.ts\x001\t1\t\x00old name.txt\x00docs/新 名称.txt\x00-\t-\tlogo.png\x00',
    );
    expect(files).toEqual([
      { status: 'M', path: 'src/app.ts', additions: 12, deletions: 3, binary: false },
      { status: 'R', oldPath: 'old name.txt', path: 'docs/新 名称.txt', additions: 1, deletions: 1, binary: false },
      { status: 'A', path: 'logo.png', additions: 0, deletions: 0, binary: true },
    ]);

    const untracked = parseUntrackedFilesZ('src/app.ts\0a.md\0b.md\0c.md\0', new Set(['src/app.ts']), 2);
    expect(untracked).toEqual({
      total: 3,
      truncated: true,
      files: [
        { path: 'a.md', status: '?', additions: null, deletions: null, binary: false },
        { path: 'b.md', status: '?', additions: null, deletions: null, binary: false },
      ],
    });
  });
});

describe('Card Read-Only Git API', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: FastifyInstance;
  let sandboxDir: string;
  let uploadsDir: string;
  let repoDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    db = await createTestDatabase('card-git');
    sandboxDir = mkdtempSync(path.join(tmpdir(), 'slate-git-sandbox-'));
    uploadsDir = mkdtempSync(path.join(tmpdir(), 'slate-git-uploads-'));
    outsideDir = mkdtempSync(path.join(tmpdir(), 'slate-git-outside-'));
    repoDir = initTempGitRepo();
    app = await createApp({ pool: db.pool, sandboxRoot: sandboxDir, uploadsRoot: uploadsDir });
  });

  afterEach(async () => {
    await app?.close();
    await db?.cleanup();
    for (const dir of [sandboxDir, uploadsDir, repoDir, outsideDir]) {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns available=false when a card has no dedicated worktree or branch', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'Git Demo', rootPath: repoDir } })
    ).json();
    const card = (
      await app.inject({ method: 'POST', url: '/v1/cards', payload: { projectId: project.id, title: 'Docs only' } })
    ).json();

    const res = await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as CardGitSummary).available).toBe(false);
  });

  it('merges committed and worktree changes against merge-base, diffs untracked files, and enforces guards', async () => {
    const reg = (
      await app.inject({ method: 'POST', url: '/v1/agents', payload: { name: 'Codex', driver: 'codex' } })
    ).json();
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'Git Demo', rootPath: repoDir } })
    ).json();
    const card = (
      await app.inject({ method: 'POST', url: '/v1/cards', payload: { projectId: project.id, title: 'Feature work' } })
    ).json();

    const cardShort = String(card.id).slice(0, 8);
    const branch = `slate/${cardShort}`;
    const worktreeDir = path.join(repoDir, '.slate-worktrees', cardShort);
    mkdirSync(path.dirname(worktreeDir), { recursive: true });
    git(repoDir, ['worktree', 'add', '-b', branch, worktreeDir, 'HEAD']);

    // Advance main by 1 commit
    writeFileSync(path.join(repoDir, 'main-only.txt'), 'main progress\n', 'utf8');
    git(repoDir, ['add', 'main-only.txt']);
    git(repoDir, ['commit', '-m', 'chore: advance main']);

    // Committed changes on card branch
    writeFileSync(path.join(worktreeDir, 'README.md'), '# Demo\nline 1 updated\nline 2\nline 3\n', 'utf8');
    git(worktreeDir, ['mv', 'old-name.txt', 'renamed-name.txt']);
    writeFileSync(path.join(worktreeDir, 'icon.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    git(worktreeDir, ['add', '.']);
    git(worktreeDir, ['commit', '-m', 'feat: implement card changes']);

    // Uncommitted worktree edit + untracked file + escaping symlink
    writeFileSync(path.join(worktreeDir, 'README.md'), '# Demo\nline 1 updated\nline 2\nline 3\nwip line\n', 'utf8');
    writeFileSync(path.join(worktreeDir, 'draft-notes.md'), 'hello wip\nsecond line\n', 'utf8');
    const secretFile = path.join(outsideDir, 'secret.txt');
    writeFileSync(secretFile, 'top-secret\n', 'utf8');
    symlinkSync(secretFile, path.join(worktreeDir, 'escape-link.txt'));

    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/cards/${card.id}/git`,
          headers: { authorization: `Bearer ${reg.token}` },
        })
      ).statusCode,
    ).toBe(403);

    const summary = (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git` })).json() as CardGitSummary;
    expect(summary.available).toBe(true);
    expect(summary.branch).toBe(branch);
    expect(summary.baseBranch).toBe('main');
    expect(summary.merged).toBe(false);
    expect(summary.commitsAhead).toBe(1);
    expect(summary.commitsBehind).toBe(1);
    expect(summary.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'README.md', status: 'M', additions: 3, deletions: 1, binary: false }),
        expect.objectContaining({ path: 'renamed-name.txt', oldPath: 'old-name.txt', status: 'R', binary: false }),
        expect.objectContaining({ path: 'icon.bin', status: 'A', binary: true }),
        expect.objectContaining({ path: 'draft-notes.md', status: '?' }),
      ]),
    );

    const readmeDiff = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git/diff?path=README.md` })
    ).json() as CardGitFileDiff;
    expect(readmeDiff.diff).toContain('+line 1 updated');
    expect(readmeDiff.diff).toContain('+wip line');

    const binaryDiff = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git/diff?path=icon.bin` })
    ).json() as CardGitFileDiff;
    expect(binaryDiff.binary).toBe(true);

    const untrackedDiff = (
      await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git/diff?path=draft-notes.md` })
    ).json() as CardGitFileDiff;
    expect(untrackedDiff.diff).toContain('+hello wip');

    expect(
      (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git/diff?path=../README.md` })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: `/v1/cards/${card.id}/git/diff?path=escape-link.txt` })).statusCode,
    ).toBe(403);
  });

  it('distinguishes merged card branches from untouched branches forked from an older base', async () => {
    const project = (
      await app.inject({ method: 'POST', url: '/v1/projects', payload: { name: 'Git Merge', rootPath: repoDir } })
    ).json();
    const untouchedCard = (
      await app.inject({ method: 'POST', url: '/v1/cards', payload: { projectId: project.id, title: 'Untouched' } })
    ).json();
    const mergedCard = (
      await app.inject({ method: 'POST', url: '/v1/cards', payload: { projectId: project.id, title: 'Merged' } })
    ).json();

    const untouchedShort = String(untouchedCard.id).slice(0, 8);
    const mergedShort = String(mergedCard.id).slice(0, 8);
    const untouchedWt = path.join(repoDir, '.slate-worktrees', untouchedShort);
    const mergedWt = path.join(repoDir, '.slate-worktrees', mergedShort);
    mkdirSync(path.dirname(untouchedWt), { recursive: true });
    git(repoDir, ['worktree', 'add', '-b', `slate/${untouchedShort}`, untouchedWt, 'HEAD']);
    git(repoDir, ['worktree', 'add', '-b', `slate/${mergedShort}`, mergedWt, 'HEAD']);

    // Advance merged branch with a commit and merge it into main, then advance main further
    writeFileSync(path.join(mergedWt, 'feature.txt'), 'done\n', 'utf8');
    git(mergedWt, ['add', 'feature.txt']);
    git(mergedWt, ['commit', '-m', 'feat: add feature']);
    git(repoDir, ['merge', '--no-ff', '-m', `Merge branch 'slate/${mergedShort}'`, `slate/${mergedShort}`]);
    writeFileSync(path.join(repoDir, 'later.txt'), 'later on main\n', 'utf8');
    git(repoDir, ['add', 'later.txt']);
    git(repoDir, ['commit', '-m', 'chore: later commit on main']);

    const untouchedSummary = (
      await app.inject({ method: 'GET', url: `/v1/cards/${untouchedCard.id}/git` })
    ).json() as CardGitSummary;
    expect(untouchedSummary.available).toBe(true);
    expect(untouchedSummary.merged).toBe(false);
    expect(untouchedSummary.commitsAhead).toBe(0);
    expect(untouchedSummary.commitsBehind).toBeGreaterThan(0);

    const mergedSummary = (
      await app.inject({ method: 'GET', url: `/v1/cards/${mergedCard.id}/git` })
    ).json() as CardGitSummary;
    expect(mergedSummary.available).toBe(true);
    expect(mergedSummary.merged).toBe(true);
    expect(mergedSummary.commitsAhead).toBe(0);
    expect(mergedSummary.files).toEqual([]);
  });
});
