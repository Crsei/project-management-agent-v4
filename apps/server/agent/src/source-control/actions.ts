import type {
  GitActionReceipt, GitActionRequest, SourceControlRepository,
} from '@agent-workspace/contracts/source-control';
import { DurableError } from '../durable/errors.ts';
import { resolveReadExecution, resolveWriteExecution, type SessionExecution } from './authority.ts';
import {
  assertSafeGitPaths, gitText, parseGitHubRemote, readBranch, readHead, readOrigin,
  readRemoteHead, readStagedPaths, requireRepositoryRoot, runGit, stagedFingerprint,
  verifyRepositoryIdentity,
} from './git.ts';
import { githubClient, githubFailure } from './github.ts';
import { addThreadPullRequestLink } from './links.ts';
import { beginAction, completeAction, failAction, readActionReceipt, staleAction } from './receipts.ts';

async function repositoryOf(execution: SessionExecution): Promise<SourceControlRepository> {
  if (!execution.root) throw new DurableError(409, 'repository_required', '当前 Session 执行目录不是 Git 仓库。');
  const origin = await readOrigin(execution.root);
  if (!origin.remote) throw new DurableError(409, 'remote_required', '仓库没有 origin 远端。');
  return parseGitHubRemote(origin.remote);
}

async function commitIdentity(directory: string): Promise<void> {
  const [name, email] = await Promise.all([
    gitText(directory, ['config', 'user.name'], { operation: 'read Git name' }).catch(() => ''),
    gitText(directory, ['config', 'user.email'], { operation: 'read Git email' }).catch(() => ''),
  ]);
  if (!name || !email) throw new DurableError(409, 'git_identity_required', '请先为服务用户配置 Git 提交身份。');
}

async function stage(execution: SessionExecution, paths: readonly string[]): Promise<void> {
  const root = execution.root!;
  await assertSafeGitPaths(root, paths);
  await runGit(root, ['add', '-A', '--', ...paths], { operation: 'stage paths' });
}

async function unstage(execution: SessionExecution, paths: readonly string[]): Promise<void> {
  const root = execution.root!;
  await assertSafeGitPaths(root, paths);
  const head = await readHead(root).catch(() => null);
  if (head) await runGit(root, ['restore', '--staged', '--', ...paths], { operation: 'unstage paths' });
  else await runGit(root, ['rm', '--cached', '--ignore-unmatch', '--', ...paths], { operation: 'unstage unborn paths' });
}

async function preflightCommit(
  execution: SessionExecution,
  request: Extract<GitActionRequest, { action: 'commit' }>,
): Promise<void> {
  const root = execution.root!;
  await assertSafeGitPaths(root, request.paths);
  const [head, staged, fingerprint] = await Promise.all([
    readHead(root), readStagedPaths(root), stagedFingerprint(root),
  ]);
  if (head !== request.expectedHead) throw new DurableError(409, 'head_changed', 'HEAD 已变化；请刷新后重新审查。');
  if (fingerprint !== request.expectedStagedFingerprint) throw new DurableError(409, 'staged_changes_changed', '暂存内容已变化；请刷新后重新审查。');
  const requested = [...new Set(request.paths)].sort();
  if (staged.length !== requested.length || staged.some((path, index) => path !== requested[index]))
    throw new DurableError(409, 'staged_changes_changed', '暂存内容与提交确认不一致；请只提交已审查的暂存文件。');
  await commitIdentity(root);
}

async function performCommit(
  execution: SessionExecution,
  request: Extract<GitActionRequest, { action: 'commit' }>,
): Promise<NonNullable<GitActionReceipt['result']>> {
  const root = execution.root!;
  await runGit(root, ['commit', '-m', request.message], { operation: 'commit', timeoutMs: 120_000 });
  const next = await readHead(root);
  const parents = (await gitText(root, ['rev-list', '--parents', '-n', '1', next], { operation: 'verify commit parent' })).split(/\s+/u);
  if (parents[1] !== request.expectedHead) throw new DurableError(409, 'commit_parent_changed', '新提交的父提交不是确认时的 HEAD；结果未确认。');
  return { head: next, commitSubject: request.message.split('\n')[0] ?? request.message };
}

async function assertFastForward(root: string, remoteHead: string, head: string): Promise<void> {
  if (remoteHead === head) return;
  try {
    await runGit(root, ['merge-base', '--is-ancestor', remoteHead, head], { operation: 'verify fast-forward' });
  } catch {
    throw new DurableError(409, 'non_fast_forward', '远端分支包含本地未合并的提交；不会覆盖或强制推送。');
  }
}

