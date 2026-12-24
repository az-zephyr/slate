import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { AgentIdentity } from '@slate/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from '../db/pool.js';
import { parseAgentConfig } from '../domain/agents.js';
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

export const SESSION_COOKIE_NAME = 'slate_session';

const LOCAL_HUMAN: RequestActor = { kind: 'human', id: 'local-user', name: '我' };
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'cf-connecting-ip',
  'tailscale-user-login',
] as const;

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

function safeEqualText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function deriveSessionToken(accessToken: string): string {
  return createHmac('sha256', accessToken).update('slate-human-session-v1').digest('hex');
}

export function verifyAccessToken(candidate: string, accessToken: string): boolean {
  return safeEqualText(candidate, accessToken);
}

function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) return part.slice(eqIdx + 1).trim();
  }
  return null;
}

export function hasValidHumanSession(cookieHeader: string | undefined, accessToken: string | null): boolean {
  if (!accessToken) return true;
  const cookie = readCookieValue(cookieHeader, SESSION_COOKIE_NAME);
  if (!cookie) return false;
  return safeEqualText(cookie, deriveSessionToken(accessToken));
}

export function isSecureRequest(request: FastifyRequest): boolean {
  if (request.protocol === 'https') return true;
  const forwardedProto = request.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (first === 'https') return true;
  }
  const origin = request.headers.origin;
  if (typeof origin === 'string' && origin.startsWith('https://')) return true;
  return false;
}

function isLoopbackHostHeader(rawHost: string): boolean {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return true;
  try {
    const parsed = new URL(`http://${trimmed}`);
    return LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function isRemoteRequest(request: FastifyRequest): boolean {
  for (const header of PROXY_HEADERS) {
    const val = request.headers[header];
    if (typeof val === 'string' && val.trim() !== '') return true;
    if (Array.isArray(val) && val.some(v => v.trim() !== '')) return true;
  }
  const host = request.headers.host;
  if (typeof host === 'string' && !isLoopbackHostHeader(host)) {
    return true;
  }
  const origin = request.headers.origin;
  if (typeof origin === 'string' && origin.trim() !== '') {
    try {
      const parsed = new URL(origin);
      if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function isApiPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?')[0] ?? '/';
  return pathname === '/v1' || pathname.startsWith('/v1/');
}

function isPublicAuthPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?')[0] ?? '/';
  return pathname === '/v1/auth/status' || pathname === '/v1/auth/login' || pathname === '/v1/auth/logout';
}

export async function registerAuthContext(
  app: FastifyInstance,
  pool: Pool,
  webOrigin: string,
  options: {
    getTunnelAuth?: () => { publicOrigin: string | null; accessToken: string | null };
  } = {},
) {
  const allowedOrigins = buildAllowedOrigins(webOrigin);
  const getTunnelAuth = options.getTunnelAuth;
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
          config: string;
        }>(`SELECT id, name, driver, auth_mode, project_id, enabled, config FROM agents WHERE token_hash = $1`, [
          tokenHash,
        ])
      ).rows[0];
      if (!row) throw new HttpError(401, 'Agent credential is invalid or has been deleted');
      request.agent = {
        id: row.id,
        name: row.name,
        driver: row.driver,
        authMode: row.auth_mode,
        projectId: row.project_id,
        enabled: !!row.enabled,
        config: parseAgentConfig(row.config),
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

    const tunnelAuth = getTunnelAuth?.() ?? { publicOrigin: null, accessToken: null };

    // Browser CSRF guard for mutating requests across loopback and the active quick tunnel origin.
    if (MUTATING.has(request.method)) {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.has(origin) && origin !== tunnelAuth.publicOrigin) {
        throw new HttpError(403, 'Request origin mismatch');
      }
    }

    if (
      isRemoteRequest(request) &&
      tunnelAuth.accessToken &&
      isApiPath(request.url) &&
      !isPublicAuthPath(request.url) &&
      !hasValidHumanSession(request.headers.cookie, tunnelAuth.accessToken)
    ) {
      throw new HttpError(401, 'Authentication required', { code: 'AUTH_REQUIRED' });
    }

    request.actor = LOCAL_HUMAN;
  });
}
