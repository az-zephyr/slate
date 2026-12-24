import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentConfig,
  type AgentIdentity,
  type AgentInfo,
  type AgentLoginProgress,
  type AgentLoginRequest,
  type AgentPresenceAck,
  type AgentPresenceReport,
  type AgentRegisterInput,
  type AgentSpawnInput,
  type AgentSpawnResult,
  type AgentUpdateInput,
  type AuthMode,
  agentConfigSchema,
  type DriverType,
  driverLabels,
  type LoginState,
} from '@slate/contracts';
import { type RequestActor, sha256 } from '../auth/context.js';
import { type Client, type Pool, transaction } from '../db/pool.js';
import { HttpError } from '../http/errors.js';
import { notifyAfterCommit, type PublishNotification } from './notifications.js';

const ACTIVE_LOGIN_STATUSES = ['pending', 'starting', 'waiting_user'];
export const DEFAULT_MAX_AGENTS_TOTAL = 20;
const iso = (value: string) => new Date(value).toISOString();

export function normalizeAgentConfig(config?: AgentConfig | null): AgentConfig {
  if (!config) return {};
  const next: AgentConfig = {};
  if (config.model) next.model = config.model;
  if (config.effort) next.effort = config.effort;
  if (config.provider) next.provider = config.provider;
  return next;
}

export function parseAgentConfig(raw: string | null | undefined): AgentConfig {
  if (!raw) return {};
  try {
    const parsed = agentConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? normalizeAgentConfig(parsed.data) : {};
  } catch {
    return {};
  }
}

export function serializeAgentConfig(config?: AgentConfig | null): string {
  return JSON.stringify(normalizeAgentConfig(config));
}

async function writeAtomicJsonFile(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export const AGENT_DEFAULT_NAME_POOL = [
  'Amber',
  'Ash',
  'Aspen',
  'Atlas',
  'Bay',
  'Birch',
  'Brook',
  'Cedar',
  'Clay',
  'Cloud',
  'Cove',
  'Dawn',
  'Dew',
  'Dune',
  'Dusk',
  'Echo',
  'Elm',
  'Fern',
  'Flint',
  'Frost',
  'Gale',
  'Glen',
  'Grove',
  'Halo',
  'Haze',
  'Heath',
  'Ivy',
  'Larch',
  'Lark',
  'Leaf',
  'Lyra',
  'Mist',
  'Moss',
  'Nova',
  'Oak',
  'Onyx',
  'Opal',
  'Orion',
  'Peak',
  'Pine',
  'Quartz',
  'Rain',
  'Reed',
  'Ridge',
  'River',
  'Sage',
  'Sky',
  'Sol',
  'Tide',
  'Vega',
] as const;

export function pickNextAgentName(
  existingNames: Iterable<string>,
  _driver?: DriverType,
  pickIndex: (length: number) => number = length => randomInt(length),
): string {
  const taken = new Set<string>();
  for (const raw of existingNames) {
    const trimmed = raw.trim();
    if (trimmed) taken.add(trimmed.toLowerCase());
  }
  const pickFrom = (candidates: readonly string[]) => {
    const rawIdx = pickIndex(candidates.length);
    const idx = Number.isFinite(rawIdx) ? Math.abs(Math.trunc(rawIdx)) % candidates.length : 0;
    return candidates[idx]!;
  };
  const available = AGENT_DEFAULT_NAME_POOL.filter(name => !taken.has(name.toLowerCase()));
  if (available.length > 0) return pickFrom(available);

  for (let suffix = 2; ; suffix += 1) {
    const suffixed = AGENT_DEFAULT_NAME_POOL.map(name => `${name} #${suffix}`).filter(
      candidate => !taken.has(candidate.toLowerCase()),
    );
    if (suffixed.length > 0) return pickFrom(suffixed);
  }
}

export async function cleanupAgentLocalFiles(localDir: string, agentId: string): Promise<void> {
  try {
    const entries = await readdir(localDir);
    const targets = entries.filter(
      name =>
        (name.startsWith('agent-') && name.endsWith(`-${agentId}.json`)) ||
        name === `agent-cursor-${agentId}.json` ||
        name === `agent-sessions-${agentId}.json`,
    );
    await Promise.all(targets.map(name => unlink(path.join(localDir, name)).catch(() => {})));
  } catch {
    /* ignore missing localDir */
  }
}

type LoginRow = {
  id: string;
  status: AgentLoginRequest['status'];
  verification_uri: string | null;
  user_code: string | null;
  expires_at: string;
  message: string | null;
  created_at: string;
  updated_at: string;
};

function mapLogin(row: LoginRow): AgentLoginRequest {
  return {
    id: row.id,
    status: row.status,
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    ...(row.message ? { message: row.message } : {}),
    ...(row.verification_uri ? { verificationUri: row.verification_uri } : {}),
    ...(row.user_code ? { userCode: row.user_code } : {}),
  };
}

export function defaultAuthModeForDriver(driver: DriverType): AuthMode {
  return driver === 'codex' ? 'device_flow' : 'local_session';
}

export function validateVerificationUri(driver: DriverType, value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (driver === 'codex') return url.pathname.endsWith('/codex/device') ? url.href : null;
    return url.href;
  } catch {
    return null;
  }
}

