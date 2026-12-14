import type { AgentRedetectResult, LocalDirectoryPickResult } from '@slate/contracts';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { registerAuthContext } from './auth/context.js';
import { config } from './config.js';
import type { Pool } from './db/pool.js';
import { createAgentRedetector } from './domain/agent-redetect.js';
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

  await registerAuthContext(app, options.pool, options.webOrigin ?? config.webOrigin);
  const streams = options.streams ?? new BoardEventStreams();
  const redetector = options.redetectAgents
    ? null
    : createAgentRedetector({
        getApiBase: () => {
          const addr = app.server.address();
          const port = addr && typeof addr === 'object' ? addr.port : config.port;
          return `http://127.0.0.1:${port}/v1`;
        },
      });
  app.addHook('preClose', async () => {
    streams.close();
    redetector?.close();
  });
  registerRoutes(app, options.pool, streams, {
    sandboxRoot: options.sandboxRoot ?? config.sandboxRoot,
    localDir: options.localDir ?? config.localDir,
    uploadsRoot: options.uploadsRoot ?? config.uploadsDir,
    ...(options.revealFile ? { revealFile: options.revealFile } : {}),
    ...(options.pickDirectory ? { pickDirectory: options.pickDirectory } : {}),
    redetectAgents: options.redetectAgents ?? (() => redetector!.redetect()),
  });
  app.get('/health', async () => {
    await options.pool.query('SELECT 1');
    return { ok: true, version: 'v2' };
  });
  const webDistDir = options.webDistDir !== undefined ? options.webDistDir : config.webDistDir;
  if (webDistDir) {
    registerStaticWeb(app, webDistDir);
  }
  return app;
}
