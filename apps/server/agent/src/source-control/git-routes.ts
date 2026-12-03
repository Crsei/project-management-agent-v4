import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { gitActionRequestSchema, sourceControlCapabilitiesSchema } from '@agent-workspace/contracts/source-control';
import { DurableError } from '../durable/errors.ts';
import { executeGitAction, reconcileAction } from './actions.ts';
import { resolveReadExecution } from './authority.ts';
import { githubClient } from './github.ts';
import { readSourceControlDiff, readSourceControlStatus } from './status.ts';

const execFileAsync = promisify(execFile);
const threadQuery = z.strictObject({ threadId: z.string().min(1).max(256) });
const diffQuery = z.strictObject({
  threadId: z.string().min(1).max(256), path: z.string().min(1).max(4096), staged: z.enum(['0', '1']).optional(),
});

export const sourceControlGitRoutes = new Hono()
  .get('/source-control/status', async (c) => {
    const { threadId } = threadQuery.parse(c.req.query());
    const execution = await resolveReadExecution(threadId, c.req.raw.headers);
    return c.json(await readSourceControlStatus(execution.directory, {
      managed: execution.managed, worktreeKind: execution.worktreeKind,
    }));
  })
  .get('/source-control/diff', async (c) => {
    const query = diffQuery.parse(c.req.query());
    const execution = await resolveReadExecution(query.threadId, c.req.raw.headers);
    if (!execution.root) throw new DurableError(409, 'repository_required', '当前 Session 执行目录不是 Git 仓库。');
    return c.json(await readSourceControlDiff(execution.root, query.path, query.staged === '1'));
  })
  .get('/source-control/capabilities', async (c) => {
    const { threadId } = threadQuery.parse(c.req.query());
    const execution = await resolveReadExecution(threadId, c.req.raw.headers);
    const version = await execFileAsync('git', ['--version'], { timeout: 5_000, maxBuffer: 16 * 1024 })
      .then(result => result.stdout.trim() || null)
      .catch(() => null);
    let viewer: string | null = null;
    let authenticated = false;
    let reason: string | null = null;
    try {
      viewer = await githubClient.viewer();
      authenticated = true;
    } catch (error) {
      reason = error instanceof Error ? error.message : 'GitHub 认证不可用。';
    }
    const status = await readSourceControlStatus(execution.directory, {
      managed: execution.managed, worktreeKind: execution.worktreeKind,
    });
    return c.json(sourceControlCapabilitiesSchema.parse({
      git: { available: version !== null, version },
      github: { available: authenticated, authenticated, viewer, reason },
      repository: status.repo && status.root ? {
        root: status.root, branch: status.branch, managed: execution.managed, worktreeKind: execution.worktreeKind,
      } : null,
    }));
  })
  .post('/source-control/actions', bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    const input = gitActionRequestSchema.parse(await c.req.json());
    return c.json(await executeGitAction(input, c.req.raw.headers));
  })
  .get('/source-control/actions/:id', async (c) => {
    const id = z.string().min(1).max(128).parse(c.req.param('id'));
    const receipt = await reconcileAction(id, c.req.raw.headers);
    if (!receipt) throw new DurableError(404, 'action_not_found', '动作收据不存在。');
    return c.json(receipt);
  });