async function expireLogins(db: Pool | Client, agentId?: string) {
  await db.query(
    `UPDATE agent_login_requests
     SET status = 'expired', message = '登录请求已过期', updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
     WHERE ($1 IS NULL OR agent_id = $1)
       AND status IN ('pending', 'starting', 'waiting_user')
       AND expires_at <= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
    [agentId ?? null],
  );
}

export async function listAgents(pool: Pool, projectId?: string): Promise<AgentInfo[]> {
  await expireLogins(pool);
  const { rows } = await pool.query<{
    id: string;
    name: string;
    driver: DriverType;
    auth_mode: AuthMode;
    project_id: string | null;
    enabled: number;
    config: string;
    host_label: string | null;
    adapter_instance_id: string | null;
    last_heartbeat_at: string | null;
    online: number;
    sse_connected: number;
    last_event_cursor: string | null;
    login_state: LoginState;
    login_message: string | null;
    login_reported_at: string | null;
    created_at: string;
    request_id: string | null;
    request_status: AgentLoginRequest['status'] | null;
    request_verification_uri: string | null;
    request_user_code: string | null;
    request_expires_at: string | null;
    request_message: string | null;
    request_created_at: string | null;
    request_updated_at: string | null;
  }>(
    `SELECT a.*,
       (a.last_heartbeat_at IS NOT NULL AND a.last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-30 seconds')) AS online,
       lr.id AS request_id, lr.status AS request_status, lr.verification_uri AS request_verification_uri,
       lr.user_code AS request_user_code, lr.expires_at AS request_expires_at, lr.message AS request_message,
       lr.created_at AS request_created_at, lr.updated_at AS request_updated_at
     FROM agents a
     LEFT JOIN agent_login_requests lr ON lr.id = (
       SELECT r.id FROM agent_login_requests r
       WHERE r.agent_id = a.id
         AND (r.status IN ('pending', 'starting', 'waiting_user') OR r.updated_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-5 minutes'))
       ORDER BY (r.status IN ('pending', 'starting', 'waiting_user')) DESC, r.updated_at DESC, r.id
       LIMIT 1
     )
     WHERE ($1 IS NULL OR a.project_id IS NULL OR a.project_id = $1)
     ORDER BY a.created_at, a.name, a.id`,
    [projectId ?? null],
  );

  const activeRows = (
    await pool.query<{
      agent_id: string;
      card_id: string;
      title: string;
      activity_text: string;
      work_dir: string | null;
      branch: string | null;
      processing_until: string;
    }>(
      `SELECT cp.agent_id, cp.card_id, c.title, cp.activity_text, cp.work_dir, cp.branch, cp.processing_until
     FROM card_participants cp
     JOIN cards c ON c.id = cp.card_id
     WHERE cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       AND ($1 IS NULL OR c.project_id = $1)
     ORDER BY cp.updated_at DESC`,
      [projectId ?? null],
    )
  ).rows;

  const activeByAgent = new Map<string, AgentInfo['activeCards']>();
  for (const r of activeRows) {
    const list = activeByAgent.get(r.agent_id) ?? [];
    list.push({
      cardId: r.card_id,
      title: r.title,
      activityText: r.activity_text,
      workDir: r.work_dir,
      branch: r.branch,
      leaseUntil: iso(r.processing_until),
    });
    activeByAgent.set(r.agent_id, list);
  }

  return rows.map(row => ({
    id: row.id,
    name: row.name,
    driver: row.driver,
    authMode: row.auth_mode,
    projectId: row.project_id,
    enabled: !!row.enabled,
    config: parseAgentConfig(row.config),
    online: !!row.online,
    sseConnected: !!row.sse_connected,
    hostLabel: row.host_label,
    adapterInstanceId: row.adapter_instance_id,
    lastHeartbeatAt: row.last_heartbeat_at ? iso(row.last_heartbeat_at) : null,
    lastEventCursor: row.last_event_cursor,
    loginState: row.login_state,
    loginMessage: row.login_message,
    loginReportedAt: row.login_reported_at ? iso(row.login_reported_at) : null,
    activeCards: activeByAgent.get(row.id) ?? [],
    loginRequest:
      row.request_id && row.request_status && row.request_expires_at && row.request_created_at && row.request_updated_at
        ? mapLogin({
            id: row.request_id,
            status: row.request_status,
            verification_uri: row.request_verification_uri,
            user_code: row.request_user_code,
            expires_at: row.request_expires_at,
            message: row.request_message,
            created_at: row.request_created_at,
            updated_at: row.request_updated_at,
          })
        : null,
    createdAt: iso(row.created_at),
  }));
}

export async function pickFallbackProjectDefaultAgent(client: Client, projectId: string): Promise<string | null> {
  const row = (
    await client.query<{ id: string }>(
      `SELECT id
       FROM agents
       WHERE enabled = 1 AND (project_id IS NULL OR project_id = $1)
       ORDER BY
         (last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-30 seconds') AND login_state = 'logged_in') DESC,
         (login_state = 'logged_in') DESC,
         (last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-30 seconds')) DESC,
         (project_id IS NOT NULL) DESC,
         created_at ASC,
         id ASC
       LIMIT 1`,
      [projectId],
    )
  ).rows[0];
  return row?.id ?? null;
}

async function fillMissingProjectDefaultAgents(client: Client, projectIds?: readonly string[]) {
  if (projectIds && projectIds.length === 0) return;
  const rows = projectIds
    ? (
        await client.query<{ id: string }>(
          `SELECT id FROM projects WHERE default_agent_id IS NULL AND id IN (${projectIds.map((_, i) => `$${i + 1}`).join(', ')})`,
          [...projectIds],
        )
      ).rows
    : (await client.query<{ id: string }>('SELECT id FROM projects WHERE default_agent_id IS NULL')).rows;

  for (const row of rows) {
    const fallbackId = await pickFallbackProjectDefaultAgent(client, row.id);
    if (fallbackId) {
      await client.query('UPDATE projects SET default_agent_id = $2 WHERE id = $1 AND default_agent_id IS NULL', [
        row.id,
        fallbackId,
      ]);
    }
  }
}

export async function registerAgent(
  pool: Pool,
  input: AgentRegisterInput,
  publish?: PublishNotification,
): Promise<{ agent: AgentInfo; token: string }> {
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const authMode = input.authMode ?? defaultAuthModeForDriver(input.driver);

  await transaction(pool, async client => {
    if (input.projectId) {
      const exists = await client.query('SELECT 1 FROM projects WHERE id = $1', [input.projectId]);
      if (!exists.rowCount) throw new HttpError(404, 'Project not found');
    }
    await client.query(
      `INSERT INTO agents(id, project_id, name, driver, auth_mode, token_hash, config)
       VALUES($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        input.projectId ?? null,
        input.name,
        input.driver,
        authMode,
        sha256(token),
        serializeAgentConfig(input.config),
      ],
    );
    await fillMissingProjectDefaultAgents(client, input.projectId ? [input.projectId] : undefined);
    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: input.projectId ?? undefined,
      reason: 'agent_registered',
    });
  });

  const agents = await listAgents(pool);
  return { agent: agents.find(a => a.id === id)!, token };
}

