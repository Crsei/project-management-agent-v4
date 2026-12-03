import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { GitFileStatus, SourceControlRepository } from '@agent-workspace/contracts/source-control';
import { nativeEnvironment } from '../native-environment.ts';
import { DurableError } from '../durable/errors.ts';
import { resolveInsideRoot, InspectorPathError } from '../inspector/paths.ts';

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const SENSITIVE_PATH = /(^|\/)(?:\.git|\.pm|\.dovspace|\.local|\.env(?:\..*)?|credentials|secrets?|id_rsa|id_ed25519)(\/|$)|\.(?:pem|key|p12)$/i;

export type GitResult = { stdout: string; stderr: string };

function safeEnvironment(): NodeJS.ProcessEnv {
  const env = nativeEnvironment();
  for (const key of [
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE',
  ]) delete env[key];
  return {
    ...env,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
    GIT_PAGER: 'cat',
  };
}

function failure(operation: string): DurableError {
  return new DurableError(409, 'git_failed', `Git 操作未完成：${operation}。请核对工作区、认证和远端状态，不会自动重试或强制覆盖。`);
}

/**
 * Run Git with an argument array, no shell and a fixed environment.
 * Raw stderr can contain credentials and is never returned or logged.
 */
export async function runGit(
  cwd: string,
  args: string[],
  options: { timeoutMs?: number; allowExitCodes?: ReadonlyArray<number>; operation?: string } = {},
): Promise<GitResult> {
  const operation = options.operation ?? 'git';
  const allow = new Set(options.allowExitCodes ?? []);
  const { promise, resolve, reject } = Promise.withResolvers<GitResult>();
  execFile(
    'git',
    ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      env: safeEnvironment(),
      timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      encoding: 'utf8',
      windowsHide: true,
    },
    (error, stdout, stderr) => {
      if (!error) {
        resolve({ stdout, stderr });
        return;
      }
      if (typeof error.code === 'number' && allow.has(error.code)) {
        resolve({ stdout, stderr });
        return;
      }
      reject(failure(operation));
    },
  );
  return promise;
}

export async function gitText(cwd: string, args: string[], options: { allowExitCodes?: ReadonlyArray<number>; operation?: string } = {}): Promise<string> {
  return (await runGit(cwd, args, options)).stdout.trim();
}

export async function repositoryRoot(directory: string): Promise<string | null> {
  try {
    const root = path.resolve(await gitText(directory, ['rev-parse', '--show-toplevel'], { operation: 'repository root' }));
    return path.resolve(directory) === root ? root : null;
  } catch {
    return null;
  }
}

export async function requireRepositoryRoot(directory: string): Promise<string> {
  const root = await repositoryRoot(directory);
  if (!root) throw new DurableError(409, 'repository_root_required', '当前 Session 执行目录不是 Git 仓库根目录；不会借用父目录仓库。');
  return root;
}

export function parseGitHubRemote(remote: string): SourceControlRepository {
  const value = remote.trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(value);
  if (!match || !match[1] || !match[2] || match[2] === '.' || match[2] === '..')
    throw new DurableError(409, 'github_remote_required', 'origin 必须是 github.com 的无凭据 HTTPS 或 SSH 仓库地址；首版不支持 Enterprise、fork、SSH 别名或本地远端。');
  return { host: 'github.com', owner: match[1], name: match[2], remoteUrl: value };
}

export async function readOrigin(directory: string): Promise<{ remote: string; repository: SourceControlRepository | null }> {
  try {
    const remote = await gitText(directory, ['remote', 'get-url', 'origin'], { operation: 'read origin' });
    if (!remote) return { remote: '', repository: null };
    let repository: SourceControlRepository | null = null;
    try { repository = parseGitHubRemote(remote); } catch { /* Non-GitHub origin remains readable but not actionable. */ }
    return { remote, repository };
  } catch {
    return { remote: '', repository: null };
  }
}

export async function readHead(directory: string): Promise<string> {
  return gitText(directory, ['rev-parse', '--verify', 'HEAD^{commit}'], { operation: 'read HEAD' });
}

export async function readBranch(directory: string): Promise<string | null> {
  try {
    const branch = await gitText(directory, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { operation: 'read branch' });
    return branch || null;
  } catch {
    return null;
  }
}

