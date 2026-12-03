import { lstat } from 'node:fs/promises';
import type { GitChangedFile, GitDiffResponse, GitStatusResponse, GitWorktreeKind } from '@agent-workspace/contracts/source-control';
import { DurableError } from '../durable/errors.ts';
import { resolveInsideRoot } from '../inspector/paths.ts';
import {
  gitText, mapStatus, readBranch, readDefaultBranch, readHead, readNumstat, readOrigin,
  repositoryRoot, runGit, stagedFingerprint,
} from './git.ts';

const MAX_STATUS_FILES = 1000;
const MAX_DIFF_BYTES = 512 * 1024;

type ParsedStatus = {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  files: GitChangedFile[];
  truncated: boolean;
};

function parseBranchHeader(header: string): { branch: string | null; upstream: string | null; ahead: number; behind: number; detached: boolean } {
  const noCommits = /^No commits yet on (.+)$/u.exec(header);
  if (noCommits) return { branch: noCommits[1] ?? null, upstream: null, ahead: 0, behind: 0, detached: false };
  if (header.startsWith('HEAD ')) return { branch: null, upstream: null, ahead: 0, behind: 0, detached: true };
  const detailsStart = header.indexOf(' [');
  const tracking = detailsStart === -1 ? header : header.slice(0, detailsStart);
  const details = detailsStart === -1 ? '' : header.slice(detailsStart + 2, -1);
  const separator = tracking.indexOf('...');
  const branch = (separator === -1 ? tracking : tracking.slice(0, separator)).trim() || null;
  const upstream = (separator === -1 ? '' : tracking.slice(separator + 3)).trim() || null;
  return {
    branch,
    upstream,
    ahead: Number(/ahead (\d+)/u.exec(details)?.[1] ?? 0),
    behind: Number(/behind (\d+)/u.exec(details)?.[1] ?? 0),
    detached: false,
  };
}

async function parseStatus(directory: string): Promise<ParsedStatus> {
  const output = (await runGit(directory, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', '--', '.'], { operation: 'read status' })).stdout;
  const tokens = output.split('\0');
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  let detached = false;
  const files: GitChangedFile[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith('## ')) {
      const parsed = parseBranchHeader(token.slice(3));
      branch = parsed.branch;
      upstream = parsed.upstream;
      ahead = parsed.ahead;
      behind = parsed.behind;
      detached = parsed.detached;
      continue;
    }
    if (token.length < 3) continue;
    const indexStatus = token[0]!;
    const worktreeStatus = token[1]!;
    const filePath = token.slice(3);
    const status = mapStatus(indexStatus, worktreeStatus);
    let oldPath: string | undefined;
    if (status === 'renamed' || status === 'copied') {
      const candidate = tokens[index + 1];
      if (candidate !== undefined) {
        oldPath = candidate;
        index += 1;
      }
    }
    files.push({
      path: filePath,
      ...(oldPath ? { oldPath } : {}),
      status,
      staged: indexStatus !== ' ' && indexStatus !== '?',
      unstaged: status === 'untracked' ? true : worktreeStatus !== ' ' && worktreeStatus !== '?',
      insertions: 0,
      deletions: 0,
    });
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  const truncated = files.length > MAX_STATUS_FILES;
  return { branch, upstream, ahead, behind, detached, files: files.slice(0, MAX_STATUS_FILES), truncated };
}

export async function readSourceControlStatus(
  directory: string,
  context: { managed: 'delivery' | 'collaboration' | null; worktreeKind: GitWorktreeKind },
): Promise<GitStatusResponse> {
  const root = await repositoryRoot(directory);
  if (!root) {
    return {
      repo: false, branch: null, upstream: null, ahead: 0, behind: 0, aheadOfDefault: null,
      defaultBranch: null, detached: false, hasUpstream: false, hasRemote: false, repository: null,
      worktreeKind: context.worktreeKind, managed: context.managed, head: null, stagedFingerprint: null,
      files: [], insertions: 0, deletions: 0, truncated: false,
    };
  }
  const [parsed, origin, defaultBranch, branch, head, fingerprint] = await Promise.all([
    parseStatus(root), readOrigin(root), readDefaultBranch(root), readBranch(root),
    readHead(root).catch(() => null), stagedFingerprint(root).catch(() => null),
  ]);
  const [stagedStats, worktreeStats] = await Promise.all([readNumstat(root, true), readNumstat(root, false)]);
  const files = parsed.files.map(file => {
    const staged = stagedStats.get(file.path);
    const worktree = worktreeStats.get(file.path);
    return {
      ...file,
      insertions: (staged?.insertions ?? 0) + (worktree?.insertions ?? 0),
      deletions: (staged?.deletions ?? 0) + (worktree?.deletions ?? 0),
    };
  });
  const insertions = files.reduce((total, file) => total + file.insertions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);
  let aheadOfDefault: number | null = null;
  if (defaultBranch && branch && !parsed.detached) {
    try {
      aheadOfDefault = Number(await gitText(root, ['rev-list', '--count', `origin/${defaultBranch}..HEAD`], { operation: 'read default branch distance' }));
      if (!Number.isSafeInteger(aheadOfDefault) || aheadOfDefault < 0) aheadOfDefault = null;
    } catch {
      aheadOfDefault = null;
    }
  }
  return {
    repo: true, root, branch: branch ?? parsed.branch, upstream: parsed.upstream,
    ahead: parsed.ahead, behind: parsed.behind, aheadOfDefault, defaultBranch,
    detached: parsed.detached || branch === null, hasUpstream: parsed.upstream !== null,
    hasRemote: origin.remote.length > 0, repository: origin.repository,
    worktreeKind: context.worktreeKind, managed: context.managed, head, stagedFingerprint: fingerprint,
    files, insertions, deletions,
    truncated: parsed.truncated,
  };
}

export async function readSourceControlDiff(root: string, relative: string, staged: boolean): Promise<GitDiffResponse> {
  const { absolute, relative: display } = await resolveInsideRoot(relative, root);
  let stat;
  try {
    stat = await lstat(absolute);
  } catch {
    stat = null;
  }
  if (stat?.isSymbolicLink()) throw new DurableError(409, 'symlink_path', '拒绝读取符号链接的差异。');
  if (stat && !stat.isFile()) throw new DurableError(400, 'not_a_file', '只能读取普通文件的差异。');
  if (!staged && !stat) {
    const result = await runGit(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--', display], { operation: 'read diff' });
    return capped(display, false, result.stdout, false);
  }
  if (!staged && stat) {
    const tracked = await gitText(root, ['ls-files', '--error-unmatch', '--', display], { operation: 'check tracked' }).catch(() => '');
    if (!tracked) {
      if (stat.size > 1024 * 1024) throw new DurableError(413, 'file_too_large', '未跟踪文件过大，拒绝生成差异。');
      const result = await runGit(root, ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--', '/dev/null', display], { allowExitCodes: [1], operation: 'read untracked diff' });
      return capped(display, false, result.stdout, true);
    }
  }
  const result = await runGit(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', ...(staged ? ['--cached'] : []), '--', display], { operation: 'read diff' });
  return capped(display, staged, result.stdout, false);
}

function capped(pathValue: string, staged: boolean, patch: string, untracked: boolean): GitDiffResponse {
  const bytes = Buffer.byteLength(patch);
  return {
    path: pathValue,
    staged,
    patch: bytes > MAX_DIFF_BYTES ? patch.slice(0, MAX_DIFF_BYTES) : patch,
    truncated: bytes > MAX_DIFF_BYTES,
    untracked,
  };
}
