import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentAllowedStatus,
  AssistantCardDraft,
  AssistantCardRef,
  AssistantProposalAction,
  AssistantRunResult,
  CardAttachment,
  CardStatus,
  ClaimedAssistantRunPayload,
  DriverType,
  Priority,
} from '@slate/contracts';
import type { BoardApi } from './api.js';
import type { CliDriver } from './drivers/index.js';
import { local, resolveUserPath } from './local.js';

const VALID_PRIORITIES = new Set<Priority>(['high', 'medium', 'low']);
const VALID_AGENT_STATUSES = new Set<AgentAllowedStatus>(['todo', 'doing', 'review']);
const VALID_STATUSES = new Set<CardStatus>(['todo', 'doing', 'review', 'done']);

function formatAssistantAttachments(attachments: CardAttachment[] | undefined): string[] {
  if (!attachments || attachments.length === 0) return [];
  return [
    `用户随本次请求附带了 ${attachments.length} 个本机附件（请优先查看这些图片或读取文件内容，再据此生成标题、任务文档与清单）：\n${attachments
      .map(
        (a, idx) =>
          `${idx + 1}. [${a.kind === 'image' ? '图片' : '文件'}] ${a.filename}（${a.mimeType}，${a.sizeBytes} bytes）-> ${a.localPath}`,
      )
      .join('\n')}`,
  ];
}

