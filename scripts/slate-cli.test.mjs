import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { execGit } from './git-worktree.mjs';
import { createSlateCommand, formatApiError, loadRuntime, main } from './slate-cli.mjs';

function createBufferWriter() {
  let text = '';
  return {
    write(chunk) {
      text += String(chunk);
    },
    output() {
      return text;
    },
  };
}

async function setupRuntimeFixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'slate-cli-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const credFile = path.join(dir, 'cred.json');
  const configFile = path.join(dir, 'runtime.json');
  const cred = {
    apiBase: options.apiBase ?? 'http://127.0.0.1:4310/v1',
    token: options.token ?? 'sl_secret_token_abc123',
  };
  const runtime = {
    credentialFile: options.credentialFile ?? credFile,
    cardId: options.cardId ?? 'card-1',
    projectId: options.projectId ?? 'proj-1',
    ...(options.runtimeExtra ?? {}),
  };

  await writeFile(credFile, JSON.stringify(cred), { mode: 0o600 });
  await chmod(credFile, options.credMode ?? 0o600);
  await writeFile(configFile, JSON.stringify(runtime), { mode: 0o600 });
  await chmod(configFile, options.configMode ?? 0o600);

  return { dir, credFile, configFile, cred, runtime };
}

test('slate CLI supports full card editing, filtering, events, and status commands', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async (suffix, opts = {}) => {
      calls.push({ suffix, method: opts.method ?? 'GET', body: opts.body });
      return { ok: true };
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  await cmd('list', ['--status', 'doing', '--search', '登录', '--tag', '后端', '--parent', 'card-0']);
  await cmd('read', []);
  await cmd('show', ['card-8']);
  await cmd('events', []);
  await cmd('events', ['42', '50', 'card-9']);
  await cmd('create', [], { title: '子任务', parentId: 'card-1' });
  await cmd('update', [], { body: '新正文', tags: ['前端'] });
  await cmd('status', ['review'], { note: '已完成' });
  await cmd('comment', [], { text: '补充说明' });
  await cmd('output', [], { label: '页面组件', path: 'src/App.tsx' });
  await cmd('ask', [], { question: '选哪个方案？', options: ['页内弹窗', '跳转页面'] });
  await cmd('ask', ['card-2'], {
    question: '是否切换存储策略？',
    context: '需要确认迁移窗口',
    options: [
      { id: 'keep', label: '保持现状', description: '零迁移成本', recommended: true },
      { id: 'migrate', label: '离线迁移' },
    ],
  });

  assert.equal(
    calls[0].suffix,
    '/cards?projectId=proj-1&status=doing&search=%E7%99%BB%E5%BD%95&tag=%E5%90%8E%E7%AB%AF&parentId=card-0',
  );
  assert.equal(calls[1].suffix, '/cards/card-1?includeRevisions=false&eventLimit=30');
  assert.equal(calls[2].suffix, '/cards/card-8?includeRevisions=false&eventLimit=30');
  assert.equal(calls[3].suffix, '/events?cursor=0&limit=100&cardId=card-1');
  assert.equal(calls[4].suffix, '/events?cursor=42&limit=50&cardId=card-9');
  assert.equal(calls[5].method, 'POST');
  assert.equal(calls[5].body.projectId, 'proj-1');
  assert.equal(calls[6].method, 'PATCH');
  assert.equal(calls[6].body.body, '新正文');
  assert.equal(calls[7].suffix, '/cards/card-1/status');
  assert.equal(calls[7].body.status, 'review');
  assert.equal(calls[8].suffix, '/cards/card-1/comments');
  assert.equal(calls[9].suffix, '/cards/card-1/outputs');
  assert.equal(calls[10].suffix, '/cards/card-1/decisions');
  assert.equal(calls[10].body.options[0].label, '页内弹窗');
  assert.equal(calls[10].body.options[0].recommended, true);
  assert.equal(calls[11].suffix, '/cards/card-2/decisions');
  assert.deepEqual(calls[11].body, {
    question: '是否切换存储策略？',
    context: '需要确认迁移窗口',
    options: [
      { id: 'keep', label: '保持现状', description: '零迁移成本', recommended: true },
      { id: 'migrate', label: '离线迁移', recommended: false },
    ],
  });

  await assert.rejects(() => cmd('status', ['done']), /todo\|doing\|review/);
  await assert.rejects(() => cmd('list', ['--status']), /缺少值/);
  await assert.rejects(() => cmd('list', ['--unknown', '1']), /不支持的 list 参数/);
  await assert.rejects(() => cmd('events', ['-1']), /events 参数格式/);
  await assert.rejects(() => cmd('events', ['0', '201']), /events 参数格式/);
  await assert.rejects(() => cmd('unknown', []), /未知 slate 子命令/);
});

