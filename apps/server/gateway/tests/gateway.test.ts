import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createGateway } from '../src/index.ts';

async function listen(server: http.Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  return `http://127.0.0.1:${address.port}`;
}

function close(server: http.Server) {
  server.closeAllConnections();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.close(error => error ? reject(error) : resolve());
  return promise;
}

test('gateway preserves API paths, headers, streaming and serves both static builds', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pm-gateway-'));
  await mkdir(path.join(directory, 'assets'));
  await writeFile(path.join(directory, 'index.html'), '<title>unified web</title>');
  await writeFile(path.join(directory, 'assets', 'app.js'), 'asset');
  const agentDirectory = await mkdtemp(path.join(tmpdir(), 'pm-agent-gateway-'));
  await mkdir(path.join(agentDirectory, 'assets'));
  await writeFile(path.join(agentDirectory, 'index.html'), '<title>agent web</title>');
  await writeFile(path.join(agentDirectory, 'assets', 'agent.js'), 'agent asset');
  const requests: { path: string | undefined; host: string | undefined; origin: string | undefined; cookie: string | undefined }[] = [];
  const streamResponse: { current?: http.ServerResponse } = {};
  const pm = http.createServer((req, res) => {
    requests.push({ path: req.url, host: req.headers.host, origin: req.headers.origin, cookie: req.headers.cookie });
    if (req.url === '/api/v1/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      streamResponse.current = res;
    } else res.writeHead(404, { 'content-type': 'application/json' }).end('{"pm":false}');
  });
  const agent = http.createServer((req, res) => {
    requests.push({ path: req.url, host: req.headers.host, origin: req.headers.origin, cookie: req.headers.cookie });
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"agent":false}');
  });
  const pmUrl = await listen(pm);
  const agentUrl = await listen(agent);
  const gateway = createGateway({ pmUrl, agentUrl, webDist: directory, agentWebDist: agentDirectory });
  const url = await listen(gateway);
  t.after(async () => {
    await close(gateway); await close(pm); await close(agent);
    await rm(directory, { recursive: true, force: true });
    await rm(agentDirectory, { recursive: true, force: true });
  });
  assert.match(await (await fetch(url + '/pm/project/example')).text(), /unified web/);
  assert.match(await (await fetch(url + '/agent/workspace')).text(), /agent web/);
  assert.match(await (await fetch(url + '/agent/')).text(), /agent web/);
  const legacyPage = await fetch(url + '/pm/agent/thread/example', { redirect: 'manual' });
  assert.equal(legacyPage.status, 308);
  assert.equal(legacyPage.headers.get('location'), '/agent/thread/example');
  assert.equal(legacyPage.headers.get('cache-control'), 'no-store');
  const legacyQuery = await fetch(url + '/pm/agent/runs?view=business&taskId=T-1', { redirect: 'manual' });
  assert.equal(legacyQuery.status, 308);
  assert.equal(legacyQuery.headers.get('location'), '/agent/runs?view=business&taskId=T-1');
  const legacyRoot = await fetch(url + '/pm/agent', { redirect: 'manual' });
  assert.equal(legacyRoot.status, 308);
  assert.equal(legacyRoot.headers.get('location'), '/agent');
  const legacyConsent = await fetch(url + '/pm/connect-agent?client=abc', { redirect: 'manual' });
  assert.equal(legacyConsent.status, 308);
  assert.equal(legacyConsent.headers.get('location'), '/agent/connect-agent?client=abc');
  const legacyPost = await fetch(url + '/pm/agent/thread/example', { method: 'POST', body: 'private', redirect: 'manual' });
  assert.equal(legacyPost.status, 405);
  assert.equal(await (await fetch(url + '/pm/assets/app.js')).text(), 'asset');
  assert.equal(await (await fetch(url + '/agent/assets/agent.js')).text(), 'agent asset');
  assert.equal((await fetch(url + '/pm/assets/missing.js')).status, 404);
  assert.equal((await fetch(url + '/agent/assets/missing.js')).status, 404);
  assert.equal((await fetch(url + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(url + '/agent/..%2f..%2fsecret')).status, 400);
  const appPage = await fetch(url + '/pm/project/example');
  assert.equal(appPage.headers.get('content-security-policy'), "frame-ancestors 'self'");
  const agentPage = await fetch(url + '/agent/workspace');
  assert.equal(agentPage.headers.get('content-security-policy'), "frame-ancestors 'self'");
  const agentConsent = await fetch(url + '/agent/connect-agent');
  assert.equal(agentConsent.headers.get('cache-control'), 'no-store');
  assert.match(agentConsent.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  const account = await fetch(url + '/pm/account/recovery');
  assert.equal(account.headers.get('cache-control'), 'no-store');
  assert.equal(account.headers.get('referrer-policy'), 'no-referrer');
  assert.match(account.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  const response = await fetch(url + '/agent/api/missing?x=1', { headers: { origin: url, cookie: 'pm_v4_session=sample' } });
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '{"agent":false}');
  assert.deepEqual(requests.at(-1), { path: '/api/missing?x=1', host: new URL(url).host, origin: url, cookie: 'pm_v4_session=sample' });
  const prefixedAgent = await fetch(url + '/pm-api/agent/api/missing?x=1', { headers: { origin: url, cookie: 'pm_v4_session=prefixed' } });
  assert.equal(prefixedAgent.status, 404);
  assert.deepEqual(requests.at(-1), { path: '/api/missing?x=1', host: new URL(url).host, origin: url, cookie: 'pm_v4_session=prefixed' });
  const prefixedPm = await fetch(url + '/pm-api/api/v1/missing?x=1', { headers: { origin: url, cookie: 'pm_v4_session=prefixed' } });
  assert.equal(prefixedPm.status, 404);
  assert.deepEqual(requests.at(-1), { path: '/api/v1/missing?x=1', host: new URL(url).host, origin: url, cookie: 'pm_v4_session=prefixed' });
  assert.equal((await fetch(url + '/pm-api/unknown')).status, 404);
  assert.equal((await fetch(url + '/api/v1/missing')).status, 404);
  assert.equal((await fetch(url + '/health/ready')).status, 404);
  for (const route of ['/mcp', '/oauth/mcp/authorize?client_id=fixture', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    await fetch(url + route);
    assert.equal(requests.at(-1)?.path, route, route);
  }
  const stream = await fetch(url + '/api/v1/events');
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: first/);
  assert.ok(streamResponse.current);
  streamResponse.current.end('data: second\n\n');
  assert.match(new TextDecoder().decode((await reader.read()).value), /data: second/);
});

