import { randomUUID } from 'node:crypto';
import type {
  AgentIdentity,
  AssistantPreset,
  AssistantProposalAction,
  AssistantProposalApplyResult,
  AssistantRunCreateInput,
  AssistantRunKind,
  AssistantRunOptions,
  AssistantRunProgressInput,
  AssistantRunResult,
  AssistantRunStatus,
  AssistantRunStreamInput,
  ClaimedAssistantRunPayload,
  DriverType,
  Project,
  ProjectAssistantRun,
} from '@slate/contracts';
import { assistantRunOptionsSchema } from '@slate/contracts';
import type { RequestActor } from '../auth/context.js';
import { config } from '../config.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { listAgents } from './agents.js';
import { fetchAttachmentsByIds, validateAssistantRunAttachments } from './attachments.js';
import { archiveCard, changeCardStatus, createCard, listCards, updateCard } from './cards.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

interface AssistantRunRow {
  id: string;
  project_id: string;
  thread_id: string;
  agent_id: string;
  agent_name: string;
  driver: DriverType;
  kind: AssistantRunKind;
  preset: AssistantPreset | null;
  prompt: string;
  options: string;
  attachment_ids: string;
  status: AssistantRunStatus;
  activity_text: string;
  session_id: string | null;
  result: string | null;
  applied_action_ids: string;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

const RUN_SELECT = `
  SELECT r.id, r.project_id, r.thread_id, r.agent_id, a.name AS agent_name, a.driver,
         r.kind, r.preset, r.prompt, r.options, r.attachment_ids, r.status, r.activity_text,
         r.session_id, r.result, r.applied_action_ids, r.error_message,
         r.created_at, r.updated_at
  FROM project_assistant_runs r
  JOIN agents a ON a.id = r.agent_id
`;

const iso = (v: string | Date) => (v instanceof Date ? v.toISOString() : v);

function mapRun(row: AssistantRunRow): ProjectAssistantRun {
  return {
    id: row.id,
    projectId: row.project_id,
    threadId: row.thread_id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    driver: row.driver,
    kind: row.kind,
    preset: row.preset,
    prompt: row.prompt,
    options: assistantRunOptionsSchema.parse(JSON.parse(row.options || '{}')),
    attachmentIds: JSON.parse(row.attachment_ids || '[]') as string[],
    status: row.status,
    activityText: row.activity_text,
    sessionId: row.session_id,
    result: row.result ? (JSON.parse(row.result) as AssistantRunResult) : null,
    appliedActionIds: JSON.parse(row.applied_action_ids || '[]') as string[],
    errorMessage: row.error_message,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

async function readRunRow(db: Pool | Client, id: string): Promise<AssistantRunRow> {
  const row = (await db.query<AssistantRunRow>(`${RUN_SELECT} WHERE r.id = $1`, [id])).rows[0];
  if (!row) throw new HttpError(404, 'Assistant run not found');
  return row;
}

export async function createAssistantRun(
  pool: Pool,
  input: AssistantRunCreateInput,
  publish?: PublishNotification,
): Promise<ProjectAssistantRun> {
  const id = randomUUID();
  const threadId = input.threadId ?? randomUUID();
  const options: AssistantRunOptions = assistantRunOptionsSchema.parse(input.options ?? {});

  await transaction(pool, async client => {
    const project = (await client.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [input.projectId]))
      .rows[0];
    if (!project) throw new HttpError(404, 'Project not found');

    const agent = (
      await client.query<{ id: string; project_id: string | null; enabled: number }>(
        'SELECT id, project_id, enabled FROM agents WHERE id = $1',
        [input.agentId],
      )
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Specified agent not found');
    if (!agent.enabled) throw new HttpError(400, 'Specified agent is disabled');
    if (agent.project_id && agent.project_id !== input.projectId) {
      throw new HttpError(403, 'This agent is not bound to this project');
    }

    const attachmentIds = await validateAssistantRunAttachments(client, input.projectId, input.attachmentIds ?? []);

    // Reuse previous CLI sessionId when continuing the same assistant_chat thread with the same Agent.
    let priorSessionId: string | null = null;
    if (input.kind === 'assistant_chat' && input.threadId) {
      const prev = (
        await client.query<{ session_id: string }>(
          `SELECT session_id FROM project_assistant_runs
           WHERE project_id = $1 AND thread_id = $2 AND agent_id = $3 AND session_id IS NOT NULL
           ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          [input.projectId, threadId, input.agentId],
        )
      ).rows[0];
      priorSessionId = prev?.session_id ?? null;
    }

    await client.query(
      `INSERT INTO project_assistant_runs(
         id, project_id, thread_id, agent_id, kind, preset, prompt, options, attachment_ids, status, activity_text, session_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', $10, $11)`,
      [
        id,
        input.projectId,
        threadId,
        input.agentId,
        input.kind,
        input.preset ?? null,
        input.prompt,
        JSON.stringify(options),
        JSON.stringify(attachmentIds),
        input.kind === 'card_draft' ? '正在等待本机 Agent 整理草稿…' : '正在等待本机 Agent 响应…',
        priorSessionId,
      ],
    );

    notifyAfterCommit(client, publish, {
      type: 'command',
      command: 'assistant-run',
      agentId: input.agentId,
      runId: id,
    });
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: input.projectId,
      reason: 'assistant_run_created',
    });
  });

  return mapRun(await readRunRow(pool, id));
}

export async function listAssistantRuns(
  pool: Pool,
  filters: { projectId: string; kind?: AssistantRunKind; threadId?: string; limit?: number },
): Promise<ProjectAssistantRun[]> {
  const conditions = ['r.project_id = $1'];
  const params: unknown[] = [filters.projectId];
  const push = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };
  if (filters.kind) conditions.push(`r.kind = ${push(filters.kind)}`);
  if (filters.threadId) conditions.push(`r.thread_id = ${push(filters.threadId)}`);
  const limitParam = push(Math.min(Math.max(filters.limit ?? 30, 1), 100));

  const order = filters.threadId ? 'ASC' : 'DESC';
  const rows = (
    await pool.query<AssistantRunRow>(
      `${RUN_SELECT} WHERE ${conditions.join(' AND ')} ORDER BY r.created_at ${order}, r.rowid ${order} LIMIT ${limitParam}`,
      params,
    )
  ).rows;
  return rows.map(mapRun);
}

export async function getAssistantRun(pool: Pool, id: string): Promise<ProjectAssistantRun> {
  return mapRun(await readRunRow(pool, id));
}

export async function claimNextAssistantRun(
  pool: Pool,
  agent: AgentIdentity,
  publish?: PublishNotification,
  uploadsRoot = config.uploadsDir,
): Promise<ClaimedAssistantRunPayload | null> {
  if (!agent.enabled) return null;

  const claimed = await transaction(pool, async client => {
    const freshAgent = (
      await client.query<{
        id: string;
        name: string;
        driver: DriverType;
        project_id: string | null;
        enabled: number;
      }>('SELECT id, name, driver, project_id, enabled FROM agents WHERE id = $1', [agent.id])
    ).rows[0];
    if (!freshAgent?.enabled) return null;

    const next = (
      await client.query<{ id: string; project_id: string }>(
        `SELECT id, project_id FROM project_assistant_runs
         WHERE agent_id = $1
           AND status = 'queued'
           AND ($2 IS NULL OR project_id = $2)
         ORDER BY created_at ASC, rowid ASC LIMIT 1`,
        [freshAgent.id, freshAgent.project_id],
      )
    ).rows[0];
    if (!next) return null;

    const projRow = (
      await client.query<{
        id: string;
        name: string;
        description: string;
        root_path: string;
        default_agent_id: string | null;
        parallel_mode: Project['parallelMode'];
        created_at: string;
      }>(
        `SELECT id, name, description, root_path, default_agent_id, parallel_mode, created_at
         FROM projects WHERE id = $1`,
        [next.project_id],
      )
    ).rows[0];
    if (!projRow) return null;

    const updated = await client.query(
      `UPDATE project_assistant_runs
       SET status = 'running',
           activity_text = '正在读取项目看板上下文…',
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1 AND status = 'queued'`,
      [next.id],
    );
    if (!updated.rowCount) return null;

    const run = mapRun(await readRunRow(client, next.id));
    const project: Project = {
      id: projRow.id,
      name: projRow.name,
      description: projRow.description,
      rootPath: projRow.root_path,
      defaultAgentId: projRow.default_agent_id,
      parallelMode: projRow.parallel_mode,
      createdAt: iso(projRow.created_at),
    };
    const actor: RequestActor = {
      kind: 'agent',
      id: freshAgent.id,
      name: freshAgent.name,
      driver: freshAgent.driver,
      projectId: freshAgent.project_id,
    };

    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: next.project_id,
      reason: 'assistant_run_running',
    });
    return { run, project, actor };
  });

  if (!claimed) return null;

  const cards = claimed.run.options.includeExistingCards
    ? await listCards(pool, claimed.actor, { projectId: claimed.run.projectId, includeArchived: false })
    : [];
  const allAgents = await listAgents(pool, claimed.run.projectId);
  const agents = allAgents.map(a => ({
    id: a.id,
    name: a.name,
    driver: a.driver,
    online: a.online,
    enabled: a.enabled,
  }));
  const attachments = await fetchAttachmentsByIds(pool, claimed.run.projectId, claimed.run.attachmentIds, uploadsRoot);

  return { run: claimed.run, project: claimed.project, cards, agents, attachments };
}

const activeRunMeta = new Map<
  string,
  { projectId: string; threadId: string; kind: AssistantRunKind; agentId: string }
>();

export async function streamAssistantRunDelta(
  pool: Pool,
  agent: AgentIdentity,
  runId: string,
  input: AssistantRunStreamInput,
  publish?: PublishNotification,
): Promise<{ ok: true }> {
  let meta = activeRunMeta.get(runId);
  if (!meta) {
    const row = (
      await pool.query<{
        project_id: string;
        thread_id: string;
        kind: AssistantRunKind;
        agent_id: string;
        status: AssistantRunStatus;
      }>('SELECT project_id, thread_id, kind, agent_id, status FROM project_assistant_runs WHERE id = $1', [runId])
    ).rows[0];
    if (!row) throw new HttpError(404, 'Assistant run not found');
    if (row.agent_id !== agent.id) throw new HttpError(403, 'Not allowed to push stream output for another agent');
    if (row.status !== 'running' && row.status !== 'queued') return { ok: true as const };
    meta = { projectId: row.project_id, threadId: row.thread_id, kind: row.kind, agentId: row.agent_id };
    activeRunMeta.set(runId, meta);
  } else if (meta.agentId !== agent.id) {
    throw new HttpError(403, 'Not allowed to push stream output for another agent');
  }

  publish?.({
    type: 'assistant_delta',
    projectId: meta.projectId,
    runId,
    threadId: meta.threadId,
    kind: meta.kind,
    text: input.text,
    stage: input.stage,
    ...(input.activityText ? { activityText: input.activityText } : {}),
  });
  return { ok: true as const };
}

export async function reportAssistantRunProgress(
  pool: Pool,
  agent: AgentIdentity,
  runId: string,
  input: AssistantRunProgressInput,
  publish?: PublishNotification,
): Promise<ProjectAssistantRun> {
  await transaction(pool, async client => {
    const current = await readRunRow(client, runId);
    if (current.agent_id !== agent.id) throw new HttpError(403, "Not allowed to update another agent's assistant run");
    if (['succeeded', 'failed', 'cancelled'].includes(current.status)) {
      activeRunMeta.delete(runId);
      return;
    }

    await client.query(
      `UPDATE project_assistant_runs
       SET status = $2,
           activity_text = COALESCE($3, activity_text),
           session_id = COALESCE($4, session_id),
           result = COALESCE($5, result),
           error_message = COALESCE($6, error_message),
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [
        runId,
        input.status,
        input.activityText ?? null,
        input.sessionId ?? null,
        input.result ? JSON.stringify(input.result) : null,
        input.errorMessage ?? null,
      ],
    );

    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      reason: `assistant_run_${input.status}`,
    });
    if (input.status !== 'running') {
      client.afterCommit(() => activeRunMeta.delete(runId));
    }
  });

  return mapRun(await readRunRow(pool, runId));
}

export async function cancelAssistantRun(
  pool: Pool,
  runId: string,
  publish?: PublishNotification,
): Promise<ProjectAssistantRun> {
  await transaction(pool, async client => {
    const current = await readRunRow(client, runId);
    if (['succeeded', 'failed', 'cancelled'].includes(current.status)) {
      activeRunMeta.delete(runId);
      return;
    }

    await client.query(
      `UPDATE project_assistant_runs
       SET status = 'cancelled',
           activity_text = '已取消',
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [runId],
    );
    client.afterCommit(() => activeRunMeta.delete(runId));
    if (current.status === 'running') {
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'stop-assistant-run',
        agentId: current.agent_id,
        runId,
      });
    }
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: current.project_id,
      reason: 'assistant_run_cancelled',
    });
  });

  return mapRun(await readRunRow(pool, runId));
}

