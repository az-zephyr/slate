import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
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

export const SESSION_COOKIE_NAME = 'slate_session';
export const MIN_ACCESS_TOKEN_LENGTH = 8;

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

export function parseOriginList(raw: string | undefined, envName = 'SLATE_PUBLIC_URL'): string[] {
  if (!raw || raw.trim() === '') return [];
  const results: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`${envName} 包含无效 URL：${trimmed}（应为完整 http:// 或 https:// 地址）`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`${envName} 仅支持 http:// 或 https:// 协议：${trimmed}`);
    }
    if (!results.includes(parsed.origin)) {
      results.push(parsed.origin);
    }
  }
  return results;
}

export function parseAccessToken(raw: string | undefined, envName = 'SLATE_ACCESS_TOKEN'): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length < MIN_ACCESS_TOKEN_LENGTH) {
    throw new Error(`${envName} 长度至少为 ${MIN_ACCESS_TOKEN_LENGTH} 个字符`);
  }
  return trimmed;
}

export function buildAllowedOrigins(webOrigin: string, publicOrigins: readonly string[] = []): Set<string> {
  const origins = new Set<string>();
  const rawList = [...webOrigin.split(','), ...publicOrigins];
  for (const raw of rawList) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
        if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
          const altHost = parsed.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
          origins.add(`http://${altHost}${parsed.port ? `:${parsed.port}` : ''}`);
        }
        continue;
      }
    } catch {
      /* keep exact string below */
    }
    origins.add(trimmed);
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

export function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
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

function isSameOriginHttpsProxy(request: FastifyRequest, origin: string): boolean {
  if (!origin.startsWith('https://')) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const forwardedHost = request.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string') {
    const first = forwardedHost.split(',')[0]?.trim().toLowerCase();
    if (first && first === originHost) return true;
  }
  const host = request.headers.host?.trim().toLowerCase();
  if (host && host === originHost && isRemoteRequest(request)) return true;
  return false;
}

export async function registerAuthContext(
  app: FastifyInstance,
  pool: Pool,
  webOrigin: string,
  options: {
    publicOrigins?: readonly string[];
    accessToken?: string | null;
    getDynamicRemoteState?: () => { publicOrigin: string | null; generatedAccessToken: string | null };
  } = {},
) {
  const allowedOrigins = buildAllowedOrigins(webOrigin, options.publicOrigins ?? []);
  const configuredAccessToken = options.accessToken ?? null;
  const getDynamicRemoteState = options.getDynamicRemoteState;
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

    const dynamicState = getDynamicRemoteState?.() ?? { publicOrigin: null, generatedAccessToken: null };

    // Browser CSRF guard for mutating requests across loopback, configured origins, active tunnel, and HTTPS same-origin proxies.
    if (MUTATING.has(request.method)) {
      const origin = request.headers.origin;
      if (
        origin &&
        !allowedOrigins.has(origin) &&
        origin !== dynamicState.publicOrigin &&
        !isSameOriginHttpsProxy(request, origin)
      ) {
        throw new HttpError(403, 'Request origin mismatch');
      }
    }

    const remoteRequest = isRemoteRequest(request);
    const activeAccessToken = configuredAccessToken ?? (remoteRequest ? dynamicState.generatedAccessToken : null);

    if (
      activeAccessToken &&
      isApiPath(request.url) &&
      !isPublicAuthPath(request.url) &&
      !hasValidHumanSession(request.headers.cookie, activeAccessToken)
    ) {
      throw new HttpError(401, 'Authentication required', { code: 'AUTH_REQUIRED' });
    }

    request.actor = LOCAL_HUMAN;
  });
}