export async function readDefaultBranch(directory: string): Promise<string | null> {
  try {
    const ref = await gitText(directory, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { operation: 'read default branch' });
    return ref.replace(/^origin\//, '') || null;
  } catch {
    return null;
  }
}

export async function readRemoteHead(directory: string, remote: string, branch: string): Promise<string | null> {
  const output = await gitText(directory, ['ls-remote', '--refs', remote, `refs/heads/${branch}`], { operation: 'read remote head' });
  return output ? output.split(/\s/u)[0] ?? null : null;
}

/** Canonical fingerprint of exactly what is staged, independent of worktree edits. */
export async function stagedFingerprint(directory: string): Promise<string> {
  const patch = (await runGit(directory, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames'], { operation: 'read staged diff' })).stdout;
  const head = await readHead(directory).catch(() => 'unborn');
  return createHash('sha256').update(head).update('\0').update(patch).digest('hex');
}

export async function readStagedPaths(directory: string): Promise<string[]> {
  const output = (await runGit(directory, ['diff', '--cached', '--name-only', '-z', '--no-renames'], { operation: 'read staged paths' })).stdout;
  return output.split('\0').filter(Boolean).sort();
}

export async function assertSafeGitPaths(root: string, paths: ReadonlyArray<string>): Promise<void> {
  if (paths.length === 0) throw new DurableError(400, 'paths_required', '请明确选择文件。');
  const seen = new Set<string>();
  for (const value of paths) {
    if (seen.has(value)) throw new DurableError(400, 'duplicate_path', '文件列表包含重复路径。');
    seen.add(value);
    let resolved: { absolute: string; relative: string };
    try {
      resolved = await resolveInsideRoot(value, root);
    } catch (error) {
      if (error instanceof InspectorPathError) throw new DurableError(400, 'invalid_path', error.message);
      throw error;
    }
    const { absolute, relative } = resolved;
    if (SENSITIVE_PATH.test(relative)) throw new DurableError(409, 'sensitive_path', '拒绝操作凭据、管理目录或私钥文件。');
    try {
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) throw new DurableError(409, 'symlink_path', '拒绝通过符号链接操作文件。');
    } catch (error) {
      if (error instanceof DurableError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new DurableError(409, 'path_unavailable', '无法核验文件路径。');
    }
  }
}

export async function verifyRepositoryIdentity(directory: string, repository: SourceControlRepository): Promise<void> {
  const current = await readOrigin(directory);
  if (!current.repository || current.repository.owner !== repository.owner || current.repository.name !== repository.name)
    throw new DurableError(409, 'repository_changed', '仓库 origin 已变化；拒绝继续。');
  const push = await gitText(directory, ['remote', 'get-url', '--push', 'origin'], { operation: 'read push URL' }).catch(() => '');
  if (push !== current.remote) throw new DurableError(409, 'remote_mismatch', 'origin 推送地址与读取地址不同；拒绝继续。');
}

export async function verifyWorktreeIdentity(directory: string): Promise<void> {
  const [root, real] = await Promise.all([repositoryRoot(directory), realpath(directory).catch(() => null)]);
  if (!root || real !== root) throw new DurableError(409, 'worktree_changed', 'Session 执行目录已变化；拒绝在不确定的目录执行 Git。');
}

export function mapStatus(index: string, worktree: string): GitFileStatus {
  const pair = `${index}${worktree}`;
  if (pair === '??') return 'untracked';
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(pair)) return 'conflicted';
  if (pair.includes('R')) return 'renamed';
  if (pair.includes('C')) return 'copied';
  if (pair.includes('A')) return 'added';
  if (pair.includes('D')) return 'deleted';
  return 'modified';
}

export async function readNumstat(directory: string, staged: boolean): Promise<Map<string, { insertions: number; deletions: number }>> {
  const result = new Map<string, { insertions: number; deletions: number }>();
  const output = (await runGit(directory, ['diff', '--numstat', '-z', '--no-renames', ...(staged ? ['--cached'] : [])], { operation: 'read diff stats' })).stdout;
  for (const row of output.split('\0')) {
    if (!row) continue;
    const [insertions, deletions, ...rest] = row.split('\t');
    const file = rest.join('\t');
    if (!file) continue;
    const add = insertions === '-' ? 0 : Number(insertions);
    const remove = deletions === '-' ? 0 : Number(deletions);
    if (!Number.isSafeInteger(add) || !Number.isSafeInteger(remove) || add < 0 || remove < 0) continue;
    result.set(file, { insertions: add, deletions: remove });
  }
  return result;
}
