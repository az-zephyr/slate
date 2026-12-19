import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureWorktree, isGitRepoWithCommit, resolveCardWorktreeTarget, resolveUserPath } from './git-worktree.mjs';
import {
  compactCardListResponse,
  compactCardMutation,
  compactEventsPage,
  compactOutputMutation,
  compactReadCard,
} from './slate-cli-compact.mjs';
import { formatApiError, formatUsage, resolveHelp } from './slate-cli-help.mjs';

export { formatApiError, formatUsage };

const ALLOWED_STATUSES = new Set(['todo', 'doing', 'review']);
const LIST_STATUSES = new Set(['todo', 'doing', 'review', 'done']);
const READ_ONLY_COMMANDS = new Set(['list', 'read', 'show', 'events', 'agents']);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const DEFAULT_READ_EVENT_LIMIT = 30;
const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 200;

function assertWritable(defaults, command) {
  if (defaults.readOnly && !READ_ONLY_COMMANDS.has(command)) {
    throw new Error(
      `只读模式下禁止执行 \`slate ${command}\`；当前仅允许只读查询命令：list, read, events, agents。如需修改看板，请在最终 \`\`\`slate-json\`\`\` 代码块的 proposals 中提出待确认提案。`,
    );
  }
}

function parseReadArgs(argv, defaultCardId) {
  let cardId;
  let eventLimit = DEFAULT_READ_EVENT_LIMIT;
  let withRevisions = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--with-revisions') {
      withRevisions = true;
    } else if (token === '--events') {
      const raw = argv[i + 1];
      if (!raw) throw new Error('参数 --events 缺少值（需为 0~200 的整数）');
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
        throw new Error('参数 --events 必须是 0~200 之间的整数');
      }
      eventLimit = parsed;
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`不支持的 read 参数：${token}（运行 slate read --help 查看用法）`);
    } else if (!cardId) {
      cardId = token;
    } else {
      throw new Error(`多余的 read 参数：${token}（运行 slate read --help 查看用法）`);
    }
  }

  const targetCardId = cardId ?? defaultCardId;
  if (!targetCardId) throw new Error('请提供 cardId（用法：slate read <cardId>）');
  return { cardId: targetCardId, eventLimit, withRevisions };
}

function parseUploadArgs(argv, defaults) {
  let filePath;
  let bindCard = false;
  let bindCardId;
  let filename;
  let mimeType;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--bind-card' || token === '--card') {
      bindCard = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        bindCardId = next;
        i += 1;
      }
    } else if (token === '--filename') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --filename 缺少值');
      filename = next;
      i += 1;
    } else if (token === '--mime') {
      const next = argv[i + 1];
      if (!next) throw new Error('参数 --mime 缺少值');
      mimeType = next;
      i += 1;
    } else if (token.startsWith('-')) {
      throw new Error(`不支持的 upload 参数：${token}（运行 slate upload --help 查看用法）`);
    } else if (!filePath) {
      filePath = token;
    } else {
      throw new Error(`多余的 upload 参数：${token}（运行 slate upload --help 查看用法）`);
    }
  }

  if (!filePath) {
    throw new Error(
      'upload 用法：slate upload <filePath> [--bind-card [cardId]] [--filename <name>] [--mime <mimeType>]',
    );
  }
  const projectId = defaults.projectId;
  if (!projectId) throw new Error('缺少 projectId');

  const targetCardId = bindCard ? (bindCardId ?? defaults.cardId) : undefined;
  if (bindCard && !targetCardId) {
    throw new Error('使用 --bind-card 时需要提供 cardId（或在卡片上下文中调用）');
  }

  return { filePath, projectId, cardId: targetCardId, filename, mimeType };
}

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

