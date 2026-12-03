import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Duplex } from 'node:stream';

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

type GatewayOptions = {
  pmUrl?: string;
  agentUrl?: string;
  webDevUrl?: string;
  webDist?: string;
  agentWebDevUrl?: string;
  agentWebDist?: string;
};
type Destination = { target: URL; path: string };

function upstream(value: string): URL {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`Invalid gateway upstream: ${value}`);
  }
  return url;
}

/** PM's shared-origin mount. The prefix aliases this gateway's root. */
const PM_API_PREFIX = '/pm-api';
const PM_WEB_PREFIX = '/pm';
const AGENT_WEB_PREFIX = '/agent';

function privatePmPath(pathname: string): boolean {
  return pathname === '/api/v1/internal' || pathname.startsWith('/api/v1/internal/');
}

/**
 * The Agent UI moved from `/pm/agent/*` to the extracted `/agent/*` application.
 * Keep old bookmarks, notifications and PM links reachable for one release.
 * Only GET/HEAD links move; a write is never replayed to the static app.
 */
function agentWebRedirect(target: string): string | null {
  if (!target.startsWith('/') || target.startsWith('//')) return null;
  const queryIndex = target.indexOf('?');
  const rawPath = queryIndex < 0 ? target : target.slice(0, queryIndex);
  if (/%2f|%5c/i.test(rawPath)) return null;
  let pathname: string;
  try { pathname = decodeURIComponent(rawPath); } catch { return null; }
  if (pathname === '/pm/connect-agent' || pathname === '/connect-agent') return `/agent/connect-agent${queryIndex < 0 ? '' : target.slice(queryIndex)}`;
  if (pathname !== '/pm/agent' && !pathname.startsWith('/pm/agent/')) return null;
  return `${AGENT_WEB_PREFIX}${pathname.slice('/pm/agent'.length)}${queryIndex < 0 ? '' : target.slice(queryIndex)}`;
}