export function buildAssistantPrompt(
  payload: ClaimedAssistantRunPayload,
  agentName: string,
  driver: DriverType,
  attachmentsOverride?: CardAttachment[],
): string {
  const { run, project, cards, agents } = payload;
  const effectiveAttachments = attachmentsOverride ?? payload.attachments ?? [];
  const compactCards = cards.map(c => ({
    id: c.id,
    title: c.title,
    status: c.status,
    priority: c.priority,
    tags: c.tags,
    bodyPreview: c.bodyPreview.slice(0, 180),
    checklist: `${c.checklistDone}/${c.checklistTotal}`,
    participants: c.participants.map(p => ({
      name: p.agentName,
      processing: p.processing,
      activityText: p.activityText,
    })),
    updatedAt: c.updatedAt,
  }));
  const compactAgents = agents.map(a => ({ id: a.id, name: a.name, driver: a.driver, online: a.online }));

  const common = [
    `你是 Slate 看板的项目级助手「${agentName}」（驱动：${driver}）。`,
    '【严格约束】本轮为只读分析与草稿建议模式：',
    '1. 绝对不要修改任何本地文件，不要运行 git 写操作，也不要调用 `slate` CLI 写入看板。',
    '2. 输出分为两段（使用简体中文，简洁克制）：先直接输出给人阅读的中文正文（不要加额外标题前缀），最后紧跟一个 ```slate-json ... ``` 代码块放结构化数据。',
    `项目信息：${JSON.stringify({ id: project.id, name: project.name, description: project.description, hasRootPath: Boolean(project.rootPath) })}`,
    `在线与已注册 Agent：${JSON.stringify(compactAgents)}`,
    run.options.includeExistingCards
      ? `当前项目看板卡片（共 ${compactCards.length} 张）：${JSON.stringify(compactCards)}`
      : '（用户选择本轮不参考现有卡片）',
    run.options.readWorkspace && project.rootPath?.trim()
      ? `你可以只读查看当前工作目录（${resolveUserPath(project.rootPath)}）中的关键代码结构，但严禁写入或修改任何文件。`
      : '本轮不需要扫描代码仓库，直接基于项目与卡片信息完成整理。',
    ...formatAssistantAttachments(effectiveAttachments),
  ];

  const fieldSplitRule = [
    '【字段分工原则（严禁 body 与 checklist 重复）】',
    '- `body`（任务文档）：只写 1~3 句简洁的背景目标与边界约束（为什么做、范围边界、不能动什么）；若无额外约束无需凑字数，**严禁在 body 中罗列具体步骤或复述 checklist**。',
    '- `checklist`（任务清单）：只放可执行、可勾选的具体动作条目（做完一条勾一条），不要写空泛背景或重复目标。',
  ].join('\n');

  if (run.kind === 'card_draft') {
    const multiRule = run.options.allowMultipleCards
      ? '用户明确要求拆分多张卡片：请按独立交付目标输出 2~6 张结构清晰、粒度适中的卡片草稿到 `drafts` 数组，每张卡严格遵循上述 body 与 checklist 分工。'
      : [
          '【单卡优先原则】Slate 的单张卡片已自带「任务文档 + 多条任务清单（checklist）+ 单卡多 Agent 真并行」。',
          '因此请默认只输出 **1 张**结构化卡片到 `drafts`（把同目标下的多步骤拆成 `checklist` 数组，不要把一件事强行拆成多张卡）。',
          '如果用户输入里明显包含多件彼此完全无关、需要独立验收的事项，依然先在 `drafts` 里给 1 张主卡，同时在 `splitSuggestion` 字段用一句话提示（如："检测到 3 件独立事项，可按需切换为拆成 3 张卡"）。',
        ].join('\n');

    return [
      ...common,
      multiRule,
      fieldSplitRule,
      '若发现与现有某张卡片高度相似，在该草稿填写 `duplicateOfCardId`（必须是上面列表中的真实卡片 id）和简短 `duplicateReason`。',
      '若用户意图极其模糊（例如只有两三个字如"优化一下"），可以填写 `clarifyQuestion`（最多 1 个简短追问），但仍必须给出 1 份可编辑草稿。',
      '请先用 1~2 句简洁中文说明你的整理思路（该段文字会实时展示给用户），然后在末尾严格附带如下 ```slate-json 代码块：',
      '```slate-json',
      JSON.stringify(
        {
          clarifyQuestion: '(可选，仅输入明显模糊时填写)',
          splitSuggestion: '(可选，仅检测到多件完全无关事项时填写)',
          drafts: [
            {
              title: '清晰具体的任务标题',
              body: '1~3 句背景目标与边界约束（不列步骤、不重复 checklist）',
              status: 'todo',
              priority: 'medium',
              tags: ['前端'],
              checklist: ['具体可勾选动作一', '具体可勾选动作二'],
              suggestedAgentIds: ['(可选，从上面 Agent 列表中选 id)'],
              duplicateOfCardId: null,
              duplicateReason: '',
            },
          ],
        },
        null,
        2,
      ),
      '```',
      `用户建卡意图：\n${run.prompt}`,
    ].join('\n\n');
  }

  return [
    ...common,
    '请基于当前项目卡片回答用户问题：',
    '- 先直接用精炼、直白的中文写出分析结论（不要废话，该段文字会实时流式展示给用户）。',
    '- 然后在回复末尾附一个 ```slate-json 代码块，包含 `cardRefs`（重点提到的真实卡片 ID）与 `proposals`（需要改卡/建卡/归档时的待确认提案，纯只读问答时返回 `[]`）。',
    fieldSplitRule,
    '末尾结构化块示例：',
    '```slate-json',
    JSON.stringify(
      {
        cardRefs: [{ cardId: '真实卡片UUID', title: '卡片标题', status: 'doing', note: '简短标注' }],
        proposals: [
          {
            id: 'p1',
            type: 'archive_card',
            cardId: '真实卡片UUID',
            cardTitle: '卡片标题',
            summary: '归档已完成卡片《xxx》',
          },
          {
            id: 'p2',
            type: 'update_card',
            cardId: '真实卡片UUID',
            cardTitle: '卡片标题',
            summary: '将《xxx》调整为高优先',
            patch: { priority: 'high' },
          },
          {
            id: 'p3',
            type: 'create_card',
            summary: '新建子卡《xxx》',
            draft: {
              title: '子卡标题',
              body: '1~2 句目标与边界约束（不重复 checklist）',
              status: 'todo',
              priority: 'medium',
              tags: ['前端'],
              checklist: ['具体可勾选动作一'],
              suggestedAgentIds: [],
              parentId: null,
            },
            mentions: [],
            skipDefaultAgent: false,
          },
        ],
      },
      null,
      2,
    ),
    '```',
    `用户请求（preset=${run.preset ?? 'custom'}）：\n${run.prompt}`,
  ].join('\n\n');
}

