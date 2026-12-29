import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import {
  type AgentDriverModelsResponse,
  type AgentRedetectResult,
  agentLoginProgressSchema,
  agentPresenceReportSchema,
  agentRegisterSchema,
  agentSpawnSchema,
  agentUpdateSchema,
  assistantProposalApplySchema,
  assistantRunCreateSchema,
  assistantRunKindSchema,
  assistantRunProgressSchema,
  assistantRunStreamSchema,
  attachmentCloneSchema,
  cardClarifySchema,
  cardCreateSchema,
  cardDecisionCreateSchema,
  cardDecisionResolveSchema,
  cardGitDiffQuerySchema,
  cardOutputInputSchema,
  cardParticipantAddSchema,
  cardPlacementUpdateSchema,
  cardRunStepsAppendSchema,
  cardStartSchema,
  cardStatusChangeSchema,
  cardStatusSchema,
  cardUpdateSchema,
  commentCreateSchema,
  type DriverType,
  driverTypeSchema,
  type LocalDirectoryPickResult,
  localDirectoryPickSchema,
  type Project,
  processingClearSchema,
  processingReportSchema,
  projectCreateSchema,
  projectUpdateSchema,
} from '@slate/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  deriveSessionToken,
  hasValidHumanSession,
  isRemoteRequest,
  isSecureRequest,
  SESSION_COOKIE_NAME,
  verifyAccessToken,
} from '../auth/context.js';
import { type Pool, transaction } from '../db/pool.js';
import {
  cancelAgentLogin,
  DEFAULT_MAX_AGENTS_TOTAL,
  deleteAgent,
  listAgents,
  pickFallbackProjectDefaultAgent,
  registerAgent,
  reportLoginProgress,
  reportPresence,
  requestAgentLogin,
  spawnAgent,
  updateAgent,
} from '../domain/agents.js';
import {
  applyAssistantProposals,
  cancelAssistantRun,
  claimNextAssistantRun,
  createAssistantRun,
  getAssistantRun,
  listAssistantRuns,
  reportAssistantRunProgress,
  streamAssistantRunDelta,
} from '../domain/assistant.js';
import {
  cloneAttachments,
  collectStoragePathsForProject,
  deleteAttachment,
  getAttachmentContent,
  getAttachmentLocalPath,
  previewAttachmentText,
  revealLocalFile,
  unlinkStoragePaths,
  uploadAttachment,
} from '../domain/attachments.js';
import {
  addCardOutput,
  addCardParticipant,
  addComment,
  appendCardRunSteps,
  archiveCard,
  changeCardStatus,
  clearProcessing,
  createCard,
  createCardDecision,
  deleteCard,
  deleteCardOutput,
  dismissCardDecision,
  getCardDetail,
  getCardGitFileDiff,
  getCardGitSummary,
  getOutputLocalPath,
  listCardRuns,
  listCards,
  listEvents,
  markCardRead,
  previewOutputFile,
  reportProcessing,
  requestCardClarify,
  resolveCardDecision,
  retryCardAgent,
  startCardAgent,
  stopAllCardAgents,
  stopCardAgent,
  updateCard,
  updateCardPlacement,
} from '../domain/cards.js';
import { pickLocalDirectory } from '../domain/local-directory.js';
import { notifyAfterCommit } from '../domain/notifications.js';
import type { RemoteTunnelManager } from '../domain/remote-tunnel.js';
import { HttpError } from './errors.js';
import type { BoardEventStreams } from './event-stream.js';

const uuid = z.string().uuid();
const idParam = (req: FastifyRequest, key = 'id') => uuid.parse((req.params as Record<string, string>)[key]);

const eventQuery = z
  .object({
    cursor: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .default('0'),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    projectId: uuid.optional(),
    cardId: uuid.optional(),
  })
  .strict();