test('slate events falls back to projectId when default cardId is absent', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async suffix => {
      calls.push(suffix);
      return { events: [], nextCursor: '0', hasMore: false };
    },
    { projectId: 'proj-9' },
  );

  await cmd('events', ['10', '25']);
  assert.deepEqual(calls, ['/events?cursor=10&limit=25&projectId=proj-9']);
});

test('slate list validates --status values and allows done status', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async suffix => {
      calls.push(suffix);
      return [];
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  for (const status of ['todo', 'doing', 'review', 'done']) {
    await cmd('list', ['--status', status]);
  }
  assert.deepEqual(calls, [
    '/cards?projectId=proj-1&status=todo',
    '/cards?projectId=proj-1&status=doing',
    '/cards?projectId=proj-1&status=review',
    '/cards?projectId=proj-1&status=done',
  ]);

  await assert.rejects(() => cmd('list', ['--status', 'archived']), /list --status 仅支持 todo\|doing\|review\|done/);
  await assert.rejects(() => cmd('list', ['--status', 'invalid']), /list --status 仅支持 todo\|doing\|review\|done/);
  assert.equal(calls.length, 4);
});

test('slate ask validates options shape, label, count, and id uniqueness locally', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async (suffix, opts = {}) => {
      calls.push({ suffix, body: opts.body });
      return { ok: true };
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  await cmd('ask', [], { question: '开放式提问？' });
  await cmd('ask', [], { question: '空数组视作开放式提问？', options: [] });
  assert.deepEqual(calls, [
    { suffix: '/cards/card-1/decisions', body: { question: '开放式提问？' } },
    { suffix: '/cards/card-1/decisions', body: { question: '空数组视作开放式提问？' } },
  ]);

  await assert.rejects(() => cmd('ask', [], { question: '选哪个？', options: 'not-array' }), /options 必须是数组/);
  await assert.rejects(() => cmd('ask', [], { question: '选哪个？', options: ['只有一个'] }), /数量必须为 2～6 项/);
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: ['1', '2', '3', '4', '5', '6', '7'] }),
    /数量必须为 2～6 项/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: [null, '方案 B'] }),
    /第 1 个选项必须是字符串或对象/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: ['方案 A', 123] }),
    /第 2 个选项必须是字符串或对象/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: ['方案 A', ['嵌套数组']] }),
    /第 2 个选项必须是字符串或对象/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: ['   ', '方案 B'] }),
    /第 1 个选项不能为空/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: [{ id: 'a', label: '   ' }, { label: '方案 B' }] }),
    /第 1 个选项缺少非空 label/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: [{ id: 'a' }, { label: '方案 B' }] }),
    /第 1 个选项缺少非空 label/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: [{ label: 42 }, { label: '方案 B' }] }),
    /第 1 个选项缺少非空 label/,
  );
  await assert.rejects(
    () =>
      cmd('ask', [], {
        question: '选哪个？',
        options: [
          { id: 'dup', label: '方案 A' },
          { id: 'dup', label: '方案 B' },
        ],
      }),
    /选项 id 重复：dup/,
  );
  await assert.rejects(
    () => cmd('ask', [], { question: '选哪个？', options: [{ id: 'opt-2', label: '方案 A' }, '方案 B'] }),
    /选项 id 重复：opt-2/,
  );

  assert.equal(calls.length, 2);
});

