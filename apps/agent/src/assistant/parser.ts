import type {
  AgentAllowedStatus,
  AssistantCardDraft,
  AssistantCardRef,
  AssistantProposalAction,
  AssistantRunResult,
  CardStatus,
  ClaimedAssistantRunPayload,
  Priority,
} from '@slate/contracts';

const VALID_PRIORITIES = new Set<Priority>(['high', 'medium', 'low']);
const VALID_AGENT_STATUSES = new Set<AgentAllowedStatus>(['todo', 'doing', 'review']);
const VALID_STATUSES = new Set<CardStatus>(['todo', 'doing', 'review', 'done']);
const FENCE_START_RE = /```(?:slate-json|json)\b/i;
const FENCE_START_GLOBAL_RE = /```(?:slate-json|json)\b/gi;
const SLATE_FENCE_START_RE = /```slate-json\b/i;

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

function parseJsonRecord(candidate: string): Record<string, unknown> | null {
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore invalid JSON */
  }
  return null;
}

function extractBraceJsonRecord(text: string): Record<string, unknown> | null {
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  return parseJsonRecord(text.slice(firstBrace, lastBrace + 1));
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = [...trimmed.matchAll(/```(?:slate-json|json)?\s*([\s\S]*?)```/gi)];
  for (let i = fenced.length - 1; i >= 0; i--) {
    const parsed = parseJsonRecord(fenced[i]?.[1] ?? '');
    if (parsed) return parsed;
  }

  // Recover valid JSON from an unclosed ```slate-json / ```json trailer even when earlier prose contains braces.
  const openFences = [...trimmed.matchAll(FENCE_START_GLOBAL_RE)];
  for (let i = openFences.length - 1; i >= 0; i--) {
    const match = openFences[i];
    if (!match || match.index === undefined) continue;
    const afterFence = trimmed.slice(match.index + match[0].length);
    const parsed = extractBraceJsonRecord(afterFence);
    if (parsed) return parsed;
  }

  return extractBraceJsonRecord(trimmed);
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

function buildFallbackDraft(prompt: string, body: string): AssistantCardDraft {
  const fallbackTitle =
    prompt
      .split(/[\n。！？]/)
      .map(part => part.trim())
      .find(Boolean)
      ?.slice(0, 80) || '新建任务';
  return {
    title: fallbackTitle,
    body,
    status: 'todo',
    priority: 'medium',
    tags: [],
    checklist: [],
    suggestedAgentIds: [],
    parentId: null,
    duplicateOfCardId: null,
  };
}

function sanitizeCardRefs(
  rawRefs: unknown,
  cardsById: Map<string, ClaimedAssistantRunPayload['cards'][number]>,
): AssistantCardRef[] {
  if (!Array.isArray(rawRefs)) return [];
  const cardRefs: AssistantCardRef[] = [];
  const seen = new Set<string>();
  for (const item of rawRefs) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.cardId === 'string' ? obj.cardId : '';
    const card = cardsById.get(id);
    if (!card || seen.has(id)) continue;
    seen.add(id);
    const note = typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim().slice(0, 200) : undefined;
    cardRefs.push({ cardId: card.id, title: card.title, status: card.status, ...(note ? { note } : {}) });
  }
  return cardRefs;
}

function sanitizeProposals(
  rawProposals: unknown,
  cardsById: Map<string, ClaimedAssistantRunPayload['cards'][number]>,
  agents: ClaimedAssistantRunPayload['agents'],
): AssistantProposalAction[] {
  if (!Array.isArray(rawProposals)) return [];
  const proposals: AssistantProposalAction[] = [];
  let idx = 1;
  const usedProposalIds = new Set<string>();
  const nextAuto = () => idx++;

  for (const item of rawProposals) {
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
        summary: (summary || `归档卡片《${card.title}》`).slice(0, 200),
      });
    } else if (obj.type === 'update_card') {
      const card = typeof obj.cardId === 'string' ? cardsById.get(obj.cardId) : undefined;
      const rawPatch = obj.patch && typeof obj.patch === 'object' ? (obj.patch as Record<string, unknown>) : null;
      if (!card || !rawPatch) continue;
      const patch: { title?: string; priority?: Priority; tags?: string[]; status?: CardStatus } = {};
      if (typeof rawPatch.title === 'string' && rawPatch.title.trim()) {
        patch.title = rawPatch.title.trim().slice(0, 200);
      }
      if (typeof rawPatch.priority === 'string' && VALID_PRIORITIES.has(rawPatch.priority as Priority)) {
        patch.priority = rawPatch.priority as Priority;
      }
      if (Array.isArray(rawPatch.tags)) {
        const cleanedTags = Array.from(
          new Set(
            rawPatch.tags
              .filter((t): t is string => typeof t === 'string')
              .map(t => t.trim().slice(0, 40))
              .filter(Boolean),
          ),
        ).slice(0, 20);
        if (cleanedTags.length > 0 || rawPatch.tags.length === 0) {
          patch.tags = cleanedTags;
        }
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
        summary: (summary || `更新卡片《${card.title}》`).slice(0, 200),
        patch,
      });
    } else if (obj.type === 'create_card') {
      const draft = sanitizeDraft(obj.draft, cardsById, agents);
      if (!draft) continue;
      const mentions = resolveAgentIds(obj.mentions ?? draft.suggestedAgentIds, agents);
      const id = allocateProposalId(obj.id, usedProposalIds, nextAuto);
      proposals.push({
        id,
        type: 'create_card',
        summary: (summary || `新建卡片《${draft.title}》`).slice(0, 200),
        draft,
        mentions,
        skipDefaultAgent: Boolean(obj.skipDefaultAgent),
      });
    }
  }

  return proposals;
}

export function parseAssistantOutput(rawText: string, payload: ClaimedAssistantRunPayload): AssistantRunResult {
  const cardsById = new Map(payload.cards.map(c => [c.id, c]));
  const parsed = extractJsonObject(rawText);

  if (!parsed) {
    const slateFenceMatch = SLATE_FENCE_START_RE.exec(rawText);
    const proseBeforeBrokenFence = slateFenceMatch ? rawText.slice(0, slateFenceMatch.index).trim() : '';
    const cleanReply = (proseBeforeBrokenFence || rawText.trim()).slice(0, 50000) || '已完成整理。';
    if (payload.run.kind === 'card_draft') {
      return {
        reply: '已整理为草稿，请核对后创建。',
        cardRefs: [],
        drafts: [buildFallbackDraft(payload.run.prompt, cleanReply)],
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

  const cardRefs = sanitizeCardRefs(parsed.cardRefs, cardsById);

  const drafts: AssistantCardDraft[] = [];
  if (Array.isArray(parsed.drafts)) {
    for (const d of parsed.drafts) {
      const clean = sanitizeDraft(d, cardsById, payload.agents);
      if (clean) drafts.push(clean);
    }
  }
  if (payload.run.kind === 'card_draft' && drafts.length === 0) {
    drafts.push(buildFallbackDraft(payload.run.prompt, reply || payload.run.prompt));
  }

  const proposals = sanitizeProposals(parsed.proposals, cardsById, payload.agents);

  return {
    reply: reply || (payload.run.kind === 'card_draft' ? '已整理为可编辑草稿，请核对后创建。' : '已完成看板分析。'),
    ...(clarifyQuestion ? { clarifyQuestion } : {}),
    ...(splitSuggestion ? { splitSuggestion } : {}),
    cardRefs: cardRefs.slice(0, 30),
    drafts: drafts.slice(0, 20),
    proposals: proposals.slice(0, 30),
  };
}
