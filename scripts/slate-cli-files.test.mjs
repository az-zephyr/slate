import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { execGit } from './git-worktree.mjs';
import { main } from './slate-cli.mjs';
import { createBufferWriter, setupRuntimeFixture } from './slate-cli-test-helpers.mjs';

test('slate upload sends binary file attachments and comment supports attachmentIds-only payloads', async t => {
  const fixture = await setupRuntimeFixture(t);
  const sampleFile = path.join(fixture.dir, 'report.png');
  const emptyFile = path.join(fixture.dir, 'empty.txt');
  await writeFile(sampleFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(emptyFile, Buffer.alloc(0));

  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ id: 'att-1', filename: 'report.png', kind: 'image', sizeBytes: 4 }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  };

  // 1. Default unbound upload (for comment/create attachmentIds)
  const stdoutUnbound = createBufferWriter();
  const stderrUnbound = createBufferWriter();
  const unboundCode = await main(
    fixture.configFile,
    ['upload', sampleFile, '--mime', 'image/png'],
    Readable.from([]),
    stdoutUnbound,
    stderrUnbound,
    fetcher,
  );
  assert.equal(unboundCode, 0);
  assert.equal(stderrUnbound.output(), '');
  assert.equal(
    requests[0].url,
    'http://127.0.0.1:4310/v1/attachments?projectId=proj-1&filename=report.png&mimeType=image%2Fpng',
  );
  assert.equal(requests[0].init.headers['content-type'], 'image/png');
  assert.equal(Buffer.isBuffer(requests[0].init.body), true);
  assert.match(JSON.parse(stdoutUnbound.output()).hint, /attachmentIds/);

  // 2. Bound upload with --bind-card
  const stdoutBound = createBufferWriter();
  const boundCode = await main(
    fixture.configFile,
    ['upload', sampleFile, '--bind-card', '--filename', 'custom.png'],
    Readable.from([]),
    stdoutBound,
    createBufferWriter(),
    fetcher,
  );
  assert.equal(boundCode, 0);
  assert.equal(
    requests[1].url,
    'http://127.0.0.1:4310/v1/attachments?projectId=proj-1&filename=custom.png&cardId=card-1',
  );
  assert.match(JSON.parse(stdoutBound.output()).hint, /卡片输入附件区/);

  // 3. Rejects empty or missing files locally before HTTP
  const stderrEmpty = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['upload', emptyFile],
      Readable.from([]),
      createBufferWriter(),
      stderrEmpty,
      fetcher,
    ),
    1,
  );
  assert.match(stderrEmpty.output(), /附件文件为空/);

  const stderrMissing = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['upload', path.join(fixture.dir, 'no-such-file.png')],
      Readable.from([]),
      createBufferWriter(),
      stderrMissing,
      fetcher,
    ),
    1,
  );
  assert.match(stderrMissing.output(), /找不到要上传的文件/);

  // 4. comment accepts attachmentIds-only payload without text
  const stdoutComment = createBufferWriter();
  const commentCode = await main(
    fixture.configFile,
    ['comment'],
    Readable.from(['{"attachmentIds":["att-1"]}']),
    stdoutComment,
    createBufferWriter(),
    fetcher,
  );
  assert.equal(commentCode, 0);
  assert.deepEqual(JSON.parse(requests[2].init.body), { attachmentIds: ['att-1'] });

  // 5. output --file uploads local artifact and binds attachmentId without requiring stdin
  const reportFile = path.join(fixture.dir, 'architecture.md');
  await writeFile(reportFile, '# Architecture\n\nDetails here.\n');
  const stdoutOutFile = createBufferWriter();
  const outFileCode = await main(
    fixture.configFile,
    ['output', '--file', reportFile, '--label', '架构报告', '--summary', '只读盘点产出'],
    Object.assign(Readable.from([]), { isTTY: true }),
    stdoutOutFile,
    createBufferWriter(),
    fetcher,
  );
  assert.equal(outFileCode, 0);
  assert.match(requests[3].url, /\/attachments\?projectId=proj-1&filename=architecture\.md$/);
  assert.match(requests[4].url, /\/cards\/card-1\/outputs$/);
  assert.deepEqual(JSON.parse(requests[4].init.body), {
    label: '架构报告',
    attachmentId: 'att-1',
    summary: '只读盘点产出',
  });

  // 6. output accepts inline content JSON from stdin with filename only (no label)
  const stdoutOutContent = createBufferWriter();
  const outContentCode = await main(
    fixture.configFile,
    ['output'],
    Readable.from([JSON.stringify({ filename: '方案文档.md', content: '# Plan\n- Step 1' })]),
    stdoutOutContent,
    createBufferWriter(),
    fetcher,
  );
  assert.equal(outContentCode, 0);
  assert.deepEqual(JSON.parse(requests[5].init.body), {
    filename: '方案文档.md',
    content: '# Plan\n- Step 1',
  });

  // 7. output --file without --label omits label so server unifies it with filename
  const stdoutOutFileNoLabel = createBufferWriter();
  const outFileNoLabelCode = await main(
    fixture.configFile,
    ['output', '--file', reportFile, '--filename', '架构概览.md', '--summary', '统一命名'],
    Object.assign(Readable.from([]), { isTTY: true }),
    stdoutOutFileNoLabel,
    createBufferWriter(),
    fetcher,
  );
  assert.equal(outFileNoLabelCode, 0);
  assert.match(requests[6].url, /\/attachments\?projectId=proj-1&filename=%E6%9E%B6%E6%9E%84%E6%A6%82%E8%A7%88\.md$/);
  assert.deepEqual(JSON.parse(requests[7].init.body), {
    attachmentId: 'att-1',
    summary: '统一命名',
  });

  // 8. output rejects payload lacking an actual deliverable (including branch-only)
  const stderrOutEmpty = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['output'],
      Readable.from([JSON.stringify({ summary: '只有摘要' })]),
      createBufferWriter(),
      stderrOutEmpty,
      fetcher,
    ),
    1,
  );
  assert.match(stderrOutEmpty.output(), /实际交付物/);

  const stderrOutBranchOnly = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['output'],
      Readable.from([JSON.stringify({ label: '分支记录', branch: 'slate/card-1' })]),
      createBufferWriter(),
      stderrOutBranchOnly,
      fetcher,
    ),
    1,
  );
  assert.match(stderrOutBranchOnly.output(), /不支持纯分支产出/);

  // 9. output --delete sends DELETE /cards/:id/outputs/:outputId and returns compact result
  const deleteFetcher = async (url, init = {}) => {
    requests.push({ url, init });
    return new Response(
      JSON.stringify({
        ok: true,
        removedOutput: { id: 'out-9', label: '错挂产出.md' },
        card: { id: 'card-1', status: 'review', version: 4, outputs: [] },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const stdoutDel = createBufferWriter();
  const delCode = await main(
    fixture.configFile,
    ['output', '--delete', 'out-9'],
    Object.assign(Readable.from([]), { isTTY: true }),
    stdoutDel,
    createBufferWriter(),
    deleteFetcher,
  );
  assert.equal(delCode, 0);
  const delReq = requests.at(-1);
  assert.match(delReq.url, /\/cards\/card-1\/outputs\/out-9$/);
  assert.equal(delReq.init.method, 'DELETE');
  assert.deepEqual(JSON.parse(stdoutDel.output()), {
    ok: true,
    removedOutput: { id: 'out-9', label: '错挂产出.md' },
    card: { id: 'card-1', status: 'review', version: 4, outputCount: 0 },
  });
});

test('slate worktree creates/reuses git worktrees idempotently, reports processing, self-heals non-git dirs, and blocks readOnly', async t => {
  const cardId = '33333333-3333-4333-8333-333333333333';
  const projectId = '44444444-4444-4444-8444-444444444444';
  const agentId = '11111111-1111-4111-8111-111111111111';
  const noFetch = () => {
    throw new Error('should not fetch');
  };
  const git = (...a) => execGit(a, { stdio: 'ignore' });
  const runCli = async (cfg, args, fetcher) => {
    const [out, err] = [createBufferWriter(), createBufferWriter()];
    return { code: await main(cfg, args, Readable.from([]), out, err, fetcher), out: out.output(), err: err.output() };
  };

  // 1. Help & readOnly hard block before fetch
  const roFix = await setupRuntimeFixture(t, { cardId, projectId, runtimeExtra: { readOnly: true } });
  const help = await runCli('/nonexistent/runtime.json', ['worktree', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /slate worktree \[cardId\]/);
  const ro = await runCli(roFix.configFile, ['worktree'], noFetch);
  assert.equal(ro.code, 1);
  assert.match(ro.err, /只读模式下禁止执行 `slate worktree`/);

  // 2. Self-healing JSON (exit 0) for unbound rootPath, plain dir, and uncommitted git repo
  const [plainDir, emptyGit, repoDir] = ['plain', 'empty-git', 'repo'].map(n => path.join(roFix.dir, n));
  await Promise.all([mkdir(plainDir), mkdir(emptyGit), mkdir(repoDir)]);
  git('init', emptyGit);
  for (const [projectRoot, reason] of [
    [null, 'no_root_path'],
    [plainDir, 'not_git_repo'],
    [emptyGit, 'not_git_repo'],
  ]) {
    const runtimeExtra = { agentId, driver: 'codex', parallelMode: 'auto', projectRoot, workDir: '/tmp/actor' };
    const fix = await setupRuntimeFixture(t, { cardId, projectId, runtimeExtra });
    const res = await runCli(fix.configFile, ['worktree'], noFetch);
    const body = JSON.parse(res.out);
    assert.equal(res.code, 0);
    assert.deepEqual([body.ok, body.reason, body.workDir], [false, reason, '/tmp/actor']);
    assert.match(body.hint, /无法创建.*worktree/);
  }

  // 3. Real Git repo: idempotent create & reuse + processing update + API fallback
  git('init', repoDir);
  git('-C', repoDir, 'config', 'user.email', 't@e.com');
  git('-C', repoDir, 'config', 'user.name', 'T');
  await writeFile(path.join(repoDir, 'README.md'), '# Repo\n');
  git('-C', repoDir, 'add', 'README.md');
  git('-C', repoDir, 'commit', '-m', 'init');

  const reqs = [];
  const fetcher = async (url, init = {}) => {
    reqs.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    const data = url.endsWith(`/projects/${projectId}`)
      ? { id: projectId, rootPath: repoDir, parallelMode: 'auto' }
      : url.endsWith('/agents/me')
        ? { id: agentId, name: 'Codex', driver: 'codex' }
        : { ok: true };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const workDir = path.join(repoDir, '.slate-worktrees', '33333333');
  const branch = 'slate/33333333';
  const fallbackFix = await setupRuntimeFixture(t, { cardId, projectId });
  assert.match((await runCli(fallbackFix.configFile, ['worktree', '--unknown'])).err, /不支持的 worktree 参数/);
  const created = await runCli(fallbackFix.configFile, ['worktree'], fetcher);
  assert.equal(created.code, 0);
  assert.deepEqual(JSON.parse(created.out), { ok: true, workDir, branch, created: true, projectRoot: repoDir });
  assert.equal(existsSync(workDir), true);
  assert.equal(String(execGit(['-C', workDir, 'branch', '--show-current'], { encoding: 'utf8' })).trim(), branch);
  assert.equal(String(execGit(['-C', repoDir, 'status', '--porcelain'], { encoding: 'utf8' })).trim(), '');
  assert.deepEqual(reqs.find(r => r.method === 'POST')?.body, {
    workDir,
    branch,
    activityText: `已创建独立分支 ${branch}`,
  });

  // A different agent on the same card reuses the exact same worktree & branch
  const secondAgentId = '22222222-2222-4222-8222-222222222222';
  const runtimeExtra = { agentId: secondAgentId, driver: 'claude-code', parallelMode: 'auto', projectRoot: repoDir };
  const fullFix = await setupRuntimeFixture(t, { cardId, projectId, runtimeExtra });
  reqs.length = 0;
  const reused = await runCli(fullFix.configFile, ['worktree'], fetcher);
  assert.equal(reused.code, 0);
  assert.deepEqual(JSON.parse(reused.out), { ok: true, workDir, branch, created: false, projectRoot: repoDir });
  assert.equal(reqs.length, 1);
  assert.deepEqual(
    [reqs[0].method, reqs[0].body],
    ['POST', { workDir, branch, activityText: `已复用独立分支 ${branch}` }],
  );
});