test('loadRuntime enforces regular files and loopback http apiBase without rejecting permissive modes', async t => {
  for (const apiBase of ['http://127.0.0.1:4310/v1', 'http://localhost:4310/v1', 'http://[::1]:4310/v1']) {
    const fixture = await setupRuntimeFixture(t, { apiBase });
    const loaded = await loadRuntime(fixture.configFile);
    assert.equal(loaded.cred.apiBase, apiBase);
    assert.equal(loaded.runtime.cardId, 'card-1');
  }

  const permissiveFixture = await setupRuntimeFixture(t, { configMode: 0o644, credMode: 0o666 });
  const loadedPermissive = await loadRuntime(permissiveFixture.configFile);
  assert.equal(loadedPermissive.runtime.cardId, 'card-1');

  const dirAsConfig = await mkdtemp(path.join(tmpdir(), 'slate-cli-dir-'));
  t.after(() => rm(dirAsConfig, { recursive: true, force: true }));
  await assert.rejects(() => loadRuntime(dirAsConfig), /运行配置必须是本机普通文件/);

  const dirAsCred = path.join(dirAsConfig, 'cred-dir');
  await mkdir(dirAsCred, { mode: 0o700 });
  const badCredType = await setupRuntimeFixture(t, { credentialFile: dirAsCred });
  await assert.rejects(() => loadRuntime(badCredType.configFile), /凭据文件必须是本机普通文件/);

  const remoteHost = await setupRuntimeFixture(t, { apiBase: 'http://example.com:4310/v1' });
  await assert.rejects(() => loadRuntime(remoteHost.configFile), /仅允许连接本机回环 Slate API/);

  const httpsLoopback = await setupRuntimeFixture(t, { apiBase: 'https://127.0.0.1:4310/v1' });
  await assert.rejects(() => loadRuntime(httpsLoopback.configFile), /仅允许连接本机回环 Slate API/);
});

test('main prints usage for help and executes authenticated GET/POST requests', async t => {
  const stdoutHelp = createBufferWriter();
  const stderrHelp = createBufferWriter();
  let fetchCalled = false;
  const helpCode = await main(
    '/nonexistent/runtime.json',
    ['--help'],
    Readable.from([]),
    stdoutHelp,
    stderrHelp,
    () => {
      fetchCalled = true;
      throw new Error('should not fetch');
    },
  );
  assert.equal(helpCode, 0);
  assert.equal(fetchCalled, false);
  assert.match(stdoutHelp.output(), /用法：slate/);
  assert.equal(stderrHelp.output(), '');

  const fixture = await setupRuntimeFixture(t);
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ ok: true, items: [1] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const stdoutGet = createBufferWriter();
  const stderrGet = createBufferWriter();
  const getCode = await main(
    fixture.configFile,
    ['list', '--tag', 'cli'],
    Readable.from([]),
    stdoutGet,
    stderrGet,
    fetcher,
  );
  assert.equal(getCode, 0);
  assert.equal(stderrGet.output(), '');
  assert.deepEqual(JSON.parse(stdoutGet.output()), { ok: true, items: [1] });
  assert.equal(requests[0].url, 'http://127.0.0.1:4310/v1/cards?projectId=proj-1&tag=cli');
  assert.equal(requests[0].init.method, 'GET');
  assert.equal(requests[0].init.redirect, 'error');
  assert.equal(requests[0].init.headers.authorization, `Bearer ${fixture.cred.token}`);
  assert.equal(requests[0].init.headers['content-type'], undefined);

  const stdoutPost = createBufferWriter();
  const stderrPost = createBufferWriter();
  const postCode = await main(
    fixture.configFile,
    ['comment'],
    Readable.from(['{"text":"来自 CLI 的进展汇报"}']),
    stdoutPost,
    stderrPost,
    fetcher,
  );
  assert.equal(postCode, 0);
  assert.equal(stderrPost.output(), '');
  assert.equal(requests[1].url, 'http://127.0.0.1:4310/v1/cards/card-1/comments');
  assert.equal(requests[1].init.method, 'POST');
  assert.equal(requests[1].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[1].init.body), { text: '来自 CLI 的进展汇报' });

  // status should skip stdin when running on an interactive TTY
  const stdoutTty = createBufferWriter();
  const stderrTty = createBufferWriter();
  const ttyStdin = {
    isTTY: true,
    [Symbol.asyncIterator]() {
      return {
        async next() {
          throw new Error('should not read TTY stdin');
        },
      };
    },
  };
  const ttyCode = await main(fixture.configFile, ['status', 'doing'], ttyStdin, stdoutTty, stderrTty, fetcher);
  assert.equal(ttyCode, 0);
  assert.equal(stderrTty.output(), '');
  assert.deepEqual(JSON.parse(requests[2].init.body), { status: 'doing' });
});

