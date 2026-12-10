import {
  CARD_RUN_MAX_STEPS,
  type CardAgentRun,
  type CardRunStatus,
  type CardRunStep,
  type CardRunStepsAppendInput,
  type DriverType,
  type ParticipantOutcome,
} from '@slate/contracts';
import type { RequestActor } from '../../auth/context.js';
import { type Client, type Pool, transaction } from '../../db/pool.js';
import { HttpError } from '../../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from '../notifications.js';
import { assertAgentProjectAccess, iso, readCardRow } from './shared.js';

interface CardAgentRunRow {
  id: string;
  project_id: string;
  card_id: string;
  agent_id: string;
  agent_name: string;
  driver: DriverType;
  trigger_event_id: string | null;
  status: CardRunStatus;
  work_dir: string | null;
  branch: string | null;
  summary: string | null;
  steps: string;
  step_count: number;
  started_at: string;
  finished_at: string | null;
  updated_at: string;
}

function parseSteps(raw: string): CardRunStep[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CardRunStep[]) : [];
  } catch {
    return [];
  }
}

function mapRunRow(row: CardAgentRunRow): CardAgentRun {
  const steps = parseSteps(row.steps);
  return {
    id: row.id,
    projectId: row.project_id,
    cardId: row.card_id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    driver: row.driver,
    triggerEventId: row.trigger_event_id,
    status: row.status,
    workDir: row.work_dir,
    branch: row.branch,
    summary: row.summary,
    steps,
    stepCount: row.step_count,
    truncated: row.step_count > steps.length,
    startedAt: iso(row.started_at),
    finishedAt: row.finished_at ? iso(row.finished_at) : null,
    updatedAt: iso(row.updated_at),
  };
}