export async function updateAgent(
  pool: Pool,
  agentId: string,
  input: AgentUpdateInput,
  publish?: PublishNotification,
): Promise<AgentInfo> {
  await transaction(pool, async client => {
    const existing = (await client.query<{ id: string }>('SELECT id FROM agents WHERE id = $1', [agentId])).rows[0];
    if (!existing) throw new HttpError(404, 'Agent not found');
    if (input.projectId) {
      const proj = await client.query('SELECT 1 FROM projects WHERE id = $1', [input.projectId]);
      if (!proj.rowCount) throw new HttpError(404, 'Project not found');
    }
    await client.query(
      `UPDATE agents SET
         name = COALESCE($2, name),
         enabled = COALESCE($3, enabled),
         project_id = CASE WHEN $4 = 1 THEN $5 ELSE project_id END,
         config = CASE WHEN $6 = 1 THEN $7 ELSE config END
       WHERE id = $1`,
      [
        agentId,
        input.name ?? null,
        input.enabled === undefined ? null : Number(input.enabled),
        input.projectId !== undefined ? 1 : 0,
        input.projectId ?? null,
        input.config !== undefined ? 1 : 0,
        input.config !== undefined ? serializeAgentConfig(input.config) : '{}',
      ],
    );
    if (input.name !== undefined || input.config !== undefined) {
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'agent-config-updated',
        agentId,
      });
    }
    if (input.projectId) {
      await client.query('UPDATE projects SET default_agent_id = NULL WHERE default_agent_id = $1 AND id <> $2', [
        agentId,
        input.projectId,
      ]);
      await client.query('UPDATE cards SET default_agent_id = NULL WHERE default_agent_id = $1 AND project_id <> $2', [
        agentId,
        input.projectId,
      ]);
    }
    if (input.projectId !== undefined || input.enabled === true) {
      await fillMissingProjectDefaultAgents(client);
    }
    notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'agent_updated' });
  });
  const agents = await listAgents(pool);
  return agents.find(a => a.id === agentId)!;
}