export async function applyAssistantProposals(
  pool: Pool,
  actor: RequestActor,
  runId: string,
  actions: AssistantProposalAction[],
  publish?: PublishNotification,
): Promise<AssistantProposalApplyResult> {
  const run = mapRun(await readRunRow(pool, runId));
  const seenIds = new Set(run.appliedActionIds);
  const pendingActions: AssistantProposalAction[] = [];
  for (const action of actions) {
    if (seenIds.has(action.id)) continue;
    seenIds.add(action.id);
    pendingActions.push(action);
  }

  if (pendingActions.length === 0) {
    return { appliedIds: [], createdCardIds: [], updatedCardIds: [], archivedCardIds: [] };
  }

  // Validate referenced cards exist and belong to the run's project before mutating anything.
  const referencedCardIds = new Set<string>();
  for (const action of pendingActions) {
    if (action.type === 'update_card' || action.type === 'archive_card') {
      referencedCardIds.add(action.cardId);
    } else if (action.type === 'create_card' && action.draft.parentId) {
      referencedCardIds.add(action.draft.parentId);
    }
  }

  if (referencedCardIds.size > 0) {
    const ids = Array.from(referencedCardIds);
    const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(', ');
    const rows = (
      await pool.query<{ id: string; project_id: string; status: string; archived_at: string | null }>(
        `SELECT id, project_id, status, archived_at FROM cards WHERE id IN (${placeholders})`,
        ids,
      )
    ).rows;
    const cardMap = new Map(rows.map(r => [r.id, r]));
    const effectiveStatus = new Map(rows.map(r => [r.id, r.status]));

    for (const action of pendingActions) {
      if (action.type === 'update_card' || action.type === 'archive_card') {
        const card = cardMap.get(action.cardId);
        if (!card) throw new HttpError(404, 'Proposal target card not found');
        if (card.project_id !== run.projectId)
          throw new HttpError(400, 'Proposal target card does not belong to this project');
        if (action.type === 'update_card' && action.patch.status !== undefined) {
          if (card.archived_at) {
            throw new HttpError(400, 'Archived cards must be unarchived before changing status');
          }
          effectiveStatus.set(action.cardId, action.patch.status);
        }
        if (action.type === 'archive_card' && effectiveStatus.get(action.cardId) !== 'done') {
          throw new HttpError(400, 'Only completed cards can be archived');
        }
      } else if (action.type === 'create_card' && action.draft.parentId) {
        const parent = cardMap.get(action.draft.parentId);
        if (!parent) throw new HttpError(404, 'Parent card not found');
        if (parent.project_id !== run.projectId)
          throw new HttpError(400, 'Parent card must belong to the same project');
      }
    }
  }

  const createdCardIds: string[] = [];
  const updatedCardIds: string[] = [];
  const archivedCardIds: string[] = [];
  const appliedIds: string[] = [];

  try {
    for (const action of pendingActions) {
      if (action.type === 'create_card') {
        const created = await createCard(
          pool,
          actor,
          {
            projectId: run.projectId,
            parentId: action.draft.parentId ?? null,
            title: action.draft.title,
            body: action.draft.body,
            status: action.draft.status,
            priority: action.draft.priority,
            tags: action.draft.tags,
            checklist: action.draft.checklist.map((text, idx) => ({
              id: `c-${idx + 1}-${randomUUID().slice(0, 6)}`,
              text,
              done: false,
            })),
            mentions: action.mentions,
            attachmentIds: [],
            autoStart: action.autoStart,
          },
          publish,
        );
        createdCardIds.push(created.id);
        appliedIds.push(action.id);
      } else if (action.type === 'update_card') {
        const { status, ...rest } = action.patch;
        if (rest.title !== undefined || rest.priority !== undefined || rest.tags !== undefined) {
          await updateCard(
            pool,
            actor,
            action.cardId,
            {
              ...rest,
              summary: action.summary,
            },
            publish,
          );
        }
        if (status !== undefined) {
          await changeCardStatus(pool, actor, action.cardId, { status, note: action.summary }, publish);
        }
        updatedCardIds.push(action.cardId);
        appliedIds.push(action.id);
      } else if (action.type === 'archive_card') {
        await archiveCard(pool, action.cardId, true, publish);
        archivedCardIds.push(action.cardId);
        appliedIds.push(action.id);
      }
    }
  } finally {
    if (appliedIds.length > 0) {
      await transaction(pool, async client => {
        const latest = await readRunRow(client, runId);
        const existingIds = JSON.parse(latest.applied_action_ids || '[]') as string[];
        const mergedApplied = Array.from(new Set([...existingIds, ...appliedIds]));
        await client.query(
          `UPDATE project_assistant_runs
           SET applied_action_ids = $2,
               updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
           WHERE id = $1`,
          [runId, JSON.stringify(mergedApplied)],
        );
        notifyAfterCommit(client, publish, {
          type: 'board_updated',
          projectId: run.projectId,
          reason: 'assistant_proposals_applied',
        });
      });
    }
  }

  return { appliedIds, createdCardIds, updatedCardIds, archivedCardIds };
}
