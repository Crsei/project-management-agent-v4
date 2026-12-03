import type { GitWorktreeKind } from '@agent-workspace/contracts/source-control';
import { assertThreadWritable, getThread, validThreadId } from '../durable/threads.ts';
import { DurableError } from '../durable/errors.ts';
import { listRecords } from '../durable/store.ts';
import { getActiveChat } from '../durable/chat-runtime.ts';
import { listRuns } from '../durable/engine.ts';
import { assertSessionTerminalsIdle } from '../inspector/terminal.ts';
import { resolveChatExecutionScope } from '../task-delivery/binding.ts';
import { assertChatWorktreeStable } from '../chat-worktrees.ts';
import { repositoryRoot, verifyWorktreeIdentity } from './git.ts';

type ManagedKind = 'delivery' | 'collaboration' | null;

type SessionRecord = { threadId?: string; status?: string };

export function managedKind(threadId: string): ManagedKind {
  if (listRecords<SessionRecord>('task-code-delivery-v1').some(record => record.threadId === threadId)) return 'delivery';
  if (listRecords<SessionRecord>('collaboration:runs:v1').some(record => record.threadId === threadId)) return 'collaboration';
  return null;
}

function worktreeKind(threadId: string, managed: ManagedKind): GitWorktreeKind {
  if (managed === 'delivery') return 'delivery';
  if (managed === 'collaboration') return 'collaboration';
  const thread = getThread(threadId);
  if (thread?.executionEnvironment?.worktree && thread.executionEnvironment.worktree.deliveryId === null) return 'chat';
  return 'source';
}

function requireThread(threadId: string) {
  if (!validThreadId(threadId)) throw new DurableError(400, 'invalid_thread_id', '请提供有效 Session。');
  const thread = getThread(threadId);
  if (!thread) throw new DurableError(404, 'thread_not_found', 'Session 已删除或不可用。');
  return thread;
}

export type SessionExecution = {
  threadId: string;
  directory: string;
  root: string | null;
  managed: ManagedKind;
  worktreeKind: GitWorktreeKind;
};

/** Read-only projection: resolves the same actual directory as Files/Git/Terminal. */
export async function resolveReadExecution(threadId: string, headers: Headers): Promise<SessionExecution> {
  const thread = requireThread(threadId);
  assertChatWorktreeStable(thread.remoteId);
  const snapshot = await resolveChatExecutionScope(thread, headers, 'inspect');
  const directory = snapshot.path;
  const managed = managedKind(threadId);
  return {
    threadId,
    directory,
    root: await repositoryRoot(directory),
    managed,
    worktreeKind: worktreeKind(threadId, managed),
  };
}

/**
 * Write admission: no managed delivery/collaboration Session, no active generation,
 * no queued resource run, no live terminal, and a stable actual Git worktree.
 */
export async function resolveWriteExecution(threadId: string, headers: Headers): Promise<SessionExecution> {
  const thread = assertThreadWritable(threadId);
  assertChatWorktreeStable(threadId);
  const managed = managedKind(threadId);
  if (managed === 'delivery')
    throw new DurableError(409, 'delivery_managed', '此 Session 绑定任务交付；请在任务交付入口执行提交、推送和 Draft PR，通用 Git 写入被拒绝。');
  if (managed === 'collaboration')
    throw new DurableError(409, 'collaboration_managed', '此 Session 绑定协作 Run；通用 Git 写入被拒绝。');
  if (getActiveChat(threadId)) throw new DurableError(409, 'agent_busy', 'Agent 仍在运行；请等待完成或显式停止后再执行 Git 写操作。');
  if (listRuns(threadId).some(run => run.status === 'queued' || run.status === 'running'))
    throw new DurableError(409, 'agent_busy', 'Session 仍有排队或运行中的执行；请先处理。');
  if (thread.pendingFork) throw new DurableError(409, 'pending_native_fork', '请先处理待执行的原生 fork。');
  const snapshot = await resolveChatExecutionScope(thread, headers, 'execute');
  const directory = snapshot.path;
  assertSessionTerminalsIdle(threadId, directory);
  await verifyWorktreeIdentity(directory);
  return {
    threadId,
    directory,
    root: await repositoryRoot(directory),
    managed,
    worktreeKind: worktreeKind(threadId, managed),
  };
}

export function sessionWorktreeKind(threadId: string): GitWorktreeKind {
  return worktreeKind(threadId, managedKind(threadId));
}
