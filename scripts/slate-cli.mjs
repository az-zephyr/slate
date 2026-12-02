import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_STATUSES = new Set(['todo', 'doing', 'review']);
const LIST_STATUSES = new Set(['todo', 'doing', 'review', 'done']);

function normalizeAskOptions(rawOptions) {
  if (rawOptions === undefined) return undefined;
  if (!Array.isArray(rawOptions)) {
    throw new Error('ask 的 options 必须是数组（可省略，提供时为 2～6 个选项）');
  }
  if (rawOptions.length === 0) return undefined;
  if (rawOptions.length < 2 || rawOptions.length > 6) {
    throw new Error('ask 的 options 数量必须为 2～6 项（或省略作开放式提问）');
  }

  const normalized = [];
  const seenIds = new Set();
  for (let idx = 0; idx < rawOptions.length; idx += 1) {
    const opt = rawOptions[idx];
    let item;
    if (typeof opt === 'string') {
      const label = opt.trim();
      if (!label) {
        throw new Error(`ask 第 ${idx + 1} 个选项不能为空`);
      }
      item = { id: `opt-${idx + 1}`, label, recommended: idx === 0 };
    } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
      if (typeof opt.label !== 'string' || !opt.label.trim()) {
        throw new Error(`ask 第 ${idx + 1} 个选项缺少非空 label`);
      }
      const id = typeof opt.id === 'string' && opt.id.trim() ? opt.id.trim() : `opt-${idx + 1}`;
      item = {
        id,
        label: opt.label.trim(),
        ...(typeof opt.description === 'string' && opt.description.trim()
          ? { description: opt.description.trim() }
          : {}),
        recommended: Boolean(opt.recommended),
      };
    } else {
      throw new Error(`ask 第 ${idx + 1} 个选项必须是字符串或对象`);
    }

    if (seenIds.has(item.id)) {
      throw new Error(`ask 的选项 id 重复：${item.id}`);
    }
    seenIds.add(item.id);
    normalized.push(item);
  }

  return normalized;
}

export function createSlateCommand(request, defaults) {
  return async (command, argv = [], inputObj = undefined) => {
    if (command === 'list') {
      const qs = new URLSearchParams();
      if (defaults.projectId) qs.set('projectId', defaults.projectId);
      for (let i = 0; i < argv.length; i += 2) {
        const flag = argv[i];
        const val = argv[i + 1];
        if (!val) throw new Error(`参数 ${flag} 缺少值`);
        if (flag === '--status') {
          if (!LIST_STATUSES.has(val)) {
            throw new Error('list --status 仅支持 todo|doing|review|done');
          }
          qs.set('status', val);
        } else if (flag === '--search') qs.set('search', val);
        else if (flag === '--tag') qs.set('tag', val);
        else if (flag === '--parent') qs.set('parentId', val);
        else throw new Error(`不支持的 list 参数：${flag}`);
      }
      return request(`/cards?${qs.toString()}`);
    }

    if (command === 'read' || command === 'show') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      return request(`/cards/${cardId}`);
    }

    if (command === 'events') {
      const cursor = argv[0] ?? '0';
      const limit = Number(argv[1] ?? 100);
      const cardId = argv[2] ?? defaults.cardId;
      if (!/^\d+$/.test(cursor) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new Error('events 参数格式：slate events [cursor] [limit] [cardId]');
      }
      const qs = new URLSearchParams({ cursor, limit: String(limit) });
      if (cardId) qs.set('cardId', cardId);
      else if (defaults.projectId) qs.set('projectId', defaults.projectId);
      return request(`/events?${qs.toString()}`);
    }

    if (command === 'create') {
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('create 需要从 stdin 传入 JSON 对象（至少包含 title）');
      }
      const body = { projectId: defaults.projectId, ...inputObj };
      if (!body.projectId) throw new Error('缺少 projectId');
      return request('/cards', { method: 'POST', body });
    }

    if (command === 'update') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('update 需要从 stdin 传入 JSON 对象');
      }
      return request(`/cards/${cardId}`, { method: 'PATCH', body: inputObj });
    }

    if (command === 'status') {
      const nextStatus = argv[0];
      const cardId = argv[1] ?? defaults.cardId;
      if (!nextStatus || !ALLOWED_STATUSES.has(nextStatus)) {
        throw new Error('status 用法：slate status <todo|doing|review> [cardId]（可从 stdin 附 {"note":"..."}）');
      }
      if (!cardId) throw new Error('请提供 cardId');
      const note = inputObj && typeof inputObj.note === 'string' ? inputObj.note : undefined;
      return request(`/cards/${cardId}/status`, {
        method: 'POST',
        body: { status: nextStatus, ...(note ? { note } : {}) },
      });
    }

    if (command === 'comment') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (!inputObj || typeof inputObj.text !== 'string' || !inputObj.text.trim()) {
        throw new Error('comment 需要从 stdin 传入 {"text":"..."}');
      }
      return request(`/cards/${cardId}/comments`, { method: 'POST', body: inputObj });
    }

    if (command === 'output') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (!inputObj || typeof inputObj.label !== 'string' || !inputObj.label.trim()) {
        throw new Error(
          'output 需要从 stdin 传入 {"label":"...", "path?":"...", "branch?":"...", "summary?":"...", "url?":"..."}',
        );
      }
      return request(`/cards/${cardId}/outputs`, { method: 'POST', body: inputObj });
    }

    if (command === 'ask') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (
        !inputObj ||
        typeof inputObj !== 'object' ||
        Array.isArray(inputObj) ||
        typeof inputObj.question !== 'string' ||
        !inputObj.question.trim()
      ) {
        throw new Error(
          'ask 需要从 stdin 传入 {"question":"...", "context?":"...", "options?":[{"id":"a","label":"...","description?":"...","recommended?":true}]}',
        );
      }
      const payload = {
        question: inputObj.question.trim(),
        ...(typeof inputObj.context === 'string' && inputObj.context.trim()
          ? { context: inputObj.context.trim() }
          : {}),
      };
      const options = normalizeAskOptions(inputObj.options);
      if (options) {
        payload.options = options;
      }
      return request(`/cards/${cardId}/decisions`, { method: 'POST', body: payload });
    }

    throw new Error(
      `未知 slate 子命令：${command}。可用命令：list, read, show, events, create, update, status, comment, output, ask`,
    );
  };
}