export function createGateway(options: GatewayOptions = {}) {
  const pm = upstream(options.pmUrl ?? process.env.PM_URL ?? 'http://127.0.0.1:4194');
  const agent = upstream(options.agentUrl ?? process.env.AGENT_URL ?? 'http://127.0.0.1:4325');
  const devValue = options.webDevUrl ?? process.env.WEB_DEV_URL;
  const dev = devValue ? upstream(devValue) : undefined;
  const agentDevValue = options.agentWebDevUrl ?? process.env.AGENT_WEB_DEV_URL;
  // A single-Vite checkout keeps serving `/agent` from the PM dev server until
  // the extracted application has its own dev role.
  const agentDev = agentDevValue ? upstream(agentDevValue) : dev;
  const webDist = path.resolve(options.webDist ?? process.env.WEB_DIST ?? path.join(repositoryRoot, 'apps/web/dist'));
  const agentWebDist = path.resolve(options.agentWebDist ?? process.env.AGENT_WEB_DIST ?? path.join(repositoryRoot, 'apps/agent-web/dist'));
  // A missing extracted build falls back to the PM dist for the rollback window.
  const agentWebDistReady = stat(path.join(agentWebDist, 'index.html')).then(info => info.isFile()).catch(() => false);

  function route(url: string): Destination | null | undefined {
    if (!url.startsWith('/') || url.startsWith('//')) throw new Error('Invalid request target');
    const rawPath = url.split('?', 1)[0]!;
    if (/%2f|%5c/i.test(rawPath)) throw new Error('Encoded path separator');
    const pathname = decodeURIComponent(new URL(url, 'http://gateway.invalid').pathname);
    // Service-authenticated reconciliation is private even when its path is percent-encoded.
    if (privatePmPath(pathname)) return null;
    // Standalone PM binaries call the raw API; the same-origin web mount reaches
    // the same gateway through `/pm-api`, so `/pm-api/api/...` and
    // `/pm-api/agent/api/...` are the prefixed forms of the routes below.
    if (pathname === PM_API_PREFIX || pathname.startsWith(`${PM_API_PREFIX}/`)) {
      if (!rawPath.startsWith(PM_API_PREFIX)) throw new Error('Invalid PM API path');
      const inner = pathname.slice(PM_API_PREFIX.length) || '/';
      if (privatePmPath(inner)) return null;
      if (inner === '/agent/api' || inner.startsWith('/agent/api/')) {
        return { target: agent, path: url.slice(PM_API_PREFIX.length + '/agent'.length) };
      }
      if (inner === '/api' || inner.startsWith('/api/') || inner === '/health' || inner.startsWith('/health/') || inner === '/openapi.json') {
        return { target: pm, path: url.slice(PM_API_PREFIX.length) };
      }
      return null;
    }
    // Only the external MCP protocol and OAuth discovery/handshake are public.
    // Grant introspection stays on the private service transport, never this gateway.
    if (pathname === '/mcp' ||
        pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/mcp' ||
        pathname === '/.well-known/oauth-authorization-server' ||
        /^\/oauth\/mcp\/(?:register|authorize|approval|decision|token)$/.test(pathname)) {
      return { target: agent, path: url };
    }
    if (pathname === '/agent/api' || pathname.startsWith('/agent/api/')) {
      if (!rawPath.startsWith('/agent/')) throw new Error('Invalid agent path');
      return { target: agent, path: url.slice('/agent'.length) };
    }
    if (pathname === '/api' || pathname.startsWith('/api/') || pathname === '/health' || pathname.startsWith('/health/') || pathname === '/openapi.json') {
      return { target: pm, path: url };
    }
    // `/agent/api` was handled above; the rest of the mount belongs to Agent Web.
    if (pathname === AGENT_WEB_PREFIX || pathname.startsWith(`${AGENT_WEB_PREFIX}/`)) {
      if (!rawPath.startsWith(`${AGENT_WEB_PREFIX}/`) && rawPath !== AGENT_WEB_PREFIX) throw new Error('Invalid agent web path');
      return agentDev ? { target: agentDev, path: url } : undefined;
    }
    return dev ? { target: dev, path: url } : undefined;
  }

  function proxy(req: IncomingMessage, res: ServerResponse, target: URL, requestPath: string) {
    const transport = target.protocol === 'https:' ? https : http;
    const outgoing = transport.request(target, { method: req.method, path: requestPath, headers: req.headers }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    });
    outgoing.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      if (!res.destroyed) res.end('{"error":"upstream_unavailable"}');
    });
    req.on('aborted', () => outgoing.destroy());
    res.on('close', () => { if (!res.writableFinished) outgoing.destroy(); });
    req.pipe(outgoing);
  }

  async function serveFile(req: IncomingMessage, res: ServerResponse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://gateway.invalid').pathname); }
    catch { res.writeHead(400).end(); return; }
    if (pathname.includes('\0') || pathname.includes('\\')) { res.writeHead(400).end(); return; }
    // Two builds share this origin. `/agent/*` is the extracted Agent Web app;
    // `/pm/*` and legacy root routes stay on PM. A missing Agent build falls back
    // to PM for one release so `/agent` can be rolled back without a new gateway.
    const agentWeb = pathname === AGENT_WEB_PREFIX || pathname.startsWith(`${AGENT_WEB_PREFIX}/`);
    const webPath = agentWeb
      ? pathname === AGENT_WEB_PREFIX ? '/' : pathname.slice(AGENT_WEB_PREFIX.length)
      : pathname === PM_WEB_PREFIX ? '/' : pathname.startsWith(`${PM_WEB_PREFIX}/`) ? pathname.slice(PM_WEB_PREFIX.length) : pathname;
    const dist = agentWeb && await agentWebDistReady ? agentWebDist : webDist;
    const filename = path.resolve(dist, `.${webPath}`);
    if (filename !== dist && !filename.startsWith(dist + path.sep)) { res.writeHead(403).end(); return; }
    let file = filename;
    let info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) {
      // Missing assets are errors, not successful HTML responses.
      const applicationRoute = webPath === '/';
      if ((!applicationRoute && path.extname(webPath)) || webPath.startsWith('/assets/') || webPath.startsWith('/fixtures/')) {
        res.writeHead(404).end(); return;
      }
      file = path.join(dist, 'index.html');
      info = await stat(file).catch(() => undefined);
    }
    if (!info?.isFile()) { res.writeHead(404).end(); return; }
    const headers: Record<string, string | number> = {
      'content-type': contentTypes[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      'x-content-type-options': 'nosniff',
      'cache-control': webPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    // Same-origin framing is allowed for the app surface; credential and recovery
    // pages must be top-level. Only frame-ancestors is sent on the app so the rest
    // of the application's CSP stays unset.
    const sensitive = pathname === '/connect-agent' || pathname === '/agent/connect-agent' || pathname === '/pm/connect-agent'
      || pathname === '/pm/account' || pathname.startsWith('/pm/account/')
      || pathname === '/pm/invitations/accept';
    if (path.extname(file).toLowerCase() === '.html') {
      headers['content-security-policy'] = sensitive
        ? "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        : "frame-ancestors 'self'";
    }
    if (sensitive) {
      headers['cache-control'] = 'no-store';
      headers['referrer-policy'] = 'no-referrer';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  const server = http.createServer((req, res) => {
    try {
      const redirect = req.method === 'GET' || req.method === 'HEAD' ? agentWebRedirect(req.url ?? '/') : null;
      if (redirect) { res.writeHead(308, { location: redirect, 'cache-control': 'no-store' }).end(); return; }
      const destination = route(req.url ?? '/');
      if (destination === null) res.writeHead(404, { 'cache-control': 'no-store' }).end();
      else if (destination) proxy(req, res, destination.target, destination.path);
      else void serveFile(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
    } catch { res.writeHead(400).end(); }
  });
  const connections = new Set<Duplex>();
  server.on('connection', socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  server.on('upgrade', (req, socket: Duplex, head) => {
    let destination: Destination | null | undefined;
    try { destination = route(req.url ?? '/'); } catch { socket.destroy(); return; }
    if (!destination) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
    const transport = destination.target.protocol === 'https:' ? https : http;
    const outgoing = transport.request(destination.target, { method: req.method, path: destination.path, headers: req.headers });
    // A client may reset during the handshake before the upstream upgrade lands.
    socket.on('error', () => outgoing.destroy());
    outgoing.on('upgrade', (response, upstreamSocket, upstreamHead) => {
      socket.write(`HTTP/${response.httpVersion} ${response.statusCode} ${response.statusMessage}\r\n`);
      for (let i = 0; i < response.rawHeaders.length; i += 2) socket.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`);
      socket.write('\r\n');
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
      socket.once('close', () => upstreamSocket.destroy());
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
    });
    outgoing.on('response', (response) => {
      socket.write(`HTTP/${response.httpVersion} ${response.statusCode} ${response.statusMessage}\r\n`);
      for (let i = 0; i < response.rawHeaders.length; i += 2) socket.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`);
      socket.write('\r\n');
      response.pipe(socket);
    });
    outgoing.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'));
    socket.on('close', () => outgoing.destroy());
    outgoing.end();
  });
  let stopping: Promise<void> | undefined;
  return Object.assign(server, {
    shutdown(graceMs = 5000): Promise<void> {
      stopping ??= new Promise<void>(resolve => {
        const timer = setTimeout(() => { for (const socket of connections) socket.destroy(); }, graceMs);
        timer.unref();
        server.close(() => { clearTimeout(timer); resolve(); });
      });
      return stopping;
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const host = process.env.PUBLIC_HOST?.trim() || '127.0.0.1';
  const rawPort = process.env.PUBLIC_PORT ?? '3224';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PUBLIC_PORT must be an integer between 1 and 65535');
  const server = createGateway();
  server.listen(port, host, () => console.log(`public gateway listening on http://${host.includes(':') ? `[${host}]` : host}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.shutdown(); });
}
