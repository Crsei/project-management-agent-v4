import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import {
  pullRequestRefSchema,
  pullRequestWriteRequestSchema,
  threadPullRequestLinkRequestSchema,
} from '@agent-workspace/contracts/source-control';
import { DurableError } from '../durable/errors.ts';
import { getThread, ThreadConflictError } from '../durable/threads.ts';
import { resolveReadExecution } from './authority.ts';
import { githubFailure } from './github.ts';
import {
  addThreadPullRequestLink,
  listThreadPullRequestLinks,
  removeThreadPullRequestLink,
} from './links.ts';
import {
  getPullRequestActivity,
  getPullRequestDetail,
  getPullRequestDiff,
  listPullRequests,
  writePullRequest,
} from './pull-requests.ts';
import { createPullRequestWorktree } from './pr-worktree.ts';

const listQuery = z.strictObject({
  state: z.enum(['open', 'closed', 'merged', 'all']).optional(),
  involvement: z.enum(['authored', 'reviewing']).optional(),
  workspaceId: z.string().min(1).max(256).optional(),
  query: z.string().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  // Aggregate listing is single-page; accept the client cursor without failing.
  cursor: z.string().min(1).max(128).optional(),
});

const diffQuery = z.strictObject({
  cursor: z.string().regex(/^[1-9][0-9]{0,4}$/u).optional(),
});

/** DELETE uses strict query parameters because DELETE request bodies are not universally forwarded. */
const removeQuery = z.strictObject({
  owner: z.string().regex(/^[A-Za-z0-9-]+$/u).max(100),
  repo: z.string().regex(/^[A-Za-z0-9_.-]+$/u).max(100),
});

const threadIdParam = z.string().min(1).max(256);
const pageNumberParam = z.coerce.number().int().positive();
const worktreeInput = z.strictObject({ agentWorkspaceId: z.string().min(1).max(128).optional() });

function parseRef(owner: unknown, repo: unknown, number: unknown) {
  return pullRequestRefSchema.parse({ owner, repo, number: Number(number) });
}

function requireThread(threadId: string): void {
  if (!getThread(threadId)) throw new DurableError(404, 'thread_not_found', 'Session 已删除或不可用。');
}

const jsonBodyLimit = bodyLimit({
  maxSize: 128 * 1024,
  onError: c => c.json({ error: 'PR 操作请求过大。', code: 'request_too_large' }, 413),
});

const linkBodyLimit = bodyLimit({
  maxSize: 8 * 1024,
  onError: c => c.json({ error: 'PR 链接请求过大。', code: 'request_too_large' }, 413),
});

export const sourceControlPullRequestRoutes = new Hono()
  .get('/source-control/pull-requests', async (c) => {
    const query = listQuery.parse(c.req.query());
    return c.json(await listPullRequests({
      ...(query.state ? { state: query.state } : {}),
      ...(query.involvement ? { involvement: query.involvement } : {}),
      ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
      ...(query.query ? { query: query.query } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
    }));
  })
  .get('/source-control/pull-requests/:owner/:repo/:number', async (c) => {
    const ref = parseRef(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    return c.json(await getPullRequestDetail(ref));
  })
  .get('/source-control/pull-requests/:owner/:repo/:number/diff', async (c) => {
    const ref = parseRef(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    const { cursor } = diffQuery.parse(c.req.query());
    return c.json(await getPullRequestDiff(ref, cursor));
  })
  .get('/source-control/pull-requests/:owner/:repo/:number/activity', async (c) => {
    const ref = parseRef(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    return c.json(await getPullRequestActivity(ref));
  })
  .post('/source-control/pull-requests/:owner/:repo/:number/worktree', linkBodyLimit, async (c) => {
    const ref = parseRef(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    const input = worktreeInput.parse(await c.req.json().catch(() => ({})));
    return c.json(await createPullRequestWorktree(ref, input));
  })
  .post('/source-control/pull-requests/:owner/:repo/:number/actions', jsonBodyLimit, async (c) => {
    const ref = parseRef(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    const input = pullRequestWriteRequestSchema.parse(await c.req.json());
    return c.json(await writePullRequest(ref, input));
  })
  .get('/source-control/threads/:threadId/pull-requests', (c) => {
    const threadId = threadIdParam.parse(c.req.param('threadId'));
    requireThread(threadId);
    return c.json({ links: listThreadPullRequestLinks(threadId) });
  })
  .post('/source-control/threads/:threadId/pull-requests', linkBodyLimit, async (c) => {
    const threadId = threadIdParam.parse(c.req.param('threadId'));
    const input = threadPullRequestLinkRequestSchema.parse(await c.req.json());
    await resolveReadExecution(threadId, c.req.raw.headers);
    return c.json({ links: addThreadPullRequestLink({ threadId, url: input.url, source: 'manual' }) });
  })
  .delete('/source-control/threads/:threadId/pull-requests/:number', (c) => {
    const threadId = threadIdParam.parse(c.req.param('threadId'));
    const number = pageNumberParam.parse(c.req.param('number'));
    const query = removeQuery.parse(c.req.query());
    requireThread(threadId);
    const ref = pullRequestRefSchema.parse({ owner: query.owner, repo: query.repo, number });
    return c.json({ links: removeThreadPullRequestLink(threadId, ref) });
  })
  .onError((error, c) => {
    if (error instanceof DurableError) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof ThreadConflictError) return c.json({ error: error.message, code: error.code }, 409);
    if (error instanceof z.ZodError) return c.json({ error: '请求或上游数据格式无效。' }, 400);
    const failure = githubFailure(error);
    return c.json({ error: failure.message, code: failure.code }, failure.status);
  });

/** Integration alias; mounted by the parent at `/api`. */
export const pullRequestRoute = sourceControlPullRequestRoutes;
