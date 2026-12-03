import { Hono } from 'hono';
import { z } from 'zod';
import { DurableError } from '../durable/errors.ts';
import { ThreadConflictError } from '../durable/threads.ts';
import { sourceControlGitRoutes } from './git-routes.ts';
import { sourceControlPullRequestRoutes } from './pull-request-routes.ts';
import { githubFailure } from './github.ts';

export const sourceControlRoutes = new Hono()
  .route('/', sourceControlGitRoutes)
  .route('/', sourceControlPullRequestRoutes)
  .onError((error, c) => {
    if (error instanceof DurableError) return c.json({ error: error.message, code: error.code }, error.status);
    if (error instanceof ThreadConflictError) return c.json({ error: error.message, code: error.code }, 409);
    if (error instanceof z.ZodError) return c.json({ error: '请求或上游数据格式无效。' }, 400);
    const failure = githubFailure(error);
    return c.json({ error: failure.message, code: failure.code }, failure.status);
  });