export async function spawnAgent(
  pool: Pool,
  actor: RequestActor,
  input: AgentSpawnInput,
  options: {
    apiBase: string;
    localDir: string;
    detectDrivers: () => Promise<DriverType[]>;
    launchCredential: (credentialFile: string) => Promise<{ started: boolean; message?: string }>;
    maxTotal?: number;
  },
  publish?: PublishNotification,
): Promise<AgentSpawnResult> {
  const driver = input.driver ?? (actor.kind === 'agent' ? actor.driver : undefined);
  if (!driver) {
    throw new HttpError(400, 'Driver is required when spawning an agent');
  }

  let effectiveProjectId: string | null = input.projectId ?? null;
  if (actor.kind === 'agent' && actor.projectId) {
    if (input.projectId !== undefined && input.projectId !== actor.projectId) {
      throw new HttpError(403, 'This agent cannot spawn instances for another project');
    }
    effectiveProjectId = actor.projectId;
  }

  const installedDrivers = await options.detectDrivers();
  if (!installedDrivers.includes(driver)) {
    throw new HttpError(400, `Driver "${driverLabels[driver]}" (${driver}) is not installed on this machine`);
  }

  const maxTotal = options.maxTotal ?? DEFAULT_MAX_AGENTS_TOTAL;
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const authMode = defaultAuthModeForDriver(driver);

  let createdName = '';
  let latestSeq = '0';

  await transaction(pool, async client => {
    if (effectiveProjectId) {
      const exists = await client.query('SELECT 1 FROM projects WHERE id = $1', [effectiveProjectId]);
      if (!exists.rowCount) throw new HttpError(404, 'Project not found');
    }

    const existingRows = (await client.query<{ name: string }>('SELECT name FROM agents')).rows;
    if (existingRows.length >= maxTotal) {
      throw new HttpError(422, `Agent instance limit reached (maximum ${maxTotal} instances total)`);
    }

    createdName =
      input.name?.trim() ||
      pickNextAgentName(
        existingRows.map(r => r.name),
        driver,
      );
    await client.query(
      `INSERT INTO agents(id, project_id, name, driver, auth_mode, token_hash, config)
       VALUES($1, $2, $3, $4, $5, $6, $7)`,
      [id, effectiveProjectId, createdName, driver, authMode, sha256(token), serializeAgentConfig(input.config)],
    );
    await fillMissingProjectDefaultAgents(client, effectiveProjectId ? [effectiveProjectId] : undefined);

    const seqRow = (
      await client.query<{ max_seq: string }>(
        'SELECT CAST(COALESCE(MAX(server_seq), 0) AS TEXT) AS max_seq FROM card_events',
      )
    ).rows[0];
    latestSeq = seqRow?.max_seq ?? '0';

    notifyAfterCommit(client, publish, {
      type: 'board_updated',
      projectId: effectiveProjectId ?? undefined,
      reason: 'agent_registered',
    });
  });

  const credentialFile = path.join(options.localDir, `agent-${driver}-${id}.json`);
  const cursorFile = path.join(options.localDir, `agent-cursor-${id}.json`);
  await writeAtomicJsonFile(credentialFile, {
    apiBase: options.apiBase,
    token,
    agentId: id,
    name: createdName,
    driver,
    projectId: effectiveProjectId,
  });
  await writeAtomicJsonFile(cursorFile, {
    version: 2,
    agentId: id,
    cursor: latestSeq,
    jobs: [],
  });

  const launch = await options.launchCredential(credentialFile);
  const agents = await listAgents(pool);
  const agent = agents.find(a => a.id === id)!;
  return {
    agent,
    started: launch.started,
    ...(launch.message ? { message: launch.message } : {}),
  };
}