async function preflightPush(
  execution: SessionExecution,
  expectedHead: string,
): Promise<{ branch: string }> {
  const root = execution.root!;
  const origin = await readOrigin(root);
  if (!origin.remote) throw new DurableError(409, 'remote_required', '仓库没有 origin 远端；无法推送。');
  const pushUrl = await gitText(root, ['remote', 'get-url', '--push', 'origin'], { operation: 'read push URL' }).catch(() => '');
  if (pushUrl !== origin.remote) throw new DurableError(409, 'remote_mismatch', 'origin 推送地址与读取地址不同；拒绝继续。');
  const [head, branch] = await Promise.all([readHead(root), readBranch(root)]);
  if (head !== expectedHead) throw new DurableError(409, 'head_changed', 'HEAD 已变化；请刷新后重新确认推送。');
  if (!branch) throw new DurableError(409, 'detached_head', '游离 HEAD 不能推送。');
  const remote = await readRemoteHead(root, 'origin', branch);
  if (remote) await assertFastForward(root, remote, head);
  return { branch };
}

async function performPush(
  execution: SessionExecution,
  expectedHead: string,
  branch: string,
): Promise<NonNullable<GitActionReceipt['result']>> {
  const root = execution.root!;
  const remote = await readRemoteHead(root, 'origin', branch);
  if (remote === expectedHead) return { head: expectedHead, remoteHead: expectedHead };
  if (remote) await assertFastForward(root, remote, expectedHead);
  await runGit(root, ['push', '--porcelain', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`], {
    operation: 'push branch', timeoutMs: 300_000,
  });
  const after = await readRemoteHead(root, 'origin', branch);
  if (after !== expectedHead) throw new DurableError(409, 'push_unknown', '远端提交尚未核对一致；结果未确认。');
  return { head: expectedHead, remoteHead: expectedHead };
}

type PullRequestPreflight = {
  repository: SourceControlRepository;
  branch: string;
  existing: { number: number; url: string } | null;
};

async function preflightCreatePullRequest(
  execution: SessionExecution,
  request: Extract<GitActionRequest, { action: 'create-pr' }>,
): Promise<PullRequestPreflight> {
  const root = execution.root!;
  const repository = await repositoryOf(execution);
  await verifyRepositoryIdentity(root, repository);
  const [head, branch] = await Promise.all([readHead(root), readBranch(root)]);
  if (head !== request.expectedHead) throw new DurableError(409, 'head_changed', 'HEAD 已变化；请刷新后重新确认创建 PR。');
  if (!branch) throw new DurableError(409, 'detached_head', '游离 HEAD 不能创建 PR。');
  if (request.baseBranch === branch) throw new DurableError(409, 'invalid_base', '基准分支不能与当前分支相同。');
  await gitText(root, ['check-ref-format', '--branch', request.baseBranch], { operation: 'validate base branch' }).catch(() => {
    throw new DurableError(400, 'invalid_base', '基准分支名称无效。');
  });
  const remote = await readRemoteHead(root, 'origin', branch);
  if (remote !== head) throw new DurableError(409, 'not_pushed', '当前提交尚未推送到 origin；先完成推送再创建 PR。');
  const existing = await githubClient.findOpenPullRequest({
    owner: repository.owner, repo: repository.name, head: branch, base: request.baseBranch,
  }).catch(error => { throw githubFailure(error); });
  return { repository, branch, existing };
}

function completedReceipt(actionId: string, request: GitActionRequest, result: NonNullable<GitActionReceipt['result']>): GitActionReceipt {
  const receipt = beginAction(actionId, request.threadId, request.action);
  if (!receipt.created) return receipt.receipt;
  return completeAction(actionId, result);
}

/** Linking is presentation metadata; a failed link never changes the GitHub result. */
function rememberCreatedPullRequest(threadId: string, url: string): void {
  try {
    addThreadPullRequestLink({ threadId, url, source: 'created' });
  } catch {
    // The PR exists; the session link can be added manually. Never fail the PR receipt for it.
  }
}

function canReconcile(receipt: GitActionReceipt): boolean {
  return receipt.state === 'pending' && staleAction(receipt.actionId);
}

/** Re-read Git/GitHub state without repeating a side effect. */
export async function reconcileAction(actionId: string, headers: Headers): Promise<GitActionReceipt | null> {
  const receipt = readActionReceipt(actionId);
  if (!receipt || !canReconcile(receipt)) return receipt;
  try {
    const execution = await resolveReadExecution(receipt.threadId, headers);
    if (!execution.root) return failAction(actionId, 'repository_unavailable', '原 Session 仓库不可用；结果保持未确认。');
    if (receipt.action === 'commit' && receipt.expected?.head && receipt.expected.message) {
      const head = await readHead(execution.root).catch(() => null);
      if (head && head !== receipt.expected.head) {
        const [parents = '', body = ''] = (await gitText(execution.root, ['log', '-1', '--format=%P%x00%B', head], { operation: 'reconcile commit' })).split('\0');
        const subject = receipt.expected.message.split('\n')[0] ?? receipt.expected.message;
        if (parents.split(/\s+/u)[0] === receipt.expected.head && body.includes(subject))
          return completeAction(actionId, { head, commitSubject: subject });
      }
    }
    if (receipt.action === 'push' && receipt.expected?.head) {
      const branch = await readBranch(execution.root);
      if (branch && await readRemoteHead(execution.root, 'origin', branch) === receipt.expected.head)
        return completeAction(actionId, { head: receipt.expected.head, remoteHead: receipt.expected.head });
    }
    if (receipt.action === 'create-pr' && receipt.expected?.branch && receipt.expected.baseBranch) {
      const repository = await repositoryOf(execution);
      const existing = await githubClient.findOpenPullRequest({
        owner: repository.owner, repo: repository.name, head: receipt.expected.branch, base: receipt.expected.baseBranch,
      }).catch(() => null);
      if (existing) {
        rememberCreatedPullRequest(receipt.threadId, existing.url);
        return completeAction(actionId, {
          head: receipt.expected.head, remoteHead: receipt.expected.head,
          pr: { ...existing, created: false },
        });
      }
    }
    if (Date.now() - Date.parse(receipt.updatedAt) > 30 * 60_000)
      return failAction(actionId, 'outcome_unknown', '原动作结果仍无法唯一核对；请人工检查工作区与远端。');
    return receipt;
  } catch {
    return receipt;
  }
}

export async function executeGitAction(request: GitActionRequest, headers: Headers): Promise<GitActionReceipt> {
  const existing = readActionReceipt(request.actionId);
  if (existing) {
    if (existing.threadId !== request.threadId || existing.action !== request.action)
      throw new DurableError(409, 'action_id_conflict', '该 actionId 已绑定其他会话或动作；不能更换输入重放。');
    if (existing.state !== 'pending') return existing;
    return (await reconcileAction(request.actionId, headers)) ?? existing;
  }
  const execution = await resolveWriteExecution(request.threadId, headers);
  execution.root = await requireRepositoryRoot(execution.directory);

  if (request.action === 'stage' || request.action === 'unstage') {
    await assertSafeGitPaths(execution.root, request.paths);
    const receipt = beginAction(request.actionId, request.threadId, request.action);
    if (!receipt.created) return receipt.receipt;
    try {
      if (request.action === 'stage') await stage(execution, request.paths);
      else await unstage(execution, request.paths);
      return completeAction(request.actionId, { head: await readHead(execution.root).catch(() => undefined) });
    } catch (error) {
      return failAction(request.actionId, 'git_failed', error instanceof DurableError ? error.message : 'Git 索引操作结果未确认；请刷新工作区状态。');
    }
  }

  if (request.action === 'commit') {
    await preflightCommit(execution, request);
    const receipt = beginAction(request.actionId, request.threadId, request.action, {
      head: request.expectedHead, message: request.message,
    });
    if (!receipt.created) return receipt.receipt;
    try {
      return completeAction(request.actionId, await performCommit(execution, request));
    } catch (error) {
      return failAction(request.actionId, 'commit_unknown', error instanceof DurableError ? error.message : '提交结果未确认；请刷新并核对 HEAD。');
    }
  }

  if (request.action === 'push') {
    const { branch } = await preflightPush(execution, request.expectedHead);
    const receipt = beginAction(request.actionId, request.threadId, request.action, {
      head: request.expectedHead, branch, remote: 'origin',
    });
    if (!receipt.created) return receipt.receipt;
    try {
      return completeAction(request.actionId, await performPush(execution, request.expectedHead, branch));
    } catch (error) {
      return failAction(request.actionId, 'push_unknown', error instanceof DurableError ? error.message : '推送结果未确认；请核对远端分支。');
    }
  }

  const preflight = await preflightCreatePullRequest(execution, request);
  if (preflight.existing) {
    rememberCreatedPullRequest(request.threadId, preflight.existing.url);
    return completedReceipt(request.actionId, request, {
      head: request.expectedHead, remoteHead: request.expectedHead,
      pr: { ...preflight.existing, created: false },
    });
  }
  const receipt = beginAction(request.actionId, request.threadId, request.action, {
    head: request.expectedHead, branch: preflight.branch, baseBranch: request.baseBranch, remote: 'origin',
  });
  if (!receipt.created) return receipt.receipt;
  try {
    const created = await githubClient.createPullRequest({
      owner: preflight.repository.owner, repo: preflight.repository.name, head: preflight.branch,
      base: request.baseBranch, title: request.title, body: request.body, draft: request.draft,
    });
    rememberCreatedPullRequest(request.threadId, created.url);
    return completeAction(request.actionId, {
      head: request.expectedHead, remoteHead: request.expectedHead,
      pr: { ...created, created: true },
    });
  } catch (error) {
    return failAction(request.actionId, 'pr_unknown', error instanceof DurableError ? error.message : 'PR 创建结果未确认；请刷新并核对原仓库。');
  }
}
