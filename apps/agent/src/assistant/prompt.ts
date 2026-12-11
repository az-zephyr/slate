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
    `用户随本次请求附带了 ${attachments.length} 个本机附件（请优先查看这些图片或读取文件内容，再据此生成标题、任务文档与清单）：\n${attachments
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
  options?: { hasReadOnlyCli?: boolean; isResume?: boolean; workspaceAvailable?: boolean },
): string {
  const { run, project, cards, agents } = payload;
  const effectiveAttachments = attachmentsOverride ?? payload.attachments ?? [];
  const hasReadOnlyCli = Boolean(options?.hasReadOnlyCli);
  const isResume = Boolean(options?.isResume);
  const compactAgents = agents.map(a => ({ id: a.id, name: a.name, driver: a.driver, online: a.online }));

  const readOnlyCliRule = hasReadOnlyCli
    ? '1. 仅起草卡片或提案，不要直接动手实现任务：绝对不要修改任何本地文件，不要运行 git 写操作，也不要执行任何写入看板的命令。你可以按需使用 PATH 上的只读 `slate` CLI（仅限 `slate list` / `slate read <cardId>` / `slate events [cursor] [limit] [cardId]` / `slate agents`）深入查看卡片完整正文、评论与待确认项；所有看板变更必须通过最终 `proposals` 交给人确认。'
    : '1. 仅起草卡片或提案，不要直接动手实现任务：绝对不要修改任何本地文件，不要运行 git 写操作，也不要调用 `slate` CLI 写入看板。';

  const cardsContextLine = formatCardsContext(cards, {
    includeExistingCards: run.options.includeExistingCards,
    hasReadOnlyCli,
    isResume,
  });

  const hasConfiguredRoot = Boolean(project.rootPath?.trim());
  const workspaceActive =
    options?.workspaceAvailable !== undefined
      ? Boolean(run.options.readWorkspace && options.workspaceAvailable)
      : Boolean(run.options.readWorkspace && hasConfiguredRoot);
  const workspaceGuidance = workspaceActive
    ? [
        `已开启只读工作区（${resolveUserPath(project.rootPath)}），请按需只读抽查（严禁写入或修改任何文件）：`,
        '- 拆卡规划、定位代码问题、核对技术方案或排查风险时，主动只读查阅相关目录和文件（先定位目录与关键文件再精读），让标题、文档与清单贴合真实代码；',
        '- 纯看板汇总、进度梳理或去重清理等卡片级整理以看板卡片信息为主，仅在需要核对真实实现时按需抽查，避免无意义全仓盲扫拖慢响应。',
      ].join('\n')
    : run.options.readWorkspace && hasConfiguredRoot
      ? `项目配置的本地目录（${resolveUserPath(project.rootPath)}）当前不存在或不可访问，本轮无法查阅仓库代码；请仅基于项目与卡片信息整理，并提醒用户检查项目目录配置。`
      : '本轮不需要扫描代码仓库，直接基于项目与卡片信息完成整理。';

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
    '【字段分工原则（严禁 body 与 checklist 重复）】',
    '- `body`（任务活文档）：沉淀目标背景、边界约束与关键取舍（起草阶段写 1~3 句简洁背景目标与边界约束即可，执行期再按需补充设计取舍与验证结论）；若无额外约束无需凑字数，**严禁在 body 中罗列具体步骤或复述 checklist**。',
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