const FENCE_START_RE = /```(?:slate-json|json)\b/i;

export function extractVisibleStreamState(raw: string): {
  text: string;
  stage: 'streaming' | 'structuring';
} {
  const trimmedStart = raw.trimStart();
  if (!trimmedStart) return { text: '', stage: 'streaming' };
  if (trimmedStart.startsWith('{') || FENCE_START_RE.test(trimmedStart.slice(0, 16))) {
    return { text: '', stage: 'structuring' };
  }

  const fenceMatch = FENCE_START_RE.exec(raw);
  if (fenceMatch) {
    return {
      text: raw.slice(0, fenceMatch.index).trimEnd(),
      stage: 'structuring',
    };
  }

  // Avoid flashing partial fence prefixes like "```", "```s", "```slate-j" while streaming
  const safe = raw.replace(
    /(?:\r?\n)?`{1,3}(?:s(?:l(?:a(?:t(?:e(?:-j(?:s(?:o(?:n)?)?)?)?)?)?)?)?|j(?:s(?:o(?:n)?)?)?)?$/i,
    '',
  );
  return {
    text: safe.trimEnd(),
    stage: 'streaming',
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = [...trimmed.matchAll(/```(?:slate-json|json)?\s*([\s\S]*?)```/gi)];
  for (let i = fenced.length - 1; i >= 0; i--) {
    const candidate = fenced[i]?.[1]?.trim();
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* try next block */
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* fallback below */
    }
  }
  return null;
}

function resolveAgentIds(raw: unknown, agents: ClaimedAssistantRunPayload['agents']): string[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Set(agents.map(a => a.id));
  const byName = new Map(agents.map(a => [a.name.toLowerCase(), a.id]));
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().replace(/^@/, '');
    if (byId.has(clean)) out.push(clean);
    else {
      const found = byName.get(clean.toLowerCase());
      if (found) out.push(found);
    }
  }
  return Array.from(new Set(out)).slice(0, 10);
}

function sanitizeDraft(
  raw: unknown,
  cardsById: Map<string, ClaimedAssistantRunPayload['cards'][number]>,
  agents: ClaimedAssistantRunPayload['agents'],
): AssistantCardDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 200) : '';
  if (!title) return null;

  const body = typeof obj.body === 'string' ? obj.body.trim().slice(0, 50000) : '';
  const status: AgentAllowedStatus =
    typeof obj.status === 'string' && VALID_AGENT_STATUSES.has(obj.status as AgentAllowedStatus)
      ? (obj.status as AgentAllowedStatus)
      : 'todo';
  const priority: Priority =
    typeof obj.priority === 'string' && VALID_PRIORITIES.has(obj.priority as Priority)
      ? (obj.priority as Priority)
      : 'medium';
  const tags = Array.isArray(obj.tags)
    ? Array.from(
        new Set(
          obj.tags
            .filter((t): t is string => typeof t === 'string')
            .map(t => t.trim().slice(0, 40))
            .filter(Boolean),
        ),
      ).slice(0, 20)
    : [];
  const checklist = Array.isArray(obj.checklist)
    ? obj.checklist
        .map(item =>
          typeof item === 'string'
            ? item
            : item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
              ? (item as { text: string }).text
              : '',
        )
        .map(s => s.trim().slice(0, 500))
        .filter(Boolean)
        .slice(0, 50)
    : [];
  const suggestedAgentIds = resolveAgentIds(obj.suggestedAgentIds, agents);
  const parentId = typeof obj.parentId === 'string' && cardsById.has(obj.parentId) ? obj.parentId : null;
  const duplicateOfCardId =
    typeof obj.duplicateOfCardId === 'string' && cardsById.has(obj.duplicateOfCardId) ? obj.duplicateOfCardId : null;
  const duplicateReason =
    duplicateOfCardId && typeof obj.duplicateReason === 'string' && obj.duplicateReason.trim()
      ? obj.duplicateReason.trim().slice(0, 500)
      : undefined;

  return {
    title,
    body,
    status,
    priority,
    tags,
    checklist,
    suggestedAgentIds,
    parentId,
    duplicateOfCardId,
    ...(duplicateReason ? { duplicateReason } : {}),
  };
}

function allocateProposalId(rawId: unknown, usedIds: Set<string>, nextAuto: () => number): string {
  const raw = typeof rawId === 'string' ? rawId.trim().slice(0, 64) : '';
  if (!raw) {
    let candidate = `p-${nextAuto()}`;
    while (usedIds.has(candidate)) {
      candidate = `p-${nextAuto()}`;
    }
    usedIds.add(candidate);
    return candidate;
  }
  if (!usedIds.has(raw)) {
    usedIds.add(raw);
    return raw;
  }
  let suffixIdx = 2;
  while (true) {
    const suffix = `-${suffixIdx++}`;
    const candidate = `${raw.slice(0, 64 - suffix.length)}${suffix}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

export function parseAssistantOutput(rawText: string, payload: ClaimedAssistantRunPayload): AssistantRunResult {
  const cardsById = new Map(payload.cards.map(c => [c.id, c]));
  const parsed = extractJsonObject(rawText);

  if (!parsed) {
    const cleanReply = rawText.trim().slice(0, 50000) || '已完成整理。';
    if (payload.run.kind === 'card_draft') {
      const fallbackTitle =
        payload.run.prompt
          .split(/[\n。！？]/)[0]
          ?.trim()
          .slice(0, 80) || '新建任务';
      return {
        reply: '已整理为草稿，请核对后创建。',
        cardRefs: [],
        drafts: [
          {
            title: fallbackTitle,
            body: cleanReply,
            status: 'todo',
            priority: 'medium',
            tags: [],
            checklist: [],
            suggestedAgentIds: [],
            parentId: null,
            duplicateOfCardId: null,
          },
        ],
        proposals: [],
      };
    }
    return { reply: cleanReply, cardRefs: [], drafts: [], proposals: [] };
  }

  const jsonReply = typeof parsed.reply === 'string' ? parsed.reply.trim().slice(0, 50000) : '';
  const proseBeforeFence = extractVisibleStreamState(rawText).text.trim().slice(0, 50000);
  const reply = jsonReply || proseBeforeFence;
  const clarifyQuestion =
    typeof parsed.clarifyQuestion === 'string' && parsed.clarifyQuestion.trim()
      ? parsed.clarifyQuestion.trim().slice(0, 1000)
      : undefined;
  const splitSuggestion =
    typeof parsed.splitSuggestion === 'string' && parsed.splitSuggestion.trim()
      ? parsed.splitSuggestion.trim().slice(0, 500)
      : undefined;

  const cardRefs: AssistantCardRef[] = [];
  if (Array.isArray(parsed.cardRefs)) {
    const seen = new Set<string>();
    for (const item of parsed.cardRefs) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.cardId === 'string' ? obj.cardId : '';
      const card = cardsById.get(id);
      if (!card || seen.has(id)) continue;
      seen.add(id);
      const note = typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 200) : undefined;
      cardRefs.push({ cardId: card.id, title: card.title, status: card.status, ...(note ? { note } : {}) });
    }
  }

  const drafts: AssistantCardDraft[] = [];
  if (Array.isArray(parsed.drafts)) {
    for (const d of parsed.drafts) {
      const clean = sanitizeDraft(d, cardsById, payload.agents);
      if (clean) drafts.push(clean);
    }
  }
  if (payload.run.kind === 'card_draft' && drafts.length === 0) {
    const fallbackTitle =
      payload.run.prompt
        .split(/[\n。！？]/)[0]
        ?.trim()
        .slice(0, 80) || '新建任务';
    drafts.push({
      title: fallbackTitle,
      body: reply || payload.run.prompt,
      status: 'todo',
      priority: 'medium',
      tags: [],
      checklist: [],
      suggestedAgentIds: [],
      parentId: null,
      duplicateOfCardId: null,
    });
  }

  const proposals: AssistantProposalAction[] = [];
  if (Array.isArray(parsed.proposals)) {
    let idx = 1;
    const usedProposalIds = new Set<string>();
    const nextAuto = () => idx++;
    for (const item of parsed.proposals) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const summary = typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 200) : '';
      if (obj.type === 'archive_card') {
        const card = typeof obj.cardId === 'string' ? cardsById.get(obj.cardId) : undefined;
        if (!card) continue;
        const id = allocateProposalId(obj.id, usedProposalIds, nextAuto);
        proposals.push({
          id,
          type: 'archive_card',
          cardId: card.id,
          cardTitle: card.title,
          summary: summary || `归档卡片《${card.title}》`,
        });
      } else if (obj.type === 'update_card') {
        const card = typeof obj.cardId === 'string' ? cardsById.get(obj.cardId) : undefined;
        const rawPatch = obj.patch && typeof obj.patch === 'object' ? (obj.patch as Record<string, unknown>) : null;
        if (!card || !rawPatch) continue;
        const patch: { title?: string; priority?: Priority; tags?: string[]; status?: CardStatus } = {};
        if (typeof rawPatch.title === 'string' && rawPatch.title.trim())
          patch.title = rawPatch.title.trim().slice(0, 200);
        if (typeof rawPatch.priority === 'string' && VALID_PRIORITIES.has(rawPatch.priority as Priority)) {
          patch.priority = rawPatch.priority as Priority;
        }
        if (Array.isArray(rawPatch.tags)) {
          patch.tags = rawPatch.tags
            .filter((t): t is string => typeof t === 'string')
            .map(t => t.trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 20);
        }
        if (typeof rawPatch.status === 'string' && VALID_STATUSES.has(rawPatch.status as CardStatus)) {
          patch.status = rawPatch.status as CardStatus;
        }
        if (Object.keys(patch).length === 0) continue;
        const id = allocateProposalId(obj.id, usedProposalIds, nextAuto);
        proposals.push({
          id,
          type: 'update_card',
          cardId: card.id,
          cardTitle: card.title,
          summary: summary || `更新卡片《${card.title}》`,
          patch,
        });
      } else if (obj.type === 'create_card') {
        const draft = sanitizeDraft(obj.draft, cardsById, payload.agents);
        if (!draft) continue;
        const mentions = resolveAgentIds(obj.mentions ?? draft.suggestedAgentIds, payload.agents);
        const id = allocateProposalId(obj.id, usedProposalIds, nextAuto);
        proposals.push({
          id,
          type: 'create_card',
          summary: summary || `新建卡片《${draft.title}》`,
          draft,
          mentions,
          skipDefaultAgent: Boolean(obj.skipDefaultAgent),
        });
      }
    }
  }

  return {
    reply: reply || (payload.run.kind === 'card_draft' ? '已整理为可编辑草稿，请核对后创建。' : '已完成看板分析。'),
    ...(clarifyQuestion ? { clarifyQuestion } : {}),
    ...(splitSuggestion ? { splitSuggestion } : {}),
    cardRefs: cardRefs.slice(0, 30),
    drafts: drafts.slice(0, 20),
    proposals: proposals.slice(0, 30),
  };
}