test('main validates stdin errors, redacts Bearer token in API errors, and appends network error codes', async t => {
  const fixture = await setupRuntimeFixture(t, { token: 'sl_top_secret_987654' });

  // Missing stdin for required JSON command
  const errMissing = createBufferWriter();
  assert.equal(
    await main(fixture.configFile, ['comment'], Readable.from(['   ']), createBufferWriter(), errMissing),
    1,
  );
  assert.match(errMissing.output(), /comment 需要通过 stdin 传入 JSON/);

  // Malformed JSON on stdin
  const errBadJson = createBufferWriter();
  assert.equal(
    await main(fixture.configFile, ['update'], Readable.from(['{broken']), createBufferWriter(), errBadJson),
    1,
  );
  assert.match(errBadJson.output(), /stdin 必须是合法的 JSON 对象/);

  // Oversized stdin (> 512KB)
  const errTooLarge = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['update'],
      Readable.from([`{"body":"${'a'.repeat(512 * 1024 + 16)}"}`]),
      createBufferWriter(),
      errTooLarge,
    ),
    1,
  );
  assert.match(errTooLarge.output(), /stdin JSON 过大（上限 512KB）/);

  // Redacts repeated Bearer token occurrences in API error messages
  const errRedacted = createBufferWriter();
  const redactedCode = await main(
    fixture.configFile,
    ['read'],
    Readable.from([]),
    createBufferWriter(),
    errRedacted,
    async () =>
      new Response(
        JSON.stringify({
          message: `invalid token ${fixture.cred.token} (retry with ${fixture.cred.token})`,
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
  );
  assert.equal(redactedCode, 1);
  assert.doesNotMatch(errRedacted.output(), /sl_top_secret_987654/);
  assert.match(errRedacted.output(), /Slate API 401: invalid token \[redacted\] \(retry with \[redacted\]\)/);

  // Non-JSON API error falls back to HTTP status
  const errNonJson = createBufferWriter();
  const nonJsonCode = await main(
    fixture.configFile,
    ['read'],
    Readable.from([]),
    createBufferWriter(),
    errNonJson,
    async () => new Response('Bad Gateway', { status: 502 }),
  );
  assert.equal(nonJsonCode, 1);
  assert.match(errNonJson.output(), /Slate API 502: HTTP 502/);

  // Appends network error cause code hint
  const errConn = createBufferWriter();
  const connCode = await main(
    fixture.configFile,
    ['read'],
    Readable.from([]),
    createBufferWriter(),
    errConn,
    async () => {
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ECONNREFUSED' };
      throw err;
    },
  );
  assert.equal(connCode, 1);
  assert.match(errConn.output(), /fetch failed \(ECONNREFUSED\)/);
});

test('slate read supports --events and --with-revisions, and per-command --help prints without reading stdin', async () => {
  const calls = [];
  const cmd = createSlateCommand(
    async suffix => {
      calls.push(suffix);
      return { ok: true };
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  await cmd('read', ['--events', '50']);
  await cmd('read', ['card-9', '--with-revisions', '--events', '12']);
  await cmd('read', ['--events', '0']);
  assert.deepEqual(calls, [
    '/cards/card-1?includeRevisions=false&eventLimit=50',
    '/cards/card-9?includeRevisions=true&eventLimit=12',
    '/cards/card-1?includeRevisions=false&eventLimit=0',
  ]);
  await assert.rejects(() => cmd('read', ['--events', '-1']), /0~200/);
  await assert.rejects(() => cmd('read', ['--events', '201']), /0~200/);
  await assert.rejects(() => cmd('read', ['--bad']), /不支持的 read 参数/);

  // Per-command --help returns 0 without reading stdin or touching runtime file
  const stdoutUpdateHelp = createBufferWriter();
  const stderrUpdateHelp = createBufferWriter();
  const throwingStdin = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          throw new Error('stdin should not be read for --help');
        },
      };
    },
  };
  const helpCode = await main(
    '/nonexistent/runtime.json',
    ['update', '--help'],
    throwingStdin,
    stdoutUpdateHelp,
    stderrUpdateHelp,
  );
  assert.equal(helpCode, 0);
  assert.equal(stderrUpdateHelp.output(), '');
  assert.match(stdoutUpdateHelp.output(), /checklistOps/);
  assert.match(stdoutUpdateHelp.output(), /expectedVersion/);
});

