import type {
  AgentDriverModelsResponse,
  AgentRedetectResult,
  DriverType,
  LocalDirectoryPickResult,
} from '@slate/contracts';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { registerAuthContext } from './auth/context.js';
import { config } from './config.js';
import type { Pool } from './db/pool.js';
import { createAgentRedetector } from './domain/agent-redetect.js';
import { RemoteTunnelManager, type TunnelStarter } from './domain/remote-tunnel.js';
import { HttpError } from './http/errors.js';
import { BoardEventStreams } from './http/event-stream.js';
import { registerRoutes } from './http/routes.js';
import { registerStaticWeb } from './http/static-web.js';

export async function createApp(options: {
  pool: Pool;
  webOrigin?: string;
  sandboxRoot?: string;
  localDir?: string;
  uploadsRoot?: string;
  webDistDir?: string | null;
  revealFile?: (filePath: string) => Promise<void>;
  pickDirectory?: (initialPath?: string) => Promise<LocalDirectoryPickResult>;
  redetectAgents?: () => Promise<AgentRedetectResult>;
  detectDrivers?: () => Promise<DriverType[]>;
  listDriverModels?: (driver: DriverType, options?: { refresh?: boolean }) => Promise<AgentDriverModelsResponse>;
  launchAgentCredential?: (credentialFile: string) => Promise<{ started: boolean; message?: string }>;
  startRemoteTunnel?: TunnelStarter;
  maxAgentsTotal?: number;
  warmupAgentProbe?: boolean;
  streams?: BoardEventStreams;
  logger?: boolean;
}) {
  const app = Fastify({
    logger: options.logger ? { level: 'warn', redact: ['req.headers.authorization'] } : false,
    bodyLimit: 256 * 1024,
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError)
      return reply.code(400).send({ message: 'Invalid request parameters', issues: error.issues });
    if (error instanceof HttpError)
      return reply.code(error.statusCode).send({ message: error.message, ...error.details });
    if (
      error instanceof Error &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode < 500
    ) {
      return reply.code(error.statusCode).send({ message: error.message });
    }
    if (request.routeOptions.url?.includes('/login') || request.routeOptions.url?.includes('/presence')) {
      app.log.error('Agent presence or login request failed');
    } else {
      app.log.error({ err: error }, 'Request failed');
    }
    return reply.code(500).send({ message: 'Internal server error' });
  });

  const localDir = options.localDir ?? config.localDir;
  const webOrigin = options.webOrigin ?? config.webOrigin;
  const webDistDir = options.webDistDir !== undefined ? options.webDistDir : config.webDistDir;
  const getServerOrigin = () => {
    const addr = app.server.address();
    const port = addr && typeof addr === 'object' ? addr.port : config.port;
    return `http://127.0.0.1:${port}`;
  };
  const getTunnelTargetUrl = () => {
    if (webDistDir) return getServerOrigin();
    try {
      const parsed = new URL(webOrigin);
      if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
        return `http://127.0.0.1${parsed.port ? `:${parsed.port}` : ''}`;
      }
    } catch {
      /* fallback to API server origin */
    }
    return getServerOrigin();
  };
  const getApiBase = () => `${getServerOrigin()}/v1`;
  const remoteTunnel = new RemoteTunnelManager({
    getTargetUrl: getTunnelTargetUrl,
    log: app.log.child({ component: 'remote-tunnel' }, { level: options.logger ? 'info' : 'silent' }),
    localDir,
    ...(options.startRemoteTunnel ? { startTunnel: options.startRemoteTunnel } : {}),
  });
  await registerAuthContext(app, options.pool, webOrigin, {
    getTunnelAuth: () => remoteTunnel.getAuthOverlay(),
  });
  const streams = options.streams ?? new BoardEventStreams();
  const needsLauncher =
    !options.redetectAgents || !options.detectDrivers || !options.listDriverModels || !options.launchAgentCredential;
  const redetector = needsLauncher ? createAgentRedetector({ getApiBase }) : null;
  if (options.warmupAgentProbe && redetector) {
    redetector.warmup();
  }
  app.addHook('preClose', async () => {
    remoteTunnel.stop();
    streams.close();
    redetector?.close();
  });
  registerRoutes(app, options.pool, streams, {
    sandboxRoot: options.sandboxRoot ?? config.sandboxRoot,
    localDir,
    uploadsRoot: options.uploadsRoot ?? config.uploadsDir,
    remoteTunnel,
    getApiBase,
    ...(options.revealFile ? { revealFile: options.revealFile } : {}),
    ...(options.pickDirectory ? { pickDirectory: options.pickDirectory } : {}),
    redetectAgents: options.redetectAgents ?? (() => redetector!.redetect()),
    detectDrivers: options.detectDrivers ?? (() => redetector!.detectDrivers()),
    listDriverModels: options.listDriverModels ?? ((driver, opts) => redetector!.listDriverModels(driver, opts)),
    launchAgentCredential: options.launchAgentCredential ?? (file => redetector!.launchCredential(file)),
    ...(options.maxAgentsTotal !== undefined ? { maxAgentsTotal: options.maxAgentsTotal } : {}),
  });
  app.get('/health', async () => {
    await options.pool.query('SELECT 1');
    return { ok: true, version: 'v2' };
  });
  if (webDistDir) {
    registerStaticWeb(app, webDistDir);
  }
  return app;
}