export class AssistantRunner {
  private active?: { runId: string; controller: AbortController; promise: Promise<void> };
  private dirty = false;
  private stopped = false;

  constructor(
    private readonly api: Pick<BoardApi, 'claimAssistantRun' | 'reportAssistantRunProgress'> &
      Partial<Pick<BoardApi, 'streamAssistantRun'>>,
    private readonly driver: CliDriver,
    private readonly options: {
      agentId: string;
      agentName: string;
      recordsDir: string;
      onAuthChanged?: () => void;
      log?: (msg: string) => void;
    },
  ) {}

  private log(msg: string) {
    this.options.log?.(`[${this.options.agentName}] ${msg}`);
  }

  trigger() {
    if (this.stopped) return;
    this.dirty = true;
    if (this.active) return;
    void this.drain();
  }

  abortRun(runId: string) {
    if (this.active && this.active.runId === runId) {
      this.log(`收到取消指令，中止助手任务 ${runId.slice(0, 8)}`);
      this.active.controller.abort();
    }
  }

  private async drain() {
    while (this.dirty && !this.stopped && !this.active) {
      this.dirty = false;
      let claimed: ClaimedAssistantRunPayload | null = null;
      try {
        const res = await this.api.claimAssistantRun();
        claimed = res.claimed;
      } catch (err) {
        this.log(`拉取助手任务失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!claimed) return;

      const controller = new AbortController();
      const promise = this.execute(claimed, controller.signal)
        .catch(err => {
          this.log(`助手任务执行异常：${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          this.active = undefined;
          if (this.dirty && !this.stopped) void this.drain();
        });
      this.active = { runId: claimed.run.id, controller, promise };
      await promise;
      this.dirty = true;
    }
  }

  private async execute(payload: ClaimedAssistantRunPayload, signal: AbortSignal) {
    const { run, project } = payload;
    this.log(`开始处理项目助手任务 ${run.id.slice(0, 8)} (${run.kind})`);

    // Use read-only workspace when requested and valid; otherwise isolated empty dir (no slate CLI on PATH!).
    const fallbackDir = path.join(local, 'assistant-sandbox', project.id);
    await mkdir(fallbackDir, { recursive: true, mode: 0o700 });
    const emptyBinDir = path.join(local, 'assistant-empty-bin');
    await mkdir(emptyBinDir, { recursive: true, mode: 0o700 });

    const resolvedRoot = project.rootPath?.trim() ? resolveUserPath(project.rootPath) : '';
    const workDir = run.options.readWorkspace && resolvedRoot && existsSync(resolvedRoot) ? resolvedRoot : fallbackDir;

    // When running inside the isolated assistant sandbox, stage read-only copies inside workDir
    // so sandboxed CLIs (e.g. Claude Code in acceptEdits mode) can read them without directory prompts.
    const rawAttachments = payload.attachments ?? [];
    let stagedDir: string | null = null;
    let effectiveAttachments = rawAttachments;
    if (workDir === fallbackDir && rawAttachments.length > 0) {
      stagedDir = path.join(fallbackDir, 'attachments', run.id);
      await mkdir(stagedDir, { recursive: true, mode: 0o700 });
      effectiveAttachments = await Promise.all(
        rawAttachments.map(async (att, idx) => {
          if (!att.localPath || !existsSync(att.localPath)) return att;
          const safeName = `${idx + 1}-${att.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const stagedPath = path.join(stagedDir!, safeName);
          try {
            await copyFile(att.localPath, stagedPath);
            return { ...att, localPath: stagedPath };
          } catch {
            return att;
          }
        }),
      );
    }

    const imagePaths = effectiveAttachments
      .filter(a => a.kind === 'image' && Boolean(a.localPath) && existsSync(a.localPath))
      .map(a => a.localPath);

    const prompt = buildAssistantPrompt(payload, this.options.agentName, this.driver.type, effectiveAttachments);
    const recordFile = path.join(this.options.recordsDir, `assistant-${run.id}.json`);

    let lastPush = 0;
    const pushActivity = (text: string) => {
      const now = Date.now();
      if (now - lastPush < 2000) return;
      lastPush = now;
      void this.api
        .reportAssistantRunProgress(run.id, {
          status: 'running',
          activityText: text.slice(0, 280),
        })
        .catch(() => {});
    };

    let lastStreamPush = 0;
    let lastStreamPayload = '';
    let lastStreamStage: 'streaming' | 'structuring' | null = null;
    let streamTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingStream: { text: string; stage: 'streaming' | 'structuring'; activityText?: string } | null = null;

    const flushStream = () => {
      streamTimer = undefined;
      if (!pendingStream || !this.api.streamAssistantRun || signal.aborted) return;
      const next = pendingStream;
      pendingStream = null;
      const key = `${next.stage}:${next.text}`;
      if (key === lastStreamPayload) return;
      lastStreamPayload = key;
      lastStreamPush = Date.now();
      void this.api.streamAssistantRun(run.id, next).catch(() => {});
    };

    const pushDelta = (rawAccumulated: string) => {
      if (!this.api.streamAssistantRun || signal.aborted) return;
      const visible = extractVisibleStreamState(rawAccumulated);
      const activityText =
        visible.stage === 'structuring'
          ? run.kind === 'card_draft'
            ? '正在组装可编辑草稿与任务清单…'
            : '正在整理卡片引用与待确认提案…'
          : undefined;
      pendingStream = {
        text: visible.text,
        stage: visible.stage,
        ...(activityText ? { activityText } : {}),
      };
      const stageChanged = visible.stage !== lastStreamStage;
      lastStreamStage = visible.stage;
      const elapsed = Date.now() - lastStreamPush;
      if (stageChanged || elapsed >= 120) {
        if (streamTimer) clearTimeout(streamTimer);
        flushStream();
      } else if (!streamTimer) {
        streamTimer = setTimeout(flushStream, 120 - elapsed);
      }
    };

    const runOnce = (sessionId?: string) =>
      this.driver.run({
        prompt,
        workDir,
        binDir: emptyBinDir,
        signal,
        recordFile,
        sessionId,
        ...(imagePaths.length > 0 ? { imagePaths } : {}),
        streamPartial: true,
        onSessionStarted: async sid => {
          await this.api.reportAssistantRunProgress(run.id, { status: 'running', sessionId: sid }).catch(() => {});
        },
        onActivity: pushActivity,
        onDelta: pushDelta,
      });

    let res: Awaited<ReturnType<typeof runOnce>>;
    try {
      res = await runOnce(run.sessionId ?? undefined);
      if (run.sessionId && res.resumeUnavailable && !signal.aborted) {
        res = await runOnce(undefined);
      }
    } finally {
      if (streamTimer) clearTimeout(streamTimer);
      if (stagedDir) await rm(stagedDir, { recursive: true, force: true }).catch(() => {});
    }

    if (res.authFailure) this.options.onAuthChanged?.();

    if (res.aborted) {
      await this.api
        .reportAssistantRunProgress(run.id, { status: 'cancelled', activityText: '已取消' })
        .catch(() => {});
      return;
    }

    if (res.authFailure) {
      await this.api
        .reportAssistantRunProgress(run.id, {
          status: 'failed',
          activityText: '登录状态已失效',
          errorMessage: res.authFailure.loginMessage ?? '本机 CLI 登录已失效，请重新登录后重试',
        })
        .catch(() => {});
      return;
    }

    if (res.outerExit !== 0 || !res.completed) {
      await this.api
        .reportAssistantRunProgress(run.id, {
          status: 'failed',
          activityText: '执行失败',
          errorMessage: res.errorMessage ?? `本地 CLI 退出异常（code=${res.outerExit ?? 'signal'}）`,
        })
        .catch(() => {});
      return;
    }

    const parsed = parseAssistantOutput(res.finalOutput ?? '', payload);
    await this.api
      .reportAssistantRunProgress(run.id, {
        status: 'succeeded',
        activityText: run.kind === 'card_draft' ? '草稿已就绪' : '分析完成',
        ...(res.sessionId ? { sessionId: res.sessionId } : {}),
        result: parsed,
      })
      .catch(() => {});
    this.log(
      `完成助手任务 ${run.id.slice(0, 8)} (drafts=${parsed.drafts.length}, proposals=${parsed.proposals.length})`,
    );
  }

  async stop() {
    this.stopped = true;
    this.active?.controller.abort();
    await this.active?.promise;
  }
}