export async function upsertCardRunStart(
  client: Client,
  options: {
    runId: string;
    projectId: string;
    cardId: string;
    actor: Extract<RequestActor, { kind: 'agent' }>;
    eventId?: string;
    workDir?: string;
    branch?: string;
  },
  publish?: PublishNotification,
): Promise<CardAgentRunRow> {
  const existing = (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [options.runId]))
    .rows[0];

  if (existing) {
    if (existing.card_id !== options.cardId || existing.agent_id !== options.actor.id) {
      throw new HttpError(409, 'Run ID is already in use by another card or collaborator');
    }
    await client.query(
      `UPDATE card_agent_runs
       SET work_dir = COALESCE($2, work_dir),
           branch = COALESCE($3, branch),
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [options.runId, options.workDir ?? null, options.branch ?? null],
    );
    return (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [options.runId]))
      .rows[0]!;
  }

  // Close any orphaned running record for the same (card, agent) before starting a new run.
  await client.query(
    `UPDATE card_agent_runs
     SET status = 'stopped',
         summary = COALESCE(summary, '上次执行未正常上报结束'),
         finished_at = COALESCE(finished_at, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
     WHERE card_id = $1 AND agent_id = $2 AND status = 'running'`,
    [options.cardId, options.actor.id],
  );

  await client.query(
    `INSERT INTO card_agent_runs(
       id, project_id, card_id, agent_id, agent_name, driver, trigger_event_id, status, work_dir, branch
     )
     VALUES($1, $2, $3, $4, $5, $6, $7, 'running', $8, $9)`,
    [
      options.runId,
      options.projectId,
      options.cardId,
      options.actor.id,
      options.actor.name,
      options.actor.driver,
      options.eventId ?? null,
      options.workDir ?? null,
      options.branch ?? null,
    ],
  );

  const created = (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [options.runId]))
    .rows[0]!;
  notifyAfterCommit(client, publish, {
    type: 'card_run_step',
    projectId: created.project_id,
    cardId: created.card_id,
    runId: created.id,
    agentId: created.agent_id,
    agentName: created.agent_name,
    driver: created.driver,
    status: created.status,
    workDir: created.work_dir,
    branch: created.branch,
    summary: created.summary,
    stepCount: created.step_count,
    truncated: false,
    steps: [],
    startedAt: iso(created.started_at),
    finishedAt: null,
  });
  return created;
}

function notifyCardRun(
  client: Client,
  publish: PublishNotification | undefined,
  row: CardAgentRunRow,
  steps: CardRunStep[] = [],
): void {
  const storedSteps = parseSteps(row.steps);
  notifyAfterCommit(client, publish, {
    type: 'card_run_step',
    projectId: row.project_id,
    cardId: row.card_id,
    runId: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    driver: row.driver,
    status: row.status,
    workDir: row.work_dir,
    branch: row.branch,
    summary: row.summary,
    stepCount: row.step_count,
    truncated: row.step_count > storedSteps.length,
    steps,
    startedAt: iso(row.started_at),
    finishedAt: row.finished_at ? iso(row.finished_at) : null,
  });
}

export async function stopRunningCardRuns(
  client: Client,
  options: {
    cardId: string;
    agentId: string;
    summary: string;
  },
  publish?: PublishNotification,
): Promise<number> {
  const runningRows = (
    await client.query<{ id: string }>(
      `SELECT id FROM card_agent_runs
       WHERE card_id = $1 AND agent_id = $2 AND status = 'running'`,
      [options.cardId, options.agentId],
    )
  ).rows;
  if (runningRows.length === 0) return 0;

  await client.query(
    `UPDATE card_agent_runs
     SET status = 'stopped',
         summary = COALESCE(summary, $3),
         finished_at = COALESCE(finished_at, strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
     WHERE card_id = $1 AND agent_id = $2 AND status = 'running'`,
    [options.cardId, options.agentId, options.summary],
  );

  for (const { id } of runningRows) {
    const updated = (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [id])).rows[0];
    if (updated) {
      notifyCardRun(client, publish, updated);
    }
  }

  return runningRows.length;
}

export async function finalizeCardRun(
  client: Client,
  options: {
    cardId: string;
    actor: Extract<RequestActor, { kind: 'agent' }>;
    runId?: string;
    eventId?: string | null;
    outcome: ParticipantOutcome | null;
    summary: string | null;
  },
  publish?: PublishNotification,
): Promise<void> {
  const status: CardRunStatus = options.outcome ?? 'completed';
  let row: CardAgentRunRow | undefined;

  if (options.runId) {
    row = (
      await client.query<CardAgentRunRow>(
        'SELECT * FROM card_agent_runs WHERE id = $1 AND card_id = $2 AND agent_id = $3',
        [options.runId, options.cardId, options.actor.id],
      )
    ).rows[0];
  } else {
    row = (
      await client.query<CardAgentRunRow>(
        `SELECT * FROM card_agent_runs
         WHERE card_id = $1 AND agent_id = $2 AND status = 'running'
           AND ($3 IS NULL OR trigger_event_id = $3)
         ORDER BY started_at DESC LIMIT 1`,
        [options.cardId, options.actor.id, options.eventId ?? null],
      )
    ).rows[0];
  }

  if (!row) return;

  await client.query(
    `UPDATE card_agent_runs
     SET status = $2,
         summary = $3,
         finished_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'),
         updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
     WHERE id = $1`,
    [row.id, status, options.summary],
  );

  const updated = (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [row.id]))
    .rows[0]!;
  notifyCardRun(client, publish, updated);
}

export async function appendCardRunSteps(
  pool: Pool,
  actor: Extract<RequestActor, { kind: 'agent' }>,
  cardId: string,
  input: CardRunStepsAppendInput,
  publish?: PublishNotification,
): Promise<{ ok: true; runId: string; stepCount: number; truncated: boolean }> {
  return transaction(pool, async client => {
    const current = await readCardRow(client, cardId);
    assertAgentProjectAccess(actor, current.project_id);

    let row = (await client.query<CardAgentRunRow>('SELECT * FROM card_agent_runs WHERE id = $1', [input.runId]))
      .rows[0];

    if (row) {
      if (row.card_id !== cardId || row.agent_id !== actor.id) {
        throw new HttpError(403, 'Not allowed to append steps to this run');
      }
      if (row.status !== 'running') {
        const stored = parseSteps(row.steps);
        return {
          ok: true as const,
          runId: row.id,
          stepCount: row.step_count,
          truncated: row.step_count > stored.length,
        };
      }
    } else {
      row = await upsertCardRunStart(client, {
        runId: input.runId,
        projectId: current.project_id,
        cardId,
        actor,
        eventId: input.eventId,
      });
    }

    const existingSteps = parseSteps(row.steps);
    const nowIso = new Date().toISOString();
    const addedSteps: CardRunStep[] = input.steps.map((step, idx) => ({
      seq: row.step_count + idx + 1,
      kind: step.kind,
      title: step.title,
      ...(step.detail ? { detail: step.detail } : {}),
      at: step.at ?? nowIso,
    }));

    const nextCount = row.step_count + addedSteps.length;
    const merged = [...existingSteps, ...addedSteps];
    const bounded = merged.length > CARD_RUN_MAX_STEPS ? merged.slice(-CARD_RUN_MAX_STEPS) : merged;
    const truncated = nextCount > bounded.length;

    await client.query(
      `UPDATE card_agent_runs
       SET steps = $2,
           step_count = $3,
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [row.id, JSON.stringify(bounded), nextCount],
    );

    notifyAfterCommit(client, publish, {
      type: 'card_run_step',
      projectId: row.project_id,
      cardId: row.card_id,
      runId: row.id,
      agentId: row.agent_id,
      agentName: row.agent_name,
      driver: row.driver,
      status: row.status,
      workDir: row.work_dir,
      branch: row.branch,
      summary: row.summary,
      stepCount: nextCount,
      truncated,
      steps: addedSteps,
      startedAt: iso(row.started_at),
      finishedAt: null,
    });

    return { ok: true as const, runId: row.id, stepCount: nextCount, truncated };
  });
}

export async function listCardRuns(
  pool: Pool,
  actor: RequestActor,
  cardId: string,
  limit = 15,
): Promise<{ runs: CardAgentRun[] }> {
  const current = await readCardRow(pool, cardId);
  assertAgentProjectAccess(actor, current.project_id);

  const boundedLimit = Math.min(50, Math.max(1, limit));
  const rows = (
    await pool.query<CardAgentRunRow>(
      `SELECT * FROM card_agent_runs
       WHERE card_id = $1
       ORDER BY started_at DESC
       LIMIT $2`,
      [cardId, boundedLimit],
    )
  ).rows;

  return { runs: rows.map(mapRunRow) };
}
