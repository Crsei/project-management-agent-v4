import { randomUUID } from 'node:crypto';
import type { PullRequestRef, PullRequestWorktreeResponse } from '@agent-workspace/contracts/source-control';
import { executionSelectionSchema } from '@agent-workspace/contracts/chat';
import { listAgentWorkspaces, resolveAgentWorkspaceExecution } from '../agent-workspaces.ts';
import { createChatWorktree } from '../chat-worktrees.ts';
import { ensureThread, getThread } from '../durable/threads.ts';
import { DurableError } from '../durable/errors.ts';
import { readOrigin, runGit } from './git.ts';
import { githubClient, githubFailure } from './github.ts';
import { addThreadPullRequestLink } from './links.ts';

function repositoryPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/**
 * Creates one new Session and its private Chat worktree at the PR head ref.
 * The source checkout is never changed. A failed creation keeps the existing
 * worktree receipts and never force-removes a directory.
 */
export async function createPullRequestWorktree(
  ref: PullRequestRef,
  input: { agentWorkspaceId?: string } = {},
): Promise<PullRequestWorktreeResponse> {
  const workspaces = listAgentWorkspaces().filter(workspace =>
    workspace.archivedAt === null && workspace.status === 'available');
  const matches: typeof workspaces = [];
  for (const workspace of workspaces) {
    const origin = await readOrigin(workspace.path);
    if (origin.repository?.owner.toLowerCase() === ref.owner.toLowerCase()
      && origin.repository.name.toLowerCase() === ref.repo.toLowerCase())
      matches.push(workspace);
  }
  const selected = input.agentWorkspaceId ? matches.filter(workspace => workspace.id === input.agentWorkspaceId) : matches;
  if (selected.length === 0)
    throw new DurableError(409, 'pr_workspace_required', '没有可用的 Agent Workspace 与该 PR 仓库匹配；请先打开该仓库文件夹。');
  if (selected.length > 1)
    throw new DurableError(409, 'pr_workspace_ambiguous', '多个 Agent Workspace 对应同一 PR 仓库；请显式选择目录。');
  const workspace = selected[0]!;
  const origin = await readOrigin(workspace.path);
  if (!origin.repository)
    throw new DurableError(409, 'github_remote_required', '该 Agent Workspace 的 origin 不是受支持的 GitHub 仓库。');

  let pullRequest: Record<string, unknown>;
  try {
    const { value } = await githubClient.request(repositoryPath(ref.owner, ref.repo) + `/pulls/${ref.number}`);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new DurableError(502, 'github_invalid', 'GitHub 返回了无效 PR 数据。');
    pullRequest = value as Record<string, unknown>;
  } catch (error) {
    throw githubFailure(error);
  }
  const expectedHead = typeof (pullRequest.head as Record<string, unknown> | undefined)?.sha === 'string'
    ? String((pullRequest.head as Record<string, unknown>).sha)
    : null;
  try {
    await runGit(workspace.path, ['fetch', '--no-tags', 'origin', `refs/pull/${ref.number}/head`], {
      operation: 'fetch pull request head', timeoutMs: 120_000,
    });
  } catch {
    throw new DurableError(409, 'pr_fetch_failed', '无法从 origin 获取 PR head ref；未创建 Session 或工作树。');
  }
  const baseSha = (await runGit(workspace.path, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], {
    operation: 'resolve pull request head',
  })).stdout.trim();
  if (!/^[a-f0-9]{40,64}$/u.test(baseSha))
    throw new DurableError(409, 'pr_head_invalid', 'PR head 不是可用的 Git 提交；未创建工作树。');
  if (expectedHead && expectedHead !== baseSha)
    throw new DurableError(409, 'pr_head_changed', '读取 PR 后 head 已变化；请刷新后重新检出。');

  const selection = executionSelectionSchema.parse({
    version: 2, agentWorkspaceId: workspace.id, agentWorkspaceRevision: workspace.revision,
  });
  const execution = resolveAgentWorkspaceExecution(selection);
  const threadId = `pr-${randomUUID()}`;
  ensureThread(threadId, `PR #${ref.number} · ${ref.owner}/${ref.repo}`, selection, execution.environment);
  const thread = getThread(threadId);
  if (!thread) throw new DurableError(409, 'thread_create_failed', '无法创建新的 Session；未检入 PR。');
  const state = await createChatWorktree(thread, {}, { baseSha });
  if (!state.worktree) throw new DurableError(409, 'worktree_create_failed', '工作树创建结果未确认；请读取原 Session 核对。');
  try {
    addThreadPullRequestLink({
      threadId, url: `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`, source: 'created',
    });
  } catch {
    // The worktree is authoritative; a missing link is repairable in Session details.
  }
  return {
    threadId,
    agentWorkspaceId: workspace.id,
    worktree: {
      branch: state.worktree.branch,
      directory: state.worktree.directory,
      headSha: state.worktree.headSha,
      baseSha: state.worktree.baseSha,
    },
  };
}