function parseOutputArgs(argv, defaults) {
  let cardId = defaults.cardId;
  let cardIdSet = false;
  let deleteId;
  let filePath;
  let label;
  let summary;
  let filename;
  let mimeType;
  let branch;
  let url;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--delete') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --delete 缺少 outputId');
      deleteId = val;
      i += 1;
    } else if (token === '--file') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --file 缺少文件路径');
      filePath = val;
      i += 1;
    } else if (token === '--label') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --label 缺少名称');
      label = val;
      i += 1;
    } else if (token === '--summary') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --summary 缺少摘要');
      summary = val;
      i += 1;
    } else if (token === '--filename') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --filename 缺少文件名');
      filename = val;
      i += 1;
    } else if (token === '--mime') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --mime 缺少 MIME 类型');
      mimeType = val;
      i += 1;
    } else if (token === '--branch') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --branch 缺少分支名');
      branch = val;
      i += 1;
    } else if (token === '--url') {
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) throw new Error('output --url 缺少链接');
      url = val;
      i += 1;
    } else if (token.startsWith('--')) {
      throw new Error(`不支持的 output 参数：${token}（运行 slate output --help 查看用法）`);
    } else if (!cardIdSet) {
      cardId = token;
      cardIdSet = true;
    } else {
      throw new Error(`多余的 output 参数：${token}（运行 slate output --help 查看用法）`);
    }
  }

  return { cardId, deleteId, filePath, label, summary, filename, mimeType, branch, url };
}

async function uploadLocalFile(request, { filePath, projectId, cardId, filename, mimeType }) {
  const resolvedPath = path.resolve(filePath);
  let info;
  try {
    info = await stat(resolvedPath);
  } catch {
    throw new Error(`找不到要上传的文件：${filePath}`);
  }
  if (!info.isFile()) {
    throw new Error(`上传目标不是普通文件：${filePath}`);
  }
  if (info.size === 0) {
    throw new Error(`附件文件为空，无法上传：${filePath}`);
  }
  if (info.size > MAX_UPLOAD_BYTES) {
    throw new Error(`单个附件不能超过 ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))}MB（当前 ${info.size} bytes）`);
  }

  const content = await readFile(resolvedPath);
  const qs = new URLSearchParams({
    projectId,
    filename: filename ?? path.basename(resolvedPath),
  });
  if (cardId) qs.set('cardId', cardId);
  if (mimeType) qs.set('mimeType', mimeType);

  return request(`/attachments?${qs.toString()}`, {
    method: 'POST',
    rawBody: content,
    contentType: mimeType ?? 'application/octet-stream',
  });
}