const optionalQueryBoolean = z.preprocess(value => {
  if (value === undefined || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return value;
}, z.boolean().optional());

const cardListQuery = z
  .object({
    projectId: uuid.optional(),
    status: cardStatusSchema.optional(),
    search: z.string().max(200).optional(),
    tag: z.string().max(40).optional(),
    agentId: uuid.optional(),
    parentId: uuid.optional(),
    includeArchived: optionalQueryBoolean,
  })
  .strict();

const cardDetailQuery = z
  .object({
    includeRevisions: optionalQueryBoolean,
    eventLimit: z.coerce.number().int().min(0).max(200).optional(),
  })
  .strict();

function requireHuman(req: FastifyRequest, action: string) {
  if (req.actor.kind !== 'human') throw new HttpError(403, `Only the local human operator can ${action}`);
}

function requireLocalHost(req: FastifyRequest) {
  if (isRemoteRequest(req)) {
    throw new HttpError(403, 'This action is only available on the host machine', { code: 'HOST_ONLY' });
  }
}

const authLoginSchema = z.object({ token: z.string().min(1).max(256) }).strict();

function buildSessionCookie(value: string, secure: boolean, maxAgeSeconds: number): string {
  const parts = [`${SESSION_COOKIE_NAME}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function requireAgent(req: FastifyRequest) {
  if (!req.agent || req.actor.kind !== 'agent') throw new HttpError(403, 'Valid agent credentials are required');
  return { agent: req.agent, actor: req.actor };
}

function mapProject(row: {
  id: string;
  name: string;
  description: string;
  root_path: string;
  default_agent_id: string | null;
  parallel_mode: Project['parallelMode'];
  created_at: string;
}): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    rootPath: row.root_path,
    defaultAgentId: row.default_agent_id,
    parallelMode: row.parallel_mode,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const attachmentUploadQuery = z
  .object({
    projectId: uuid,
    cardId: uuid.optional(),
    imagesOnly: optionalQueryBoolean,
    filename: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().max(128).optional(),
  })
  .strict();

const attachmentContentQuery = z
  .object({
    download: optionalQueryBoolean,
  })
  .strict();

export function registerRoutes(
  app: FastifyInstance,
  pool: Pool,
  streams: BoardEventStreams,
  options: {
    sandboxRoot: string;
    localDir: string;
    uploadsRoot: string;
    remoteTunnel?: RemoteTunnelManager;
    getApiBase?: () => string;
    revealFile?: (filePath: string) => Promise<void>;
    pickDirectory?: (initialPath?: string) => Promise<LocalDirectoryPickResult>;
    redetectAgents?: () => Promise<AgentRedetectResult>;
    detectDrivers?: () => Promise<DriverType[]>;
    listDriverModels?: (driver: DriverType, options?: { refresh?: boolean }) => Promise<AgentDriverModelsResponse>;
    launchAgentCredential?: (credentialFile: string) => Promise<{ started: boolean; message?: string }>;
    maxAgentsTotal?: number;
  },
) {
  const revealFile = options.revealFile ?? revealLocalFile;
  const pickDirectory = options.pickDirectory ?? pickLocalDirectory;
  const remoteTunnel = options.remoteTunnel ?? null;

  const resolveActiveAccessToken = (req: FastifyRequest): string | null => {
    if (!isRemoteRequest(req)) return null;
    return remoteTunnel?.getAuthOverlay().accessToken ?? null;
  };

  // ---- Remote Quick Tunnel Session Auth ----
  app.get('/v1/auth/status', async request => {
    const activeToken = resolveActiveAccessToken(request);
    const authRequired = activeToken !== null;
    const authenticated = !authRequired || hasValidHumanSession(request.headers.cookie, activeToken);
    return { authRequired, authenticated };
  });

  app.post('/v1/auth/login', async (request, reply) => {
    const activeToken = resolveActiveAccessToken(request);
    if (!activeToken) {
      return { ok: true as const };
    }
    const { token } = authLoginSchema.parse(request.body ?? {});
    if (!verifyAccessToken(token.trim(), activeToken)) {
      throw new HttpError(401, 'Invalid access token', { code: 'INVALID_ACCESS_TOKEN' });
    }
    const sessionValue = deriveSessionToken(activeToken);
    reply.header('set-cookie', buildSessionCookie(sessionValue, isSecureRequest(request), 60 * 60 * 24 * 30));
    return { ok: true as const };
  });

  app.post('/v1/auth/logout', async (request, reply) => {
    reply.header('set-cookie', buildSessionCookie('', isSecureRequest(request), 0));
    return { ok: true as const };
  });

  // ---- Built-in Remote Access (LAN direct proxy & Cloudflare Quick Tunnel, Host-only control) ----
  const startRemoteSchema = z
    .object({
      mode: z.enum(['quick', 'lan']).optional(),
    })
    .optional();

  app.get('/v1/remote/tunnel', async request => {
    requireHuman(request, 'view remote tunnel status');
    const canControl = !isRemoteRequest(request);
    const status = remoteTunnel?.getStatus() ?? {
      status: 'stopped' as const,
      mode: null,
      publicUrl: null,
      accessToken: null,
      error: null,
      startedAt: null,
    };
    return {
      ...status,
      accessToken: canControl ? status.accessToken : null,
      canControl,
    };
  });

  app.post('/v1/remote/tunnel/start', async request => {
    requireHuman(request, 'start remote tunnel');
    requireLocalHost(request);
    if (!remoteTunnel) throw new HttpError(500, 'Remote tunnel is not available in this environment');
    const parsed = startRemoteSchema.parse(request.body ?? {});
    const status = await remoteTunnel.start(parsed?.mode ?? 'quick');
    return { ...status, canControl: true as const };
  });

  app.post('/v1/remote/tunnel/stop', async request => {
    requireHuman(request, 'stop remote tunnel');
    requireLocalHost(request);
    if (!remoteTunnel) throw new HttpError(500, 'Remote tunnel is not available in this environment');
    const status = remoteTunnel.stop();
    return { ...status, canControl: true as const };
  });

  // ---- Local Desktop Helpers ----
  app.post('/v1/local/pick-directory', async request => {
    requireHuman(request, 'pick a local directory');
    requireLocalHost(request);
    const data = localDirectoryPickSchema.parse(request.body ?? {});
    return pickDirectory(data.initialPath);
  });

  // ---- Projects ----
  app.get('/v1/projects', async request => {
    const projectId = request.agent?.projectId ?? null;
    const { rows } = await pool.query<Parameters<typeof mapProject>[0]>(
      `SELECT id, name, description, root_path, default_agent_id, parallel_mode, created_at
       FROM projects WHERE ($1 IS NULL OR id = $1) ORDER BY created_at ASC, id ASC`,
      [projectId],
    );
    return rows.map(mapProject);
  });

  app.post('/v1/projects', async (request, reply) => {
    requireHuman(request, 'create projects');
    const data = projectCreateSchema.parse(request.body);
    const id = randomUUID();
    const project = await transaction(pool, async client => {
      if (data.defaultAgentId) {
        const ag = (
          await client.query<{ project_id: string | null }>('SELECT project_id FROM agents WHERE id = $1', [
            data.defaultAgentId,
          ])
        ).rows[0];
        if (!ag) throw new HttpError(400, 'Default agent not found');
        if (ag.project_id) throw new HttpError(400, 'This agent is already bound to another project');
      }
      const resolvedDefaultAgentId = data.defaultAgentId ?? (await pickFallbackProjectDefaultAgent(client, id));
      const row = (
        await client.query<Parameters<typeof mapProject>[0]>(
          `INSERT INTO projects(id, name, description, root_path, default_agent_id, parallel_mode)
         VALUES($1, $2, $3, $4, $5, $6)
         RETURNING id, name, description, root_path, default_agent_id, parallel_mode, created_at`,
          [id, data.name, data.description, data.rootPath, resolvedDefaultAgentId, data.parallelMode],
        )
      ).rows[0]!;
      notifyAfterCommit(client, streams.publish, { type: 'board_updated', projectId: id, reason: 'project_created' });
      return mapProject(row);
    });
    return reply.code(201).send(project);
  });

  app.get('/v1/projects/:id', async request => {
    const id = idParam(request);
    if (request.agent?.projectId && request.agent.projectId !== id)
      throw new HttpError(403, 'This agent does not have access to this project');
    const row = (
      await pool.query<Parameters<typeof mapProject>[0]>(
        `SELECT id, name, description, root_path, default_agent_id, parallel_mode, created_at
       FROM projects WHERE id = $1`,
        [id],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, 'Project not found');
    return mapProject(row);
  });

  app.patch('/v1/projects/:id', async request => {
    requireHuman(request, 'update project settings');
    const id = idParam(request);
    const data = projectUpdateSchema.parse(request.body);
    return transaction(pool, async client => {
      const existing = await client.query('SELECT 1 FROM projects WHERE id = $1', [id]);
      if (!existing.rowCount) throw new HttpError(404, 'Project not found');
      if (data.defaultAgentId) {
        const ag = (
          await client.query<{ project_id: string | null }>('SELECT project_id FROM agents WHERE id = $1', [
            data.defaultAgentId,
          ])
        ).rows[0];
        if (!ag) throw new HttpError(400, 'Default agent not found');
        if (ag.project_id && ag.project_id !== id)
          throw new HttpError(400, 'This agent does not belong to this project');
      }
      const row = (
        await client.query<Parameters<typeof mapProject>[0]>(
          `UPDATE projects SET
           name = COALESCE($2, name),
           description = COALESCE($3, description),
           root_path = COALESCE($4, root_path),
           default_agent_id = CASE WHEN $5 = 1 THEN $6 ELSE default_agent_id END,
           parallel_mode = COALESCE($7, parallel_mode)
         WHERE id = $1
         RETURNING id, name, description, root_path, default_agent_id, parallel_mode, created_at`,
          [
            id,
            data.name ?? null,
            data.description ?? null,
            data.rootPath ?? null,
            data.defaultAgentId !== undefined ? 1 : 0,
            data.defaultAgentId ?? null,
            data.parallelMode ?? null,
          ],
        )
      ).rows[0]!;
      notifyAfterCommit(client, streams.publish, { type: 'board_updated', projectId: id, reason: 'project_updated' });
      return mapProject(row);
    });
  });

  app.delete('/v1/projects/:id', async request => {
    requireHuman(request, 'delete projects');
    const id = idParam(request);
    let attachmentPaths: string[] = [];
    await transaction(pool, async client => {
      const existing = await client.query('SELECT 1 FROM projects WHERE id = $1', [id]);
      if (!existing.rowCount) throw new HttpError(404, 'Project not found');
      const count = (await client.query<{ c: number }>('SELECT COUNT(*) AS c FROM projects')).rows[0]!.c;
      if (count <= 1) throw new HttpError(422, 'At least one project must be kept');
      const runningCardAgents = (
        await client.query<{ agent_id: string; card_id: string }>(
          `SELECT cp.agent_id, cp.card_id
           FROM card_participants cp
           JOIN cards c ON c.id = cp.card_id
           WHERE c.project_id = $1
             AND cp.processing_until IS NOT NULL
             AND cp.processing_until > strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')`,
          [id],
        )
      ).rows;
      const runningAssistantRuns = (
        await client.query<{ id: string; agent_id: string }>(
          `SELECT id, agent_id
           FROM project_assistant_runs
           WHERE project_id = $1 AND status = 'running'`,
          [id],
        )
      ).rows;
      attachmentPaths = await collectStoragePathsForProject(client, id);
      await client.query('DELETE FROM projects WHERE id = $1', [id]);
      for (const running of runningCardAgents) {
        notifyAfterCommit(client, streams.publish, {
          type: 'command',
          command: 'stop-agent',
          agentId: running.agent_id,
          cardId: running.card_id,
        });
      }
      for (const run of runningAssistantRuns) {
        notifyAfterCommit(client, streams.publish, {
          type: 'command',
          command: 'stop-assistant-run',
          agentId: run.agent_id,
          runId: run.id,
        });
      }
      notifyAfterCommit(client, streams.publish, { type: 'board_updated', reason: 'project_deleted' });
    });
    if (attachmentPaths.length > 0) {
      await unlinkStoragePaths(options.uploadsRoot, attachmentPaths);
    }
    return { ok: true };
  });

  // ---- Attachments ----
  app.register(async uploadScope => {
    uploadScope.removeAllContentTypeParsers();
    uploadScope.addContentTypeParser('*', (_request, payload, done) => {
      done(null, payload);
    });

    uploadScope.post('/v1/attachments', async (request, reply) => {
      const query = attachmentUploadQuery.parse(request.query);
      const rawLength = request.headers['content-length'];
      const parsedLength = typeof rawLength === 'string' && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
      const mimeFromHeader =
        typeof request.headers['content-type'] === 'string' ? request.headers['content-type'] : undefined;
      const attachment = await uploadAttachment(
        pool,
        request.actor,
        {
          projectId: query.projectId,
          cardId: query.cardId,
          imagesOnly: query.imagesOnly === true,
          filename: query.filename,
          mimeType: query.mimeType ?? mimeFromHeader,
          contentLength: parsedLength,
          stream: request.body as Readable,
        },
        options.uploadsRoot,
        streams.publish,
      );
      return reply.code(201).send(attachment);
    });
  });

  app.post('/v1/attachments/clone', async (request, reply) => {
    requireHuman(request, 'clone attachments');
    const data = attachmentCloneSchema.parse(request.body);
    const attachments = await cloneAttachments(pool, request.actor, data, options.uploadsRoot);
    return reply.code(201).send({ attachments });
  });

  app.get('/v1/attachments/:id/preview', async request => {
    return previewAttachmentText(pool, request.actor, idParam(request), options.uploadsRoot);
  });

  app.post('/v1/attachments/:id/reveal', async request => {
    requireHuman(request, 'reveal files in the local file manager');
    requireLocalHost(request);
    const localPath = await getAttachmentLocalPath(pool, request.actor, idParam(request), options.uploadsRoot);
    await revealFile(localPath);
    return { ok: true as const, localPath };
  });

  app.get('/v1/attachments/:id/content', async (request, reply) => {
    const query = attachmentContentQuery.parse(request.query);
    const content = await getAttachmentContent(pool, request.actor, idParam(request), options.uploadsRoot, {
      forceDownload: query.download === true,
    });
    return reply
      .header('content-type', content.contentType)
      .header('content-length', String(content.sizeBytes))
      .header('content-disposition', content.contentDisposition)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, max-age=3600')
      .send(createReadStream(content.filePath));
  });

  app.delete('/v1/attachments/:id', async request => {
    requireHuman(request, 'delete attachments');
    return deleteAttachment(pool, request.actor, idParam(request), options.uploadsRoot, streams.publish);
  });

  // ---- Cards ----
  app.get('/v1/cards', async request => {
    const query = cardListQuery.parse(request.query);
    return listCards(pool, request.actor, query);
  });

  app.post('/v1/cards', async (request, reply) => {
    const data = cardCreateSchema.parse(request.body);
    return reply.code(201).send(await createCard(pool, request.actor, data, streams.publish, options.uploadsRoot));
  });

  app.get('/v1/cards/:id', async request => {
    const query = cardDetailQuery.parse(request.query);
    return getCardDetail(pool, request.actor, idParam(request), options.uploadsRoot, query);
  });

  app.patch('/v1/cards/:id', async request => {
    const data = cardUpdateSchema.parse(request.body);
    return updateCard(pool, request.actor, idParam(request), data, streams.publish, options.uploadsRoot);
  });

  app.patch('/v1/cards/:id/placement', async request => {
    requireHuman(request, 'update card wall placement');
    const data = cardPlacementUpdateSchema.parse(request.body);
    return updateCardPlacement(pool, idParam(request), data, streams.publish);
  });

  app.post('/v1/cards/:id/read', async request => {
    requireHuman(request, 'mark card comments as read');
    return markCardRead(pool, idParam(request), streams.publish);
  });

  app.post('/v1/cards/:id/status', async request => {
    requireHuman(request, 'change card status');
    const data = cardStatusChangeSchema.parse(request.body);
    return changeCardStatus(pool, request.actor, idParam(request), data, streams.publish);
  });

  app.post('/v1/cards/:id/start', async (request, reply) => {
    requireHuman(request, 'start agents');
    const data = cardStartSchema.parse(request.body ?? {});
    return reply.code(201).send(await startCardAgent(pool, request.actor, idParam(request), data, streams.publish));
  });

  app.post('/v1/cards/:id/clarify', async (request, reply) => {
    requireHuman(request, 'clarify cards');
    const data = cardClarifySchema.parse(request.body ?? {});
    return reply.code(201).send(await requestCardClarify(pool, request.actor, idParam(request), data, streams.publish));
  });

  app.post('/v1/cards/:id/comments', async (request, reply) => {
    const data = commentCreateSchema.parse(request.body);
    return reply
      .code(201)
      .send(await addComment(pool, request.actor, idParam(request), data, streams.publish, options.uploadsRoot));
  });

  app.post('/v1/cards/:id/outputs', async (request, reply) => {
    const data = cardOutputInputSchema.parse(request.body);
    return reply
      .code(201)
      .send(await addCardOutput(pool, request.actor, idParam(request), data, streams.publish, options.uploadsRoot));
  });

  app.delete('/v1/cards/:id/outputs/:outputId', async request => {
    return deleteCardOutput(
      pool,
      request.actor,
      idParam(request),
      idParam(request, 'outputId'),
      streams.publish,
      options.uploadsRoot,
    );
  });

  app.post('/v1/cards/:id/decisions', async (request, reply) => {
    const { actor } = requireAgent(request);
    const data = cardDecisionCreateSchema.parse(request.body);
    return reply.code(201).send(await createCardDecision(pool, actor, idParam(request), data, streams.publish));
  });

  app.post('/v1/cards/:id/decisions/:decisionId/resolve', async request => {
    requireHuman(request, 'resolve decisions');
    const data = cardDecisionResolveSchema.parse(request.body);
    return resolveCardDecision(
      pool,
      request.actor,
      idParam(request),
      idParam(request, 'decisionId'),
      data,
      streams.publish,
    );
  });

  app.post('/v1/cards/:id/decisions/:decisionId/dismiss', async request => {
    requireHuman(request, 'dismiss pending decisions');
    return dismissCardDecision(pool, idParam(request), idParam(request, 'decisionId'), streams.publish);
  });

  app.get('/v1/cards/:id/outputs/:outputId/preview', async request => {
    return previewOutputFile(
      pool,
      request.actor,
      idParam(request),
      idParam(request, 'outputId'),
      options.sandboxRoot,
      options.uploadsRoot,
    );
  });

  app.post('/v1/cards/:id/outputs/:outputId/reveal', async request => {
    requireHuman(request, 'reveal output files in the local file manager');
    requireLocalHost(request);
    const localPath = await getOutputLocalPath(
      pool,
      request.actor,
      idParam(request),
      idParam(request, 'outputId'),
      options.sandboxRoot,
      options.uploadsRoot,
    );
    await revealFile(localPath);
    return { ok: true as const, localPath };
  });

  app.get('/v1/cards/:id/git', async request => {
    requireHuman(request, 'inspect card Git changes');
    return getCardGitSummary(pool, idParam(request));
  });

  app.get('/v1/cards/:id/git/diff', async request => {
    requireHuman(request, 'inspect card Git diffs');
    const query = cardGitDiffQuerySchema.parse(request.query);
    return getCardGitFileDiff(pool, idParam(request), query);
  });

  app.post('/v1/cards/:id/archive', async request => {
    requireHuman(request, 'archive cards');
    const body = z
      .object({ archived: z.boolean().default(true) })
      .strict()
      .parse(request.body ?? {});
    return archiveCard(pool, idParam(request), body.archived, streams.publish, {
      sandboxRoot: options.sandboxRoot,
      localDir: options.localDir,
    });
  });

  app.delete('/v1/cards/:id', async request => {
    requireHuman(request, 'delete cards');
    return deleteCard(pool, idParam(request), streams.publish, options.uploadsRoot, {
      sandboxRoot: options.sandboxRoot,
      localDir: options.localDir,
    });
  });

  app.post('/v1/cards/:id/participants', async (request, reply) => {
    requireHuman(request, 'add collaborators');
    const data = cardParticipantAddSchema.parse(request.body);
    return reply.code(201).send(await addCardParticipant(pool, idParam(request), data, streams.publish));
  });

  app.post('/v1/cards/:id/stop', async (request, reply) => {
    requireHuman(request, 'stop agents');
    return reply.code(201).send(await stopAllCardAgents(pool, request.actor, idParam(request), streams.publish));
  });

  app.post('/v1/cards/:id/agents/:agentId/stop', async (request, reply) => {
    requireHuman(request, 'stop agents');
    return reply
      .code(201)
      .send(await stopCardAgent(pool, request.actor, idParam(request), idParam(request, 'agentId'), streams.publish));
  });

  app.post('/v1/cards/:id/agents/:agentId/retry', async (request, reply) => {
    requireHuman(request, 'retry agents');
    return reply
      .code(201)
      .send(await retryCardAgent(pool, request.actor, idParam(request), idParam(request, 'agentId'), streams.publish));
  });

  app.post('/v1/cards/:id/processing', async request => {
    const { actor } = requireAgent(request);
    const data = processingReportSchema.parse(request.body ?? {});
    return reportProcessing(pool, actor, idParam(request), data, streams.publish);
  });

  app.post('/v1/cards/:id/processing/clear', async request => {
    const { actor } = requireAgent(request);
    const data = processingClearSchema.parse(request.body ?? {});
    return clearProcessing(pool, actor, idParam(request), data, streams.publish);
  });

  app.get('/v1/cards/:id/runs', async request => {
    const query = z
      .object({ limit: z.coerce.number().int().min(1).max(50).default(15) })
      .strict()
      .parse(request.query);
    return listCardRuns(pool, request.actor, idParam(request), query.limit);
  });

  app.post('/v1/cards/:id/runs/steps', async request => {
    const { actor } = requireAgent(request);
    const data = cardRunStepsAppendSchema.parse(request.body ?? {});
    return appendCardRunSteps(pool, actor, idParam(request), data, streams.publish);
  });

  // ---- Events & SSE ----
  app.get('/v1/events', async request => {
    const query = eventQuery.parse(request.query);
    return listEvents(pool, request.actor, query, options.uploadsRoot);
  });

  app.get('/v1/events/stream', async (request, reply) => {
    const { projectId } = z.object({ projectId: uuid.optional() }).strict().parse(request.query);
    const effectiveProject = projectId ?? request.agent?.projectId ?? undefined;
    if (request.agent?.projectId && effectiveProject && request.agent.projectId !== effectiveProject) {
      throw new HttpError(403, 'This agent is not allowed to subscribe to this project event stream');
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-accel-buffering': 'no',
    });
    if (!streams.subscribe(reply.raw, { projectId: effectiveProject, agentId: request.agent?.id })) {
      reply.raw.end();
    }
  });

  // ---- Agents ----
  app.get('/v1/agents', async request => {
    const { projectId } = z.object({ projectId: uuid.optional() }).strict().parse(request.query);
    const effectiveProjectId = projectId ?? request.agent?.projectId ?? undefined;
    if (request.agent?.projectId && effectiveProjectId !== request.agent.projectId) {
      throw new HttpError(403, 'This agent does not have access to this project');
    }
    return { agents: await listAgents(pool, effectiveProjectId) };
  });

  app.get('/v1/agents/drivers', async request => {
    requireHuman(request, 'inspect installed local CLI drivers');
    const installed = options.detectDrivers ? await options.detectDrivers() : [];
    const countRow = (await pool.query<{ c: number }>('SELECT COUNT(*) AS c FROM agents')).rows[0];
    return {
      installed,
      all: [...driverTypeSchema.options],
      totalAgents: Number(countRow?.c ?? 0),
      maxAgentsTotal: options.maxAgentsTotal ?? DEFAULT_MAX_AGENTS_TOTAL,
    };
  });

  app.get('/v1/agents/drivers/:driver/models', async request => {
    requireHuman(request, 'inspect available driver models');
    const driver = driverTypeSchema.parse((request.params as Record<string, string>).driver);
    const query = z.object({ refresh: optionalQueryBoolean }).strict().parse(request.query);
    if (!options.listDriverModels) {
      return { driver, supported: false, models: [] } satisfies AgentDriverModelsResponse;
    }
    return options.listDriverModels(driver, { refresh: query.refresh === true });
  });

  app.get('/v1/agents/me', async request => {
    const { agent } = requireAgent(request);
    return agent;
  });

  app.post('/v1/agents', async (request, reply) => {
    requireHuman(request, 'register agents');
    const data = agentRegisterSchema.parse(request.body);
    return reply.code(201).send(await registerAgent(pool, data, streams.publish));
  });

  app.post('/v1/agents/spawn', async (request, reply) => {
    const data = agentSpawnSchema.parse(request.body ?? {});
    if (!options.detectDrivers || !options.launchAgentCredential) {
      throw new HttpError(500, 'Local agent spawning is not supported in this environment');
    }
    const result = await spawnAgent(
      pool,
      request.actor,
      data,
      {
        apiBase: options.getApiBase?.() ?? 'http://127.0.0.1:3100/v1',
        localDir: options.localDir,
        detectDrivers: options.detectDrivers,
        launchCredential: options.launchAgentCredential,
        maxTotal: options.maxAgentsTotal,
      },
      streams.publish,
    );
    return reply.code(201).send(result);
  });

  app.post('/v1/agents/redetect', async request => {
    requireHuman(request, 'redetect local agents');
    if (!options.redetectAgents) {
      throw new HttpError(500, 'Automatic local agent detection is not supported in this environment');
    }
    return options.redetectAgents();
  });

  app.patch('/v1/agents/:id', async request => {
    requireHuman(request, 'update agent settings');
    const data = agentUpdateSchema.parse(request.body);
    return updateAgent(pool, idParam(request), data, streams.publish);
  });

  app.delete('/v1/agents/:id', async request => {
    requireHuman(request, 'delete agents');
    return deleteAgent(pool, idParam(request), streams.publish, options.localDir);
  });

  app.post('/v1/agents/presence', async request => {
    const { agent } = requireAgent(request);
    const data = agentPresenceReportSchema.parse(request.body);
    return reportPresence(pool, agent, data, streams.publish);
  });

  app.post('/v1/agents/:id/login', async (request, reply) => {
    requireHuman(request, 'start device login');
    const res = await requestAgentLogin(pool, idParam(request), streams.publish);
    return reply.code(res.created ? 201 : 200).send(res.request);
  });

  app.post('/v1/agents/:id/login/:requestId/cancel', async request => {
    requireHuman(request, 'cancel device login');
    return cancelAgentLogin(pool, idParam(request), idParam(request, 'requestId'), streams.publish);
  });

  app.post('/v1/agents/login/:requestId/progress', async request => {
    const { agent } = requireAgent(request);
    const data = agentLoginProgressSchema.parse(request.body);
    return reportLoginProgress(pool, agent, idParam(request, 'requestId'), data, streams.publish);
  });

  // ---- Project Assistant & AI Card Drafting ----
  app.get('/v1/assistant/runs', async request => {
    requireHuman(request, 'view project assistant history');
    const query = z
      .object({
        projectId: uuid,
        kind: assistantRunKindSchema.optional(),
        threadId: uuid.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .strict()
      .parse(request.query);
    return { runs: await listAssistantRuns(pool, query) };
  });

  app.post('/v1/assistant/runs', async (request, reply) => {
    requireHuman(request, 'start project assistant runs');
    const data = assistantRunCreateSchema.parse(request.body);
    return reply.code(201).send(await createAssistantRun(pool, data, streams.publish));
  });

  app.get('/v1/assistant/runs/:id', async request => {
    requireHuman(request, 'view assistant run details');
    return getAssistantRun(pool, idParam(request));
  });

  app.post('/v1/assistant/runs/:id/cancel', async request => {
    requireHuman(request, 'cancel assistant runs');
    return cancelAssistantRun(pool, idParam(request), streams.publish);
  });

  app.post('/v1/assistant/runs/:id/apply', async request => {
    requireHuman(request, 'apply assistant proposals');
    const data = assistantProposalApplySchema.parse(request.body);
    return applyAssistantProposals(pool, request.actor, idParam(request), data.actions, streams.publish);
  });

  app.post('/v1/agents/assistant-runs/claim', async request => {
    const { agent } = requireAgent(request);
    const claimed = await claimNextAssistantRun(pool, agent, streams.publish, options.uploadsRoot);
    return { claimed };
  });

  app.post('/v1/agents/assistant-runs/:id/progress', async request => {
    const { agent } = requireAgent(request);
    const data = assistantRunProgressSchema.parse(request.body);
    return reportAssistantRunProgress(pool, agent, idParam(request), data, streams.publish);
  });

  app.post('/v1/agents/assistant-runs/:id/stream', async request => {
    const { agent } = requireAgent(request);
    const data = assistantRunStreamSchema.parse(request.body);
    return streamAssistantRunDelta(pool, agent, idParam(request), data, streams.publish);
  });
}
