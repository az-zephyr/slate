import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createSlateCommand, loadRuntime, main } from './slate-cli.mjs';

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
  assert.equal(calls[1].suffix, '/cards/card-1');
  assert.equal(calls[2].suffix, '/cards/card-8');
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

test('loadRuntime enforces 0600 regular files and loopback http apiBase', async t => {
  for (const apiBase of ['http://127.0.0.1:4310/v1', 'http://localhost:4310/v1', 'http://[::1]:4310/v1']) {
    const fixture = await setupRuntimeFixture(t, { apiBase });
    const loaded = await loadRuntime(fixture.configFile);
    assert.equal(loaded.cred.apiBase, apiBase);
    assert.equal(loaded.runtime.cardId, 'card-1');
  }

  const badConfigMode = await setupRuntimeFixture(t, { configMode: 0o644 });
  await assert.rejects(() => loadRuntime(badConfigMode.configFile), /运行配置必须是 0600 本机文件/);

  const badCredMode = await setupRuntimeFixture(t, { credMode: 0o640 });
  await assert.rejects(() => loadRuntime(badCredMode.configFile), /凭据文件必须是 0600 本机文件/);

  const dirAsConfig = await mkdtemp(path.join(tmpdir(), 'slate-cli-dir-'));
  t.after(() => rm(dirAsConfig, { recursive: true, force: true }));
  await chmod(dirAsConfig, 0o700);
  await assert.rejects(() => loadRuntime(dirAsConfig), /运行配置必须是 0600 本机文件/);

  const dirAsCred = path.join(dirAsConfig, 'cred-dir');
  await mkdir(dirAsCred, { mode: 0o700 });
  await chmod(dirAsCred, 0o700);
  const badCredType = await setupRuntimeFixture(t, { credentialFile: dirAsCred });
  await assert.rejects(() => loadRuntime(badCredType.configFile), /凭据文件必须是 0600 本机文件/);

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

  // Oversized stdin (> 256KB)
  const errTooLarge = createBufferWriter();
  assert.equal(
    await main(
      fixture.configFile,
      ['update'],
      Readable.from([`{"body":"${'a'.repeat(256 * 1024 + 16)}"}`]),
      createBufferWriter(),
      errTooLarge,
    ),
    1,
  );
  assert.match(errTooLarge.output(), /stdin JSON 过大（上限 256KB）/);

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