export async function loadRuntime(configFile) {
  const configInfo = await stat(configFile);
  if (!configInfo.isFile() || (configInfo.mode & 0o077) !== 0) {
    throw new Error('运行配置必须是 0600 本机文件');
  }
  const runtime = JSON.parse(await readFile(configFile, 'utf8'));
  const credInfo = await stat(runtime.credentialFile);
  if (!credInfo.isFile() || (credInfo.mode & 0o077) !== 0) {
    throw new Error('凭据文件必须是 0600 本机文件');
  }
  const cred = JSON.parse(await readFile(runtime.credentialFile, 'utf8'));
  const base = new URL(cred.apiBase);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error('仅允许连接本机回环 Slate API');
  }
  return { runtime, cred };
}

export async function main(
  configFile,
  argv = process.argv.slice(2),
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  fetcher = fetch,
) {
  try {
    const [command, ...rest] = argv;
    if (!command || command === '--help' || command === '-h') {
      stdout.write('用法：slate <list|read|show|events|create|update|status|comment|output|ask> [args] < json\n');
      return 0;
    }

    let inputObj;
    const needsStdin = ['create', 'update', 'comment', 'output', 'ask'].includes(command);
    const optionalStdin = command === 'status' && !stdin.isTTY;
    if (needsStdin || optionalStdin) {
      let raw = '';
      for await (const chunk of stdin) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 256 * 1024) throw new Error('stdin JSON 过大（上限 256KB）');
      }
      if (raw.trim()) {
        try {
          inputObj = JSON.parse(raw);
        } catch {
          throw new Error('stdin 必须是合法的 JSON 对象');
        }
      } else if (needsStdin) {
        throw new Error(`${command} 需要通过 stdin 传入 JSON`);
      }
    }

    const { runtime, cred } = await loadRuntime(configFile);
    const request = async (suffix, opts = {}) => {
      const response = await fetcher(`${cred.apiBase}${suffix}`, {
        method: opts.method ?? 'GET',
        headers: {
          authorization: `Bearer ${cred.token}`,
          ...(opts.body ? { 'content-type': 'application/json' } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = String(payload.message ?? `HTTP ${response.status}`).replaceAll(cred.token, '[redacted]');
        const err = new Error(`Slate API ${response.status}: ${msg}`);
        err.payload = payload;
        throw err;
      }
      return payload;
    };

    const invoke = createSlateCommand(request, { cardId: runtime.cardId, projectId: runtime.projectId });
    const result = await invoke(command, rest, inputObj);
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    const code = error.code ?? error.cause?.code;
    const hint = ['EPERM', 'EACCES', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT'].includes(code) ? ` (${code})` : '';
    const msg = error.message || `slate 执行失败${hint}`;
    stderr.write(`${msg}${hint && !msg.includes(hint) ? hint : ''}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.env.SLATE_AGENT_CONFIG ?? path.resolve('.slate/runtime.json'));
}
