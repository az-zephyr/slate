import type { CardAttachment, CardStatus, CardSummary, ClaimedAssistantRunPayload, DriverType } from '@slate/contracts';
import { resolveUserPath } from '../local.js';

export const ASSISTANT_INLINE_CARD_LIMIT = 30;

const STATUS_DISPLAY_ORDER: Record<CardStatus, number> = {
  doing: 0,
  review: 1,
  todo: 2,
  done: 3,
};

function formatAssistantAttachments(attachments: CardAttachment[] | undefined): string[] {
  if (!attachments || attachments.length === 0) return [];
  return [
    `用户随本次请求附带了 ${attachments.length} 个本机附件：\n${attachments
      .map(
        (a, idx) =>
          `${idx + 1}. [${a.kind === 'image' ? '图片' : '文件'}] ${a.filename}（${a.mimeType}，${a.sizeBytes} bytes）-> ${a.localPath}`,
      )
      .join('\n')}`,
  ];
}

function summarizeBoardOverview(cards: CardSummary[]): string {
  const counts: Record<CardStatus, number> = { todo: 0, doing: 0, review: 0, done: 0 };
  let pendingDecisions = 0;
  for (const c of cards) {
    counts[c.status] += 1;
    pendingDecisions += c.pendingDecisionCount;
  }
  const decisionSuffix = pendingDecisions > 0 ? `，待确认决策 ${pendingDecisions} 项` : '';
  return `共 ${cards.length} 张（todo ${counts.todo} / doing ${counts.doing} / review ${counts.review} / done ${counts.done}${decisionSuffix}）`;
}

function selectPriorityCards(cards: CardSummary[], limit: number): CardSummary[] {
  return [...cards]
    .sort((a, b) => {
      const rankDiff = STATUS_DISPLAY_ORDER[a.status] - STATUS_DISPLAY_ORDER[b.status];
      if (rankDiff !== 0) return rankDiff;
      return b.updatedAt.localeCompare(a.updatedAt);
    })
    .slice(0, limit);
}

function formatCardsContext(
  cards: CardSummary[],
  options: { includeExistingCards: boolean; hasReadOnlyCli: boolean; isResume: boolean },
): string {
  if (!options.includeExistingCards) {
    return '（用户选择本轮不参考现有卡片）';
  }

  const overview = summarizeBoardOverview(cards);

  if (options.isResume) {
    return options.hasReadOnlyCli
      ? `这是同一助手会话的续跑（不再重复灌入全量卡片列表）。当前看板概览：${overview}。如需核对最新卡片变动、筛选列表或查看单卡详情，请按需使用只读 \`slate list\` / \`slate read <cardId>\`。`
      : `这是同一助手会话的续跑（沿用上一轮卡片上下文，不再重复灌入全量卡片列表）。当前看板概览：${overview}。`;
  }

  if (cards.length <= ASSISTANT_INLINE_CARD_LIMIT) {
    const compactCards = cards.map(c => ({
      id: c.id,
      title: c.title,
      status: c.status,
      priority: c.priority,
      tags: c.tags,
      ...(c.bodyPreview ? { bodyPreview: c.bodyPreview.slice(0, 180) } : {}),
      checklist: `${c.checklistDone}/${c.checklistTotal}`,
      ...(c.pendingDecisionCount > 0 ? { pendingDecisions: c.pendingDecisionCount } : {}),
      ...(c.participants.length > 0
        ? {
            participants: c.participants.map(p => ({
              name: p.agentName,
              processing: p.processing,
              activityText: p.activityText,
            })),
          }
        : {}),
      updatedAt: c.updatedAt,
    }));
    return `当前项目看板卡片（${overview}）：${JSON.stringify(compactCards)}`;
  }

  const indexedCards = selectPriorityCards(cards, ASSISTANT_INLINE_CARD_LIMIT).map(c => {
    const runningAgents = c.participants.filter(p => p.processing).map(p => p.agentName);
    return {
      id: c.id,
      title: c.title,
      status: c.status,
      priority: c.priority,
      tags: c.tags,
      checklist: `${c.checklistDone}/${c.checklistTotal}`,
      ...(c.pendingDecisionCount > 0 ? { pendingDecisions: c.pendingDecisionCount } : {}),
      ...(runningAgents.length > 0 ? { runningAgents } : {}),
    };
  });
  const omittedCount = cards.length - indexedCards.length;
  const drilldownHint = options.hasReadOnlyCli
    ? '请按需使用只读 `slate list --status/--search/--tag/--limit/--offset` 筛选其余卡片，并用 `slate read <cardId>` 查看单卡完整正文、清单与评论。'
    : '其余卡片已省略；请优先基于概览与优先索引回答，或建议用户缩小范围。';
  return [
    `当前项目看板概览：${overview}。为避免一次性塞入过多上下文，以下仅展示优先关注的 ${indexedCards.length} 张精简索引（省略其余 ${omittedCount} 张）；${drilldownHint}`,
    `优先卡片索引：${JSON.stringify(indexedCards)}`,
  ].join('\n');
}