test('formatApiError and main surface Zod issues, 409 conflict hints, and redact tokens', async t => {
  const formatted = formatApiError(
    400,
    {
      message: '请求参数不合法',
      issues: [
        { path: ['checklistOps', 0, 'id'], code: 'invalid_type', message: 'Required' },
        { path: [], code: 'unrecognized_keys', keys: ['extraField'], message: 'Unrecognized key(s)' },
      ],
    },
    'secret_tok',
    'update',
  );
  assert.match(formatted, /参数校验明细/);
  assert.match(formatted, /checklistOps\.0\.id: Required/);
  assert.match(formatted, /未知字段 extraField/);
  assert.match(formatted, /查看用法：slate update --help/);

  const fixture = await setupRuntimeFixture(t, { token: 'sl_secret_xyz' });
  const errConflict = createBufferWriter();
  const code = await main(
    fixture.configFile,
    ['update'],
    Readable.from(['{"expectedVersion":1,"title":"冲突测试"}']),
    createBufferWriter(),
    errConflict,
    async () =>
      new Response(
        JSON.stringify({
          message: '卡片版本冲突',
          expectedVersion: 1,
          currentVersion: 4,
          hint: '请先 slate read（token=sl_secret_xyz）',
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      ),
  );
  assert.equal(code, 1);
  assert.doesNotMatch(errConflict.output(), /sl_secret_xyz/);
  assert.match(errConflict.output(), /当前版本：v4（期望 v1）/);
  assert.match(errConflict.output(), /提示：请先 slate read（token=\[redacted\]）/);
  assert.match(errConflict.output(), /查看用法：slate update --help/);
});

test('readOnly mode permits list/read/events/agents and hard-blocks write commands before reading stdin', async t => {
  const fixture = await setupRuntimeFixture(t);
  const roConfig = path.join(fixture.dir, 'ro-runtime.json');
  await writeFile(roConfig, JSON.stringify({ credentialFile: fixture.credFile, projectId: 'proj-1', readOnly: true }), {
    mode: 0o600,
  });
  await chmod(roConfig, 0o600);

  // Top-level --help reflects read-only mode
  const stdoutHelp = createBufferWriter();
  assert.equal(await main(roConfig, ['--help'], Readable.from([]), stdoutHelp, createBufferWriter()), 0);
  assert.match(stdoutHelp.output(), /只读模式/);
  assert.doesNotMatch(stdoutHelp.output(), /update/);

  // Write command fails immediately without reading stdin or making HTTP calls
  const stderrBlocked = createBufferWriter();
  let fetched = false;
  const blockedCode = await main(
    roConfig,
    ['update'],
    {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            throw new Error('should not read stdin when blocked by readOnly');
          },
        };
      },
    },
    createBufferWriter(),
    stderrBlocked,
    async () => {
      fetched = true;
      throw new Error('should not fetch');
    },
  );
  assert.equal(blockedCode, 1);
  assert.equal(fetched, false);
  assert.match(stderrBlocked.output(), /只读模式下禁止执行/);

  // Read-only agents command works and supports --online
  const stdoutAgents = createBufferWriter();
  const agentsCode = await main(
    roConfig,
    ['agents', '--online'],
    Readable.from([]),
    stdoutAgents,
    createBufferWriter(),
    async url => {
      assert.equal(url, 'http://127.0.0.1:4310/v1/agents?projectId=proj-1');
      return new Response(
        JSON.stringify({
          agents: [
            {
              id: 'a1',
              name: 'Codex',
              driver: 'codex',
              enabled: true,
              online: true,
              loginState: 'logged_in',
              activeCards: [],
              hostLabel: 'secret-host',
            },
            {
              id: 'a2',
              name: 'Claude',
              driver: 'claude-code',
              enabled: true,
              online: false,
              loginState: 'logged_in',
              activeCards: [],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  );
  assert.equal(agentsCode, 0);
  const parsedAgents = JSON.parse(stdoutAgents.output());
  assert.equal(parsedAgents.agents.length, 1);
  assert.equal(parsedAgents.agents[0].id, 'a1');
  assert.equal(parsedAgents.agents[0].hostLabel, undefined);
});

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

  // 8. output rejects payload lacking filename/label/attachmentId/path/branch/url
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
  assert.match(stderrOutEmpty.output(), /filename\/label/);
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
    assert.match(body.hint, /slate output/);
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

  const workDir = path.join(repoDir, '.slate-worktrees', '33333333', '11111111');
  const branch = 'slate/33333333/codex-11111111';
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

  const runtimeExtra = { agentId, driver: 'codex', parallelMode: 'auto', projectRoot: repoDir };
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

test('slate create/update/output return compact confirmations without revisions or full event history', async () => {
  const fullCard = {
    id: 'card-1',
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: 'card-0',
    defaultAgentId: null,
    title: '优化加载',
    body: '很长的正文'.repeat(200),
    status: 'doing',
    priority: 'high',
    tags: ['后端'],
    checklist: [{ id: 'c1', text: '完成改造', done: true, updatedBy: 'Codex' }],
    outputs: [{ id: 'out-1', label: 'report.md' }],
    attachments: [{ id: 'att-1', filename: 'a.png' }],
    decisions: [{ id: 'dec-1', question: 'q' }],
    children: [{ id: 'child-1', title: '子卡' }],
    events: [{ id: 'ev-1', type: 'comment', data: { text: '历史评论' } }],
    revisions: [{ id: 'rev-1', version: 1, beforeSnapshot: { body: 'old' }, afterSnapshot: { body: 'new' } }],
    version: 4,
    updatedAt: '2026-12-08T10:00:00.000Z',
  };

  const cmd = createSlateCommand(
    async suffix => {
      if (suffix.endsWith('/outputs')) {
        return { output: { id: 'out-1', label: 'report.md', summary: '报告' }, card: fullCard };
      }
      return fullCard;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const created = await cmd('create', [], { title: '优化加载' });
  const updated = await cmd('update', [], { summary: '勾选清单' });
  for (const res of [created, updated]) {
    assert.deepEqual(res, {
      id: 'card-1',
      title: '优化加载',
      status: 'doing',
      priority: 'high',
      tags: ['后端'],
      version: 4,
      updatedAt: '2026-12-08T10:00:00.000Z',
      parentId: 'card-0',
      checklist: [{ id: 'c1', text: '完成改造', done: true }],
    });
    assert.equal('revisions' in res, false);
    assert.equal('events' in res, false);
    assert.equal('body' in res, false);
  }

  const outRes = await cmd('output', [], { filename: 'report.md', content: '# ok' });
  assert.deepEqual(outRes, {
    output: { id: 'out-1', label: 'report.md', summary: '报告' },
    card: { id: 'card-1', status: 'doing', version: 4, outputCount: 1 },
  });
  assert.equal('revisions' in outRes.card, false);
  assert.equal('events' in outRes.card, false);
});

test('slate list returns compact paginated card index with status counts and validates --limit/--offset', async () => {
  const sampleCards = Array.from({ length: 4 }, (_, i) => ({
    id: `card-${i + 1}`,
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: i === 1 ? 'card-1' : null,
    title: `任务 ${i + 1}`,
    bodyPreview: 'x'.repeat(130),
    status: ['todo', 'doing', 'review', 'done'][i],
    priority: 'medium',
    tags: ['cli'],
    checklistDone: i,
    checklistTotal: 4,
    outputCount: i === 1 ? 2 : 0,
    attachmentCount: 0,
    commentCount: i === 2 ? 3 : 0,
    pendingDecisionCount: i === 1 ? 1 : 0,
    participants:
      i === 1
        ? [
            { agentName: 'Codex', processing: true, workDir: '/huge/path', branch: 'slate/a' },
            { agentName: 'Claude', processing: false, workDir: '/other/path' },
          ]
        : [],
    updatedAt: `2026-12-08T0${i}:00:00.000Z`,
  }));

  const calls = [];
  const cmd = createSlateCommand(
    async suffix => {
      calls.push(suffix);
      return sampleCards;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const page1 = await cmd('list', ['--limit', '2', '--offset', '1']);
  assert.equal(calls[0], '/cards?projectId=proj-1');
  assert.equal(page1.total, 4);
  assert.equal(page1.offset, 1);
  assert.equal(page1.limit, 2);
  assert.equal(page1.truncated, true);
  assert.deepEqual(page1.counts, { todo: 1, doing: 1, review: 1, done: 1 });
  assert.match(page1.hint, /--offset 3 --limit 2/);
  assert.deepEqual(page1.cards, [
    {
      id: 'card-2',
      title: '任务 2',
      status: 'doing',
      priority: 'medium',
      tags: ['cli'],
      checklist: '1/4',
      updatedAt: '2026-12-08T01:00:00.000Z',
      parentId: 'card-1',
      bodyPreview: 'x'.repeat(100),
      pendingDecisionCount: 1,
      outputCount: 2,
      runningAgents: ['Codex'],
    },
    {
      id: 'card-3',
      title: '任务 3',
      status: 'review',
      priority: 'medium',
      tags: ['cli'],
      checklist: '2/4',
      updatedAt: '2026-12-08T02:00:00.000Z',
      bodyPreview: 'x'.repeat(100),
      commentCount: 3,
    },
  ]);

  const all = await cmd('list', ['--limit', '10']);
  assert.equal(all.truncated, false);
  assert.equal(all.hint, undefined);
  assert.equal(all.cards.length, 4);

  await assert.rejects(() => cmd('list', ['--limit', '0']), /list --limit 必须是 1~200 之间的整数/);
  await assert.rejects(() => cmd('list', ['--limit', '201']), /list --limit 必须是 1~200 之间的整数/);
  await assert.rejects(() => cmd('list', ['--offset', '-1']), /list --offset 必须是非负整数/);
});

test('slate read and events return compact projections and format single-line JSON for non-TTY stdout', async t => {
  const fullCard = {
    id: 'card-1',
    projectId: 'proj-1',
    projectName: 'Slate',
    parentId: null,
    defaultAgentId: null,
    title: '精简读取测试',
    body: '完整正文',
    bodyPreview: '完整正文',
    status: 'doing',
    priority: 'high',
    color: 'blue',
    position: 3,
    tags: ['api'],
    checklist: [{ id: 'c1', text: '任务1', done: false, updatedBy: '我' }],
    outputs: [],
    attachments: [
      {
        id: 'att-1',
        projectId: 'proj-1',
        cardId: 'card-1',
        filename: 'doc.md',
        kind: 'file',
        mimeType: 'text/markdown',
        sizeBytes: 10,
        url: '/v1/attachments/att-1/content',
        localPath: '/tmp/doc.md',
        uploadedByKind: 'human',
        uploadedByName: '我',
        createdAt: '2026-12-08T10:00:00.000Z',
      },
    ],
    decisions: [
      {
        id: 'd1',
        agentName: 'Codex',
        question: '保留这个',
        context: null,
        options: [],
        status: 'pending',
        createdAt: '2026-12-08T10:00:00.000Z',
      },
      {
        id: 'd2',
        agentName: 'Codex',
        question: '历史已解决',
        context: null,
        options: [],
        status: 'resolved',
        createdAt: '2026-12-08T09:00:00.000Z',
      },
    ],
    participants: [
      {
        agentName: 'Codex',
        driver: 'codex',
        state: 'running',
        processing: true,
        workDir: '/tmp/w',
        branch: null,
        activityText: '执行中',
      },
    ],
    children: Array.from({ length: 21 }, (_, i) => ({
      id: `child-${i + 1}`,
      title: `子卡 ${i + 1}`,
      status: 'todo',
      priority: 'low',
      tags: [],
      checklistDone: 0,
      checklistTotal: 1,
      pendingDecisionCount: 0,
    })),
    events: [
      {
        id: 'ev-1',
        serverSeq: '10',
        projectId: 'proj-1',
        cardId: 'card-1',
        type: 'comment',
        actorKind: 'human',
        actorId: 'local-user',
        actorName: '我',
        data: { text: '评论内容', mentions: ['a1'], targetActorIds: ['a1'], routingReason: 'mention' },
        responses: [{ agentId: 'a1', agentName: 'Codex', status: 'responded' }],
        createdAt: '2026-12-08T10:00:00.000Z',
      },
    ],
    revisions: [{ id: 'rev-1', version: 1 }],
    revisionsOmitted: true,
    eventsTruncated: false,
    version: 5,
    updatedAt: '2026-12-08T10:00:00.000Z',
  };

  const cmd = createSlateCommand(
    async suffix => {
      if (suffix.startsWith('/events')) {
        return { events: fullCard.events, nextCursor: '10', hasMore: false };
      }
      return fullCard;
    },
    { cardId: 'card-1', projectId: 'proj-1' },
  );

  const readRes = await cmd('read', []);
  assert.equal('bodyPreview' in readRes, false);
  assert.equal('color' in readRes, false);
  assert.equal('revisions' in readRes, false);
  assert.equal(readRes.revisionsOmitted, true);
  assert.equal(readRes.decisions.length, 1);
  assert.equal(readRes.decisions[0].id, 'd1');
  assert.equal(readRes.children.length, 20);
  assert.equal(readRes.childrenTotal, 21);
  assert.equal(readRes.childrenTruncated, true);
  assert.equal('responses' in readRes.events[0], false);
  assert.equal('targetActorIds' in readRes.events[0].data, false);
  assert.equal('cardId' in readRes.events[0], false);
  assert.equal('url' in readRes.attachments[0], false);

  const readWithRev = await cmd('read', ['--with-revisions']);
  assert.deepEqual(readWithRev.revisions, [{ id: 'rev-1', version: 1 }]);

  const cardEvents = await cmd('events', ['0', '10']);
  assert.equal('cardId' in cardEvents.events[0], false);
  assert.equal('responses' in cardEvents.events[0], false);

  const projectCmd = createSlateCommand(async () => ({ events: fullCard.events, nextCursor: '10', hasMore: false }), {
    projectId: 'proj-1',
  });
  const projectEvents = await projectCmd('events', ['0', '10']);
  assert.equal(projectEvents.events[0].cardId, 'card-1');

  // Non-TTY stdout writes single-line compact JSON; TTY stdout keeps indented formatting
  const fixture = await setupRuntimeFixture(t);
  const fetcher = async () =>
    new Response(JSON.stringify({ ok: true, nested: { a: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const nonTtyOut = createBufferWriter();
  assert.equal(
    await main(fixture.configFile, ['read'], Readable.from([]), nonTtyOut, createBufferWriter(), fetcher),
    0,
  );
  assert.equal(nonTtyOut.output(), '{"ok":true,"nested":{"a":1}}\n');

  const ttyOut = Object.assign(createBufferWriter(), { isTTY: true });
  assert.equal(await main(fixture.configFile, ['read'], Readable.from([]), ttyOut, createBufferWriter(), fetcher), 0);
  assert.equal(ttyOut.output(), `${JSON.stringify({ ok: true, nested: { a: 1 } }, null, 2)}\n`);
});