export async function deleteAgent(pool: Pool, agentId: string, publish?: PublishNotification, localDir?: string) {
  await transaction(pool, async client => {
    const existing = await client.query('SELECT 1 FROM agents WHERE id = $1', [agentId]);
    if (!existing.rowCount) throw new HttpError(404, 'Agent not found');
    const runningCards = (
      await client.query<{ card_id: string }>(
        `SELECT card_id
         FROM card_participants
         WHERE agent_id = $1
           AND processing_until IS NOT NULL
           AND processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
        [agentId],
      )
    ).rows;
    const runningAssistantRuns = (
      await client.query<{ id: string }>(
        `SELECT id
         FROM project_assistant_runs
         WHERE agent_id = $1 AND status = 'running'`,
        [agentId],
      )
    ).rows;
    await client.query('DELETE FROM agents WHERE id = $1', [agentId]);
    const clearedProjects = (
      await client.query<{ id: string }>(
        'UPDATE projects SET default_agent_id = NULL WHERE default_agent_id = $1 RETURNING id',
        [agentId],
      )
    ).rows;
    await client.query('UPDATE cards SET default_agent_id = NULL WHERE default_agent_id = $1', [agentId]);
    await fillMissingProjectDefaultAgents(
      client,
      clearedProjects.map(p => p.id),
    );
    for (const running of runningCards) {
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'stop-agent',
        agentId,
        cardId: running.card_id,
      });
    }
    for (const run of runningAssistantRuns) {
      notifyAfterCommit(client, publish, {
        type: 'command',
        command: 'stop-assistant-run',
        agentId,
        runId: run.id,
      });
    }
    notifyAfterCommit(client, publish, {
      type: 'command',
      command: 'agent-deleted',
      agentId,
    });
    notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'agent_deleted' });
  });
  if (localDir) {
    await cleanupAgentLocalFiles(localDir, agentId);
  }
  return { ok: true as const };
}

export async function reportPresence(
  pool: Pool,
  agent: AgentIdentity,
  report: AgentPresenceReport,
  publish?: PublishNotification,
): Promise<AgentPresenceAck> {
  await transaction(pool, async client => {
    const prev = (
      await client.query<{
        online: number;
        sse_connected: number;
        login_state: LoginState;
        login_message: string | null;
        driver: DriverType;
        auth_mode: AuthMode;
      }>(
        `SELECT
         (last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-30 seconds')) AS online,
         sse_connected, login_state, login_message, driver, auth_mode
       FROM agents WHERE id = $1`,
        [agent.id],
      )
    ).rows[0];

    await client.query(
      `UPDATE agents SET
         adapter_instance_id = $2,
         host_label = $3,
         sse_connected = $4,
         last_event_cursor = $5,
         driver = COALESCE($6, driver),
         auth_mode = COALESCE($7, auth_mode),
         login_state = $8,
         login_message = $9,
         login_reported_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now'),
         last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1`,
      [
        agent.id,
        report.adapterInstanceId,
        report.hostLabel,
        Number(report.sseConnected),
        report.lastEventCursor,
        report.driver ?? null,
        report.authMode ?? null,
        report.loginState,
        report.loginMessage ?? null,
      ],
    );
    await expireLogins(client, agent.id);
    const changed =
      !prev?.online ||
      Boolean(prev.sse_connected) !== report.sseConnected ||
      prev.login_state !== report.loginState ||
      (prev.login_message ?? null) !== (report.loginMessage ?? null) ||
      (report.driver !== undefined && prev.driver !== report.driver) ||
      (report.authMode !== undefined && prev.auth_mode !== report.authMode);
    if (changed) {
      notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'agent_presence' });
    }
  });

  const row = (
    await pool.query<{
      id: string;
      status: AgentLoginRequest['status'];
      expires_at: string;
      message: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, status, expires_at, message, created_at, updated_at
     FROM agent_login_requests
     WHERE agent_id = $1
       AND (status IN ('pending', 'starting', 'waiting_user') OR updated_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-5 minutes'))
     ORDER BY (status IN ('pending', 'starting', 'waiting_user')) DESC, updated_at DESC, id
     LIMIT 1`,
      [agent.id],
    )
  ).rows[0];

  return {
    ok: true,
    agentName: agent.name,
    agentConfig: agent.config,
    pendingLoginRequest: row
      ? {
          id: row.id,
          status: row.status,
          expiresAt: iso(row.expires_at),
          ...(row.message ? { message: row.message } : {}),
          createdAt: iso(row.created_at),
          updatedAt: iso(row.updated_at),
        }
      : null,
  };
}

export async function requestAgentLogin(pool: Pool, agentId: string, publish?: PublishNotification) {
  return transaction(pool, async client => {
    const agent = (
      await client.query<{ id: string; auth_mode: AuthMode; online: number }>(
        `SELECT id, auth_mode,
         (last_heartbeat_at IS NOT NULL AND last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '-30 seconds')) AS online
       FROM agents WHERE id = $1`,
        [agentId],
      )
    ).rows[0];
    if (!agent) throw new HttpError(404, 'Agent not found');
    if (agent.auth_mode !== 'device_flow')
      throw new HttpError(409, 'This driver uses a local session; please sign in via your terminal');
    if (!agent.online) throw new HttpError(409, 'Start the local agent connector process first');

    await expireLogins(client, agentId);
    const existing = (
      await client.query<LoginRow>(
        `SELECT * FROM agent_login_requests WHERE agent_id = $1 AND status IN ('pending', 'starting', 'waiting_user')`,
        [agentId],
      )
    ).rows[0];
    if (existing) return { created: false, request: mapLogin(existing) };

    const id = randomUUID();
    const row = (
      await client.query<LoginRow>(
        `INSERT INTO agent_login_requests(id, agent_id, status, expires_at)
       VALUES($1, $2, 'pending', strftime('%Y-%m-%dT%H:%M:%f000Z', 'now', '+16 minutes'))
       RETURNING *`,
        [id, agentId],
      )
    ).rows[0]!;

    notifyAfterCommit(client, publish, { type: 'command', command: 'login-requested', agentId, requestId: id });
    notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'login_requested' });
    return { created: true, request: mapLogin(row) };
  });
}

export async function cancelAgentLogin(pool: Pool, agentId: string, requestId: string, publish?: PublishNotification) {
  await expireLogins(pool, agentId);
  return transaction(pool, async client => {
    const row = (
      await client.query<LoginRow>('SELECT * FROM agent_login_requests WHERE agent_id = $1 AND id = $2', [
        agentId,
        requestId,
      ])
    ).rows[0];
    if (!row) throw new HttpError(404, 'Login request not found');
    if (!ACTIVE_LOGIN_STATUSES.includes(row.status)) throw new HttpError(409, 'Login request has already ended');
    const updated = (
      await client.query<LoginRow>(
        `UPDATE agent_login_requests
       SET status = 'cancelled', message = '登录请求已取消', updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1 RETURNING *`,
        [requestId],
      )
    ).rows[0]!;
    notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'login_cancelled' });
    return mapLogin(updated);
  });
}

