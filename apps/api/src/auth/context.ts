import { createHash } from 'node:crypto';
import type { AgentIdentity } from '@slate/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from '../db/pool.js';
import { HttpError } from '../http/errors.js';

export type RequestActor =
  | { kind: 'human'; id: string; name: string }
  | { kind: 'agent'; id: string; name: string; driver: AgentIdentity['driver']; projectId: string | null };

declare module 'fastify' {
  interface FastifyRequest {
    agent?: AgentIdentity;
    actor: RequestActor;
  }
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const LOCAL_HUMAN: RequestActor = { kind: 'human', id: 'local-user', name: '我' };
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function buildAllowedOrigins(webOrigin: string): Set<string> {
  const origins = new Set([webOrigin]);
  try {
    const parsed = new URL(webOrigin);
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      const altHost = parsed.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
      origins.add(`http://${altHost}${parsed.port ? `:${parsed.port}` : ''}`);
    }
  } catch {
    /* keep exact string */
  }
  return origins;
}

export async function registerAuthContext(app: FastifyInstance, pool: Pool, webOrigin: string) {
  const allowedOrigins = buildAllowedOrigins(webOrigin);
  app.decorateRequest('agent', undefined);
  app.decorateRequest('actor', null as never);

  app.addHook('preHandler', async (request: FastifyRequest) => {
    if (request.url === '/health') {
      request.actor = LOCAL_HUMAN;
      return;
    }

    const auth = request.headers.authorization;
    if (auth !== undefined) {
      const match = /^Bearer\s+([A-Za-z0-9_-]{16,256})$/.exec(auth);
      if (!match) throw new HttpError(401, 'Invalid agent credential format');
      const tokenHash = sha256(match[1]!);
      const row = (
        await pool.query<{
          id: string;
          name: string;
          driver: AgentIdentity['driver'];
          auth_mode: AgentIdentity['authMode'];
          project_id: string | null;
          enabled: number;
        }>(`SELECT id, name, driver, auth_mode, project_id, enabled FROM agents WHERE token_hash = $1`, [tokenHash])
      ).rows[0];
      if (!row) throw new HttpError(401, 'Agent credential is invalid or has been deleted');
      request.agent = {
        id: row.id,
        name: row.name,
        driver: row.driver,
        authMode: row.auth_mode,
        projectId: row.project_id,
        enabled: !!row.enabled,
      };
      request.actor = {
        kind: 'agent',
        id: row.id,
        name: row.name,
        driver: row.driver,
        projectId: row.project_id,
      };
      return;
    }

    // Browser CSRF guard for mutating requests on localhost.
    if (MUTATING.has(request.method)) {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.has(origin)) {
        throw new HttpError(403, 'Request origin mismatch');
      }
    }
    request.actor = LOCAL_HUMAN;
  });
}