export function createSlateCommand(request, defaults) {
  return async (command, argv = [], inputObj = undefined) => {
    assertWritable(defaults, command);

    if (command === 'list') {
      const qs = new URLSearchParams();
      if (defaults.projectId) qs.set('projectId', defaults.projectId);
      let limit = DEFAULT_LIST_LIMIT;
      let offset = 0;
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
        else if (flag === '--limit') {
          const parsed = Number(val);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIST_LIMIT) {
            throw new Error(`list --limit 必须是 1~${MAX_LIST_LIMIT} 之间的整数`);
          }
          limit = parsed;
        } else if (flag === '--offset') {
          const parsed = Number(val);
          if (!Number.isInteger(parsed) || parsed < 0) {
            throw new Error('list --offset 必须是非负整数');
          }
          offset = parsed;
        } else throw new Error(`不支持的 list 参数：${flag}`);
      }
      const res = await request(`/cards?${qs.toString()}`);
      return compactCardListResponse(res, { limit, offset });
    }

    if (command === 'read' || command === 'show') {
      const { cardId, eventLimit, withRevisions } = parseReadArgs(argv, defaults.cardId);
      const qs = new URLSearchParams({
        includeRevisions: withRevisions ? 'true' : 'false',
        eventLimit: String(eventLimit),
      });
      return compactReadCard(await request(`/cards/${cardId}?${qs.toString()}`), { withRevisions });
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
      return compactEventsPage(await request(`/events?${qs.toString()}`), { cardScoped: Boolean(cardId) });
    }

    if (command === 'agents') {
      if (argv[0] === 'spawn') {
        if (defaults.readOnly) {
          throw new Error(
            '只读模式下禁止执行 `slate agents spawn`；当前仅允许只读查询命令：list, read, events, agents。',
          );
        }
        const body = inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj) ? { ...inputObj } : {};
        for (let i = 1; i < argv.length; i += 1) {
          const token = argv[i];
          if (token === '--driver') {
            const val = argv[i + 1];
            if (!val || val.startsWith('--')) throw new Error('agents spawn --driver 缺少值');
            body.driver = val;
            i += 1;
          } else if (token === '--name') {
            const val = argv[i + 1];
            if (!val || val.startsWith('--')) throw new Error('agents spawn --name 缺少值');
            body.name = val;
            i += 1;
          } else if (token === '--project') {
            const val = argv[i + 1];
            if (!val || val.startsWith('--')) throw new Error('agents spawn --project 缺少值');
            body.projectId = val;
            i += 1;
          } else {
            throw new Error(`不支持的 agents spawn 参数：${token}（运行 slate agents --help 查看用法）`);
          }
        }
        const res = await request('/agents/spawn', { method: 'POST', body });
        if (!res?.agent) return res;
        return {
          agent: {
            id: res.agent.id,
            name: res.agent.name,
            driver: res.agent.driver,
            projectId: res.agent.projectId ?? null,
            enabled: res.agent.enabled,
            online: res.agent.online,
            loginState: res.agent.loginState,
          },
          started: Boolean(res.started),
          ...(res.message ? { message: res.message } : {}),
        };
      }

      let onlineOnly = false;
      for (const flag of argv) {
        if (flag === '--online') onlineOnly = true;
        else throw new Error(`不支持的 agents 参数：${flag}（运行 slate agents --help 查看用法）`);
      }
      const qs = new URLSearchParams();
      if (defaults.projectId) qs.set('projectId', defaults.projectId);
      const suffix = qs.size > 0 ? `/agents?${qs.toString()}` : '/agents';
      const res = await request(suffix);
      if (!res || !Array.isArray(res.agents)) return res;
      const filtered = onlineOnly ? res.agents.filter(a => a.online && a.enabled !== false) : res.agents;
      return {
        agents: filtered.map(a => ({
          id: a.id,
          name: a.name,
          driver: a.driver,
          enabled: a.enabled,
          online: a.online,
          loginState: a.loginState,
          activeCards: Array.isArray(a.activeCards) ? a.activeCards : [],
        })),
      };
    }

    if (command === 'create') {
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('create 需要从 stdin 传入 JSON 对象（至少包含 title）');
      }
      const body = { projectId: defaults.projectId, ...inputObj };
      if (!body.projectId) throw new Error('缺少 projectId');
      return compactCardMutation(await request('/cards', { method: 'POST', body }));
    }

    if (command === 'update') {
      const cardId = argv[0] ?? defaults.cardId;
      if (!cardId) throw new Error('请提供 cardId');
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj)) {
        throw new Error('update 需要从 stdin 传入 JSON 对象');
      }
      return compactCardMutation(await request(`/cards/${cardId}`, { method: 'PATCH', body: inputObj }));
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
      const hasText = typeof inputObj?.text === 'string' && inputObj.text.trim().length > 0;
      const hasAttachments = Array.isArray(inputObj?.attachmentIds) && inputObj.attachmentIds.length > 0;
      if (!inputObj || typeof inputObj !== 'object' || Array.isArray(inputObj) || (!hasText && !hasAttachments)) {
        throw new Error('comment 需要从 stdin 传入 {"text":"..."} 或 {"attachmentIds":["..."]}');
      }
      return request(`/cards/${cardId}/comments`, { method: 'POST', body: inputObj });
    }

    if (command === 'output') {
      const parsed = parseOutputArgs(argv, defaults);
      if (!parsed.cardId) throw new Error('请提供 cardId');

      if (parsed.deleteId) {
        if (parsed.filePath) {
          throw new Error('output --delete 不能与 --file 同时使用');
        }
        return compactOutputMutation(
          await request(`/cards/${parsed.cardId}/outputs/${encodeURIComponent(parsed.deleteId)}`, {
            method: 'DELETE',
          }),
        );
      }

      if (parsed.filePath) {
        if (!defaults.projectId) throw new Error('缺少 projectId，无法上传产出文件');
        const uploaded = await uploadLocalFile(request, {
          filePath: parsed.filePath,
          projectId: defaults.projectId,
          filename: parsed.filename,
          mimeType: parsed.mimeType,
        });
        const baseInput = inputObj && typeof inputObj === 'object' && !Array.isArray(inputObj) ? inputObj : {};
        const explicitLabel =
          parsed.label?.trim() || (typeof baseInput.label === 'string' && baseInput.label.trim()) || '';
        const body = {
          ...baseInput,
          ...(explicitLabel ? { label: explicitLabel } : {}),
          attachmentId: uploaded.id,
          ...(parsed.summary ? { summary: parsed.summary } : {}),
          ...(parsed.branch ? { branch: parsed.branch } : {}),
          ...(parsed.url ? { url: parsed.url } : {}),
        };
        return compactOutputMutation(await request(`/cards/${parsed.cardId}/outputs`, { method: 'POST', body }));
      }

      const hasOutputIdentity =
        inputObj &&
        typeof inputObj === 'object' &&
        !Array.isArray(inputObj) &&
        ['filename', 'label', 'attachmentId', 'path', 'branch', 'url'].some(
          key => typeof inputObj[key] === 'string' && inputObj[key].trim().length > 0,
        );
      if (!hasOutputIdentity) {
        throw new Error(
          'output 需要从 stdin 传入含 filename/label/attachmentId/path/branch/url 之一的 JSON，或使用 --file <本地文件>',
        );
      }
      return compactOutputMutation(
        await request(`/cards/${parsed.cardId}/outputs`, { method: 'POST', body: inputObj }),
      );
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

    if (command === 'upload') {
      const { filePath, projectId, cardId, filename, mimeType } = parseUploadArgs(argv, defaults);
      const uploaded = await uploadLocalFile(request, { filePath, projectId, cardId, filename, mimeType });
      return {
        ...uploaded,
        hint: cardId
          ? '已直接挂载到卡片输入附件区。'
          : '已上传未绑定附件：可将 id 填入 slate comment 的 attachmentIds 数组作为评论附图、slate output 的 attachmentId 作为产出文件，或 slate create 的 attachmentIds；如需直接挂载到当前卡片资料区，请加 --bind-card。',
      };
    }

    if (command === 'worktree') {
      if (argv[0]?.startsWith('-')) {
        throw new Error(`不支持的 worktree 参数：${argv[0]}（运行 slate worktree --help 查看用法）`);
      }
      if (argv.length > 1) {
        throw new Error(`多余的 worktree 参数：${argv[1]}（运行 slate worktree --help 查看用法）`);
      }
      const targetCardId = argv[0] ?? defaults.cardId;
      if (!targetCardId) throw new Error('请提供 cardId（用法：slate worktree [cardId]）');
      const currentWorkDir = defaults.workDir ?? process.cwd();

      let { projectRoot: rawRootPath, parallelMode } = defaults;
      if ((rawRootPath === undefined || (rawRootPath && parallelMode === undefined)) && defaults.projectId) {
        const project = await request(`/projects/${defaults.projectId}`);
        rawRootPath ??= project?.rootPath ?? null;
        parallelMode ??= project?.parallelMode;
      }

      if (!rawRootPath || !String(rawRootPath).trim()) {
        return {
          ok: false,
          reason: 'no_root_path',
          workDir: currentWorkDir,
          hint: '当前项目未绑定本机目录，无法创建 Git worktree；当前工作目录为独立沙箱目录。',
        };
      }

      const projectRoot = resolveUserPath(String(rawRootPath));
      if (parallelMode === 'shared') {
        return {
          ok: false,
          reason: 'shared_mode',
          workDir: projectRoot,
          projectRoot,
          hint: '当前项目隔离模式为 shared（直接作用于项目原目录），无需创建独立 worktree。',
        };
      }

      if (!isGitRepoWithCommit(projectRoot)) {
        return {
          ok: false,
          reason: 'not_git_repo',
          workDir: currentWorkDir,
          projectRoot,
          hint: '项目目录不是含提交历史的 Git 仓库，无法创建 worktree；当前工作目录为卡片专属隔离目录，项目原目录可只读查阅。',
        };
      }

      const { worktreeDir, branch } = resolveCardWorktreeTarget(projectRoot, { cardId: targetCardId });
      const result = await ensureWorktree(projectRoot, worktreeDir, branch);
      if (!result.ok) throw new Error(result.error);

      await request(`/cards/${targetCardId}/processing`, {
        method: 'POST',
        body: {
          workDir: result.workDir,
          branch: result.branch,
          activityText: result.created ? `已创建独立分支 ${result.branch}` : `已复用独立分支 ${result.branch}`,
        },
      });

      return {
        ok: true,
        workDir: result.workDir,
        branch: result.branch,
        created: result.created,
        projectRoot,
      };
    }

    throw new Error(
      `未知 slate 子命令：${command}。可用命令：list, read, events, agents, create, update, status, comment, output, ask, upload, worktree（运行 slate --help 查看说明）`,
    );
  };
}

