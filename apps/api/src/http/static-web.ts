import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveStaticFile(webRoot: string, rawPathname: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  const rel = pathname.replace(/^\/+/, '');
  const candidate = resolve(webRoot, rel || 'index.html');
  const cmpRoot = process.platform === 'win32' ? webRoot.toLowerCase() : webRoot;
  const cmpCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const rootPrefix = cmpRoot.endsWith(sep) ? cmpRoot : `${cmpRoot}${sep}`;
  if (cmpCandidate !== cmpRoot && !cmpCandidate.startsWith(rootPrefix)) return null;
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return null;
}

export function registerStaticWeb(app: FastifyInstance, webDistDir: string) {
  const webRoot = resolve(webDistDir);
  const indexHtml = resolve(webRoot, 'index.html');
  if (!existsSync(indexHtml)) return;

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0] ?? '/';
    if (pathname === '/health' || pathname === '/v1' || pathname.startsWith('/v1/')) {
      return reply.code(404).send({ message: 'API endpoint not found' });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.code(404).send({ message: 'Page not found' });
    }

    const filePath = resolveStaticFile(webRoot, pathname);
    const target = filePath ?? (extname(pathname) ? null : indexHtml);
    if (!target) {
      return reply.code(404).send({ message: 'Static asset not found' });
    }

    const ext = extname(target).toLowerCase();
    reply.header('content-type', MIME_TYPES[ext] ?? 'application/octet-stream');
    if (pathname.startsWith('/assets/')) {
      reply.header('cache-control', 'public, max-age=31536000, immutable');
    } else if (target === indexHtml) {
      reply.header('cache-control', 'no-cache');
    }
    if (request.method === 'HEAD') {
      return reply.code(200).send();
    }
    return reply.send(createReadStream(target));
  });
}
