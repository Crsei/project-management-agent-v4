#!/usr/bin/env node
/**
 * Deployed same-origin smoke checks for the extracted Agent Web app. This does
 * not replace browser E2E; it proves routing, headers and asset wiring against a
 * running gateway. Usage: node scripts/agent-web-smoke.mjs [ORIGIN]
 */
const origin = (process.argv[2] ?? process.env.PM_PUBLIC_ORIGIN ?? 'http://127.0.0.1:3224').replace(/\/+$/, '');
const failures = [];

async function request(path, init) {
  try {
    return await fetch(`${origin}${path}`, { redirect: 'manual', ...init });
  } catch (error) {
    failures.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const page = await request('/agent/workspace');
if (page) {
  const body = await page.text();
  if (page.status !== 200) failures.push(`/agent/workspace status ${page.status}`);
  if (!/Dovspace Agent/.test(body)) failures.push('/agent/workspace does not serve the Agent boot document');
  if (!/\/agent\/assets\//.test(body)) failures.push('/agent/workspace has no Agent assets');
  if (!/frame-ancestors 'self'/.test(page.headers.get('content-security-policy') ?? '')) failures.push('/agent/workspace CSP does not allow same-origin framing');
  const asset = body.match(/\/agent\/assets\/[^"']+\.js/)?.[0];
  if (asset) {
    const response = await request(asset);
    if (!response || response.status !== 200) failures.push(`${asset} is not served`);
  }
}

const consent = await request('/agent/connect-agent');
if (consent) {
  if (consent.status !== 200) failures.push(`/agent/connect-agent status ${consent.status}`);
  if (consent.headers.get('cache-control') !== 'no-store') failures.push('/agent/connect-agent must not be cached');
  if (!/frame-ancestors 'none'/.test(consent.headers.get('content-security-policy') ?? '')) failures.push('/agent/connect-agent must not be frameable');
}

for (const [path, target] of [['/pm/agent/runs?view=business', '/agent/runs?view=business'], ['/pm/connect-agent', '/agent/connect-agent']]) {
  const response = await request(path);
  if (!response || response.status !== 308) failures.push(`${path} must redirect with 308`);
  else if (response.headers.get('location') !== target) failures.push(`${path} redirects to ${response.headers.get('location')}, expected ${target}`);
}

const access = await request('/agent/api/access');
if (access) {
  if (access.status !== 200) failures.push(`/agent/api/access status ${access.status}`);
  const body = await access.json().catch(() => null);
  if (!body || typeof body.authorized !== 'boolean') failures.push('/agent/api/access did not return the access document');
}

if (failures.length) {
  console.error(JSON.stringify({ status: 'failed', origin, failures }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ status: 'ok', origin, checked: ['/agent/workspace', '/agent/assets/*', '/agent/connect-agent', '/agent/api/access', '/pm/agent/*', '/pm/connect-agent'] }));