export function buildAssistantPrompt(
  payload: ClaimedAssistantRunPayload,
  agentName: string,
  driver: DriverType,
  attachmentsOverride?: CardAttachment[],
  options?: { hasReadOnlyCli?: boolean; isResume?: boolean },
): string {
  const { run, project, cards, agents } = payload;
  const effectiveAttachments = attachmentsOverride ?? payload.attachments ?? [];
  const hasReadOnlyCli = Boolean(options?.hasReadOnlyCli);
  const isResume = Boolean(options?.isResume);
  const compactAgents = agents.map(a => ({ id: a.id, name: a.name, driver: a.driver, online: a.online }));

  const targetField = run.kind === 'card_draft' ? '`drafts`' : '`proposals`';
  const readOnlyCliRule = hasReadOnlyCli
    ? `1. 本轮为只读模式：禁止修改任何本地文件、执行 git 写操作或写入看板。PATH 上提供只读 \`slate\` CLI（仅开放 \`slate list\` / \`slate read <cardId>\` / \`slate events [cursor] [limit] [cardId]\` / \`slate agents\`），可按需查阅卡片详情与历史；所有看板草稿或变更建议须通过末尾 \`slate-json\` 中的 ${targetField} 交由用户确认。`
    : '1. 本轮为只读模式：禁止修改任何本地文件、执行 git 写操作或调用 `slate` CLI 写入看板。';

  const cardsContextLine = formatCardsContext(cards, {
    includeExistingCards: run.options.includeExistingCards,
    hasReadOnlyCli,
    isResume,
  });

  const workspaceGuidance =
    run.options.readWorkspace && project.rootPath?.trim()
      ? `工作区状态：已挂载项目目录（${resolveUserPath(project.rootPath)}），仅供只读查阅（严禁写入或修改任何文件）。`
      : '工作区状态：未开启代码目录访问，当前为空沙箱目录，仅基于项目与看板信息作答。';

  const common = [
    `你是 Slate 看板的项目级助手「${agentName}」（驱动：${driver}）。`,
    '【严格约束】本轮为只读分析与草稿建议模式：',
    readOnlyCliRule,
    '2. 输出分为两段（使用简体中文，简洁克制）：先直接输出给人阅读的中文正文（不要加额外标题前缀），最后紧跟一个 ```slate-json ... ``` 代码块放结构化数据。',
    `项目信息：${JSON.stringify({ id: project.id, name: project.name, description: project.description, hasRootPath: Boolean(project.rootPath) })}`,
    `在线与已注册 Agent：${JSON.stringify(compactAgents)}`,
    cardsContextLine,
    workspaceGuidance,
    ...formatAssistantAttachments(effectiveAttachments),
  ];

  const fieldSplitRule = [
    '【卡片字段职责（避免重复）】',
    '- `body`：记录任务背景、目标、范围边界与关键约束/验收标准，不复述 `checklist`。',
    '- `checklist`：记录可执行、可勾选的具体动作条目。',
  ].join('\n');

  if (run.kind === 'card_draft') {
    const multiRule = run.options.allowMultipleCards
      ? '当前为多卡拆分模式（allowMultipleCards=true）：按独立交付目标输出卡片草稿到 `drafts` 数组（最多 20 张）。'
      : '当前为单卡起草模式（allowMultipleCards=false）：前端按单卡草稿视图展示（单卡原生支持正文 + 多条清单 + 多 Agent 并行）。请输出 1 张主卡到 `drafts`；若识别到彼此完全独立、需分别验收的多件事项，可填写 `splitSuggestion` 提示用户切换为多卡拆分。';

    return [
      ...common,
      multiRule,
      fieldSplitRule,
      '若发现与现有某张卡片高度相似，在该草稿填写 `duplicateOfCardId`（必须是上面列表中的真实卡片 id）和简短 `duplicateReason`。',
      '若用户意图极其模糊、强行补全草稿只会臆测需求（例如只有"优化一下"），允许返回 `drafts: []` 并在 `clarifyQuestion` 提出最多 1 个精准追问；若可合理推断主干，则直接给出草稿（也可附带可选 `clarifyQuestion`）。',
      '回复中结构化块之前的中文正文会实时流式展示给用户，末尾须附带如下 ```slate-json 代码块供系统解析：',
      '```slate-json',
      JSON.stringify(
        {
          clarifyQuestion: '(可选，仅输入明显模糊时填写)',
          splitSuggestion: '(可选，仅检测到多件完全无关事项时填写)',
          drafts: [
            {
              title: '清晰具体的任务标题',
              body: '背景目标与边界约束（不重复 checklist）',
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
    '- 结构化块之前的中文正文会实时流式展示给用户（直接输出正文，不加额外标题前缀）。',
    '- 回复末尾附一个 ```slate-json 代码块，包含 `cardRefs`（重点提到的真实卡片 ID）与 `proposals`（需要改卡/建卡/归档时的待确认提案，纯只读问答时返回 `[]`）。',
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
              body: '目标与边界约束（不重复 checklist）',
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