test('gateway denies private PM proof paths before proxying bodies, credentials or upgrades', async t => {
  const received: { url: string | undefined; headers: http.IncomingHttpHeaders; body: string }[] = [];
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    received.push({ url: req.url, headers: req.headers, body });
    res.setHeader('x-private-proof', 'must-not-leak');
    res.end('private-upstream-body');
  });
  let upgrades = 0;
  upstream.on('upgrade', (_req, socket) => { upgrades++; socket.end(); });
  const upstreamUrl = await listen(upstream);
  const gateway = createGateway({ pmUrl: upstreamUrl, agentUrl: upstreamUrl, webDevUrl: upstreamUrl });
  const url = await listen(gateway);
  t.after(async () => { await close(gateway); await close(upstream); });
  for (const route of [
    '/api/v1/internal', '/api/v1/internal/', '/api/v1/internal/agent-tools/reconcile?operationId=secret',
    '/api/v1/%69nternal/agent-tools/reconcile', '/api/v1/in%74ernal/agent-tools/reconcile',
    '/api/v1/public/../internal/agent-tools/reconcile',
    '/pm-api/api/v1/internal', '/pm-api/api/v1/internal/', '/pm-api/api/v1/internal/agent-tools/reconcile?operationId=secret',
    '/pm-api/api/v1/%69nternal/agent-tools/reconcile', '/pm-api/api/v1/in%74ernal/agent-tools/reconcile',
    '/pm-api/api/v1/public/../internal/agent-tools/reconcile',
  ]) {
    const response = await fetch(url + route, { method: 'POST',
      headers: { authorization: 'Bearer private-service-proof', cookie: 'pm_v4_session=private', 'content-type': 'application/json' },
      body: '{"requestHash":"private-body"}' });
    assert.equal(response.status, 404, route);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-private-proof'), null);
    assert.equal(await response.text(), '');
  }
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    const response = await fetch(url + '/api/v1/internal/agent-tools/reconcile', { method });
    assert.equal(response.status, 404);
  }
  const encodedSeparator = await fetch(url + '/api/v1/internal%2fagent-tools/reconcile');
  assert.equal(encodedSeparator.status, 400);
  assert.equal(received.length, 0, 'private body and headers never reach any PM, Agent or dev upstream');
  const address = new URL(url), socket = net.connect(Number(address.port), address.hostname);
  await once(socket, 'connect');
  socket.write(`GET /api/v1/%69nternal/agent-tools/reconcile HTTP/1.1\r\nHost: ${address.host}\r\nAuthorization: Bearer private-service-proof\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
  let response = '';
  for await (const chunk of socket) response += chunk.toString();
  assert.match(response, /^HTTP\/1\.1 404/);
  assert.doesNotMatch(response, /private-service-proof|private-upstream-body|x-private-proof/);
  assert.equal(upgrades, 0);
  assert.equal(received.length, 0);
  for (const route of ['/api/v1/internalish', '/api/v1/agent-tools', '/agent/api/mcp/clients']) {
    assert.equal((await fetch(url + route)).status, 200, 'neighboring public routes retain their original proxy behavior');
  }
  assert.deepEqual(received.map(item => item.url), ['/api/v1/internalish', '/api/v1/agent-tools', '/api/mcp/clients']);
});

test('gateway forwards WebSocket upgrades and Vite dev traffic without changing Origin', async t => {
  const agent = http.createServer();
  let agentRequest: { url: string | undefined; host: string | undefined; origin: string | undefined } | undefined;
  agent.on('upgrade', (req, socket) => {
    agentRequest = { url: req.url, host: req.headers.host, origin: req.headers.origin };
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nhello');
    socket.end();
  });
  const dev = http.createServer((req, res) => res.end(`vite:${req.url}`));
  const agentDev = http.createServer((req, res) => res.end(`agent-vite:${req.url}`));
  const agentUrl = await listen(agent);
  const devUrl = await listen(dev);
  const agentDevUrl = await listen(agentDev);
  const gateway = createGateway({ agentUrl, webDevUrl: devUrl, agentWebDevUrl: agentDevUrl });
  const url = await listen(gateway);
  t.after(async () => { await close(gateway); await close(agent); await close(dev); await close(agentDev); });
  assert.equal(await (await fetch(url + '/agent/deep-link')).text(), 'agent-vite:/agent/deep-link');
  assert.equal(await (await fetch(url + '/pm/project/example')).text(), 'vite:/pm/project/example');
  assert.equal((await fetch(url + '/pm/agent/workspace', { redirect: 'manual' })).status, 308);
  const address = new URL(url);
  const socket = net.connect(Number(address.port), address.hostname);
  await once(socket, 'connect');
  socket.write(`GET /agent/api/terminal?x=1 HTTP/1.1\r\nHost: ${address.host}\r\nOrigin: ${url}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
  let result = '';
  for await (const chunk of socket) result += chunk.toString();
  assert.match(result, /^HTTP\/1\.1 101/);
  assert.match(result, /hello$/);
  assert.deepEqual(agentRequest, { url: '/api/terminal?x=1', host: address.host, origin: url });
});