export async function loadRuntime(configFile) {
  const configInfo = await stat(configFile);
  if (!configInfo.isFile()) {
    throw new Error('运行配置必须是本机普通文件');
  }
  const runtime = JSON.parse(await readFile(configFile, 'utf8'));
  const credInfo = await stat(runtime.credentialFile);
  if (!credInfo.isFile()) {
    throw new Error('凭据文件必须是本机普通文件');
  }
  const cred = JSON.parse(await readFile(runtime.credentialFile, 'utf8'));
  const base = new URL(cred.apiBase);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error('仅允许连接本机回环 Slate API');
  }
  return { runtime, cred };
}

async function detectReadOnlyHint(configFile) {
  try {
    const info = await stat(configFile);
    if (!info.isFile()) return false;
    const parsed = JSON.parse(await readFile(configFile, 'utf8'));
    return Boolean(parsed?.readOnly);
  } catch {
    return false;
  }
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
      const readOnly = await detectReadOnlyHint(configFile);
      stdout.write(`${formatUsage(readOnly)}\n`);
      return 0;
    }

    if (rest.includes('--help') || rest.includes('-h')) {
      const help = resolveHelp(command);
      if (help) {
        stdout.write(`${help}\n`);
        return 0;
      }
      throw new Error(
        `未知 slate 子命令：${command}。可用命令：list, read, events, agents, create, update, status, comment, output, ask, upload, worktree（运行 slate --help 查看说明）`,
      );
    }

    const { runtime, cred } = await loadRuntime(configFile);
    const defaults = {
      cardId: runtime.cardId,
      projectId: runtime.projectId,
      agentId: runtime.agentId ?? cred.agentId,
      driver: runtime.driver ?? cred.driver,
      projectRoot: runtime.projectRoot,
      parallelMode: runtime.parallelMode,
      workDir: runtime.workDir,
      readOnly: Boolean(runtime.readOnly),
    };
    assertWritable(defaults, command);

    let inputObj;
    const outputUsesFile = command === 'output' && rest.includes('--file');
    const outputDeletes = command === 'output' && rest.includes('--delete');
    const needsStdin =
      ['create', 'update', 'comment', 'ask'].includes(command) ||
      (command === 'output' && !outputUsesFile && !outputDeletes);
    const optionalStdin = (command === 'status' || outputUsesFile) && !stdin.isTTY;
    if (needsStdin || optionalStdin) {
      let raw = '';
      for await (const chunk of stdin) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 512 * 1024) throw new Error('stdin JSON 过大（上限 512KB）');
      }
      if (raw.trim()) {
        try {
          inputObj = JSON.parse(raw);
        } catch {
          throw new Error(`stdin 必须是合法的 JSON 对象（运行 slate ${command} --help 查看示例）`);
        }
      } else if (needsStdin) {
        throw new Error(`${command} 需要通过 stdin 传入 JSON（运行 slate ${command} --help 查看示例）`);
      }
    }

    const request = async (suffix, opts = {}) => {
      const isRaw = opts.rawBody !== undefined;
      const response = await fetcher(`${cred.apiBase}${suffix}`, {
        method: opts.method ?? 'GET',
        headers: {
          authorization: `Bearer ${cred.token}`,
          ...(isRaw
            ? { 'content-type': opts.contentType ?? 'application/octet-stream' }
            : opts.body
              ? { 'content-type': 'application/json' }
              : {}),
        },
        body: isRaw ? opts.rawBody : opts.body ? JSON.stringify(opts.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(isRaw ? 60_000 : 15_000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const err = new Error(formatApiError(response.status, payload, cred.token, command));
        err.payload = payload;
        throw err;
      }
      return payload;
    };

    const invoke = createSlateCommand(request, defaults);
    const result = await invoke(command, rest, inputObj);
    const serialized = stdout.isTTY ? JSON.stringify(result, null, 2) : JSON.stringify(result);
    stdout.write(`${serialized}\n`);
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