export async function reportLoginProgress(
  pool: Pool,
  agent: AgentIdentity,
  requestId: string,
  body: AgentLoginProgress,
  publish?: PublishNotification,
) {
  await expireLogins(pool, agent.id);
  return transaction(pool, async client => {
    const row = (
      await client.query<LoginRow>('SELECT * FROM agent_login_requests WHERE agent_id = $1 AND id = $2', [
        agent.id,
        requestId,
      ])
    ).rows[0];
    if (!row) throw new HttpError(404, 'Login request not found');
    const allowed: Record<string, string[]> = {
      pending: ['starting', 'cancelled', 'expired'],
      starting: ['starting', 'waiting_user', 'failed', 'cancelled', 'expired'],
      waiting_user: ['waiting_user', 'succeeded', 'failed', 'cancelled', 'expired'],
    };
    if (!allowed[row.status]?.includes(body.status)) throw new HttpError(409, 'Invalid login status transition');
    const uri = body.status === 'waiting_user' ? validateVerificationUri(agent.driver, body.verificationUri) : null;
    const expires = body.expiresAt ? new Date(body.expiresAt) : null;
    const updated = (
      await client.query<LoginRow>(
        `UPDATE agent_login_requests
       SET status = $2,
           verification_uri = COALESCE($3, verification_uri),
           user_code = COALESCE($4, user_code),
           expires_at = MIN(expires_at, COALESCE($5, expires_at)),
           message = $6,
           updated_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')
       WHERE id = $1 RETURNING *`,
        [
          requestId,
          body.status,
          uri,
          body.status === 'waiting_user' ? (body.userCode ?? null) : null,
          expires && Number.isFinite(expires.getTime()) ? expires : null,
          body.message ?? null,
        ],
      )
    ).rows[0]!;
    notifyAfterCommit(client, publish, { type: 'board_updated', reason: 'login_progress' });
    const { userCode: _u, verificationUri: _v, ...safe } = mapLogin(updated);
    return safe;
  });
}