test('gateway shutdown drains then closes persistent SSE connections within its own grace period', async t => {
  const upstream = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: ready\n\n'); });
  const upstreamUrl = await listen(upstream);
  const gateway = createGateway({ pmUrl: upstreamUrl });
  const url = await listen(gateway);
  t.after(() => { gateway.closeAllConnections(); upstream.closeAllConnections(); upstream.close(); });
  const response = await fetch(url + '/api/v1/events');
  const reader = response.body!.getReader();
  await reader.read();
  const ended = reader.read().catch(() => ({ done: true }));
  const stop = gateway.shutdown(20);
  assert.equal(gateway.shutdown(20), stop, 'shutdown is idempotent');
  await stop;
  assert.equal((await ended).done, true);
  assert.equal(gateway.listening, false);
});

test('gateway shutdown also releases upgraded WebSocket sockets and their upstream', async t => {
  const upstream = http.createServer();
  let upgraded: import('node:stream').Duplex | undefined;
  upstream.on('upgrade', (_req, socket) => {
    upgraded = socket;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  const upstreamUrl = await listen(upstream);
  const gateway = createGateway({ agentUrl: upstreamUrl });
  const url = new URL(await listen(gateway));
  const client = net.connect(Number(url.port), url.hostname);
  t.after(() => { client.destroy(); upgraded?.destroy(); upstream.close(); gateway.close(); });
  const connected = once(client, 'data');
  client.write('GET /agent/api/ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  await connected;
  assert.ok(upgraded);
  const closed = once(client, 'close');
  const upstreamEnded = once(upgraded, 'end');
  await gateway.shutdown(20);
  await Promise.all([closed, upstreamEnded]);
  assert.equal(gateway.listening, false);
});

test('gateway falls back to the PM build when the Agent Web dist is not deployed', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pm-gateway-'));
  await writeFile(path.join(directory, 'index.html'), '<title>pm fallback</title>');
  const emptyAgentDirectory = await mkdtemp(path.join(tmpdir(), 'pm-agent-empty-'));
  const gateway = createGateway({ webDist: directory, agentWebDist: emptyAgentDirectory });
  const url = await listen(gateway);
  t.after(async () => {
    await close(gateway);
    await rm(directory, { recursive: true, force: true });
    await rm(emptyAgentDirectory, { recursive: true, force: true });
  });
  assert.match(await (await fetch(url + '/agent/workspace')).text(), /pm fallback/);
  assert.match(await (await fetch(url + '/pm/project/example')).text(), /pm fallback/);
});
