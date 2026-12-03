import {
  pullRequestWriteRequestSchema,
  type PullRequestActivity,
  type PullRequestAuthor,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestCommit,
  type PullRequestDetail,
  type PullRequestDiffResponse,
  type PullRequestFile,
  type PullRequestLabel,
  type PullRequestListResponse,
  type PullRequestRef,
  type PullRequestSummary,
  type PullRequestWriteRequest,
} from '@agent-workspace/contracts/source-control';
import { listAgentWorkspaces } from '../agent-workspaces.ts';
import { DurableError } from '../durable/errors.ts';
import { readOrigin } from './git.ts';
import { GitHubApiError, githubClient, githubFailure, objectValue, textValue } from './github.ts';

const MAX_REPOSITORIES = 20;
const PR_PAGE_SIZE = 50;
const DIFF_PAGE_SIZE = 100;
const MAX_PATCH_BYTES = 64 * 1024;
const MAX_LIST_ITEMS = 100;
const ACTIVITY_MAX_PAGES = 5;

type Raw = Record<string, unknown>;
type RepositoryRef = { owner: string; name: string };

export type PullRequestListInput = {
  state?: 'open' | 'closed' | 'merged' | 'all';
  involvement?: 'authored' | 'reviewing';
  workspaceId?: string;
  query?: string;
  limit?: number;
};

export type PullRequestWriteResult = { ok: true };

function optionalObject(value: unknown): Raw {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
}

function repositoryPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

async function loadPullRequestContext(ref: PullRequestRef): Promise<{ pullRequest: Raw; repository: Raw; viewer: string }> {
  const base = repositoryPath(ref.owner, ref.repo);
  const [repositoryResponse, pullResponse] = await Promise.all([
    githubClient.request(base),
    githubClient.request(`${base}/pulls/${ref.number}`),
  ]);
  return {
    pullRequest: objectValue(pullResponse.value),
    repository: objectValue(repositoryResponse.value),
    viewer: await githubClient.viewer(),
  };
}

async function pullRequestHeadOrFail(ref: PullRequestRef): Promise<string | null> {
  try {
    return await githubClient.pullRequestHead(ref);
  } catch (error) {
    throw githubFailure(error);
  }
}

function nullableString(value: unknown): string | null {
  const text = textValue(value);
  return text ? text : null;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new GitHubApiError(502, 'github_invalid', `GitHub 响应缺少有效的${label}。`);
  return value;
}

function isoCandidate(value: unknown): string | null {
  const text = textValue(value);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function requiredIso(value: unknown, label: string): string {
  const iso = isoCandidate(value);
  if (!iso) throw new GitHubApiError(502, 'github_invalid', `GitHub 响应缺少有效的${label}。`);
  return iso;
}

function sameLogin(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function mapAuthor(value: unknown): PullRequestAuthor | null {
  const user = optionalObject(value);
  const login = textValue(user.login);
  if (!login) return null;
  return { login: login.slice(0, 200), avatarUrl: nullableString(user.avatar_url) };
}

function authorList(value: unknown): PullRequestAuthor[] {
  if (!Array.isArray(value)) return [];
  const authors: PullRequestAuthor[] = [];
  for (const entry of value) {
    const author = mapAuthor(entry);
    if (author) authors.push(author);
  }
  return authors;
}

export function mapMergeable(value: unknown): PullRequestSummary['mergeable'] {
  if (value === true) return 'mergeable';
  if (value === false) return 'conflicting';
  return 'unknown';
}

function mapState(pullRequest: Raw): PullRequestSummary['state'] {
  if (nullableString(pullRequest.merged_at)) return 'merged';
  return textValue(pullRequest.state) === 'open' ? 'open' : 'closed';
}

export function mergeMethodsOf(repository: unknown): Array<'merge' | 'squash' | 'rebase'> {
  const repo = optionalObject(repository);
  const methods: Array<'merge' | 'squash' | 'rebase'> = [];
  if (repo.allow_merge_commit !== false) methods.push('merge');
  if (repo.allow_squash_merge !== false) methods.push('squash');
  if (repo.allow_rebase_merge !== false) methods.push('rebase');
  return methods;
}

export function permissionsOf(
  viewer: string | null,
  pullRequest: unknown,
  repository: unknown,
): PullRequestDetail['permissions'] {
  const pull = optionalObject(pullRequest);
  const repo = optionalObject(repository);
  const push = optionalObject(repo.permissions).push === true;
  const author = mapAuthor(pull.user);
  const isAuthor = viewer !== null && author !== null && sameLogin(viewer, author.login);
  return {
    viewer,
    canComment: viewer !== null,
    canReview: viewer !== null,
    canMerge: push,
    canClose: push || isAuthor,
  };
}

export function checksStateOf(checks: ReadonlyArray<PullRequestCheck>): PullRequestSummary['checksState'] {
  if (checks.length === 0) return 'none';
  if (checks.some(check => check.status === 'failure' || check.status === 'action-required' || check.status === 'cancelled'))
    return 'failing';
  if (checks.some(check => check.status === 'pending')) return 'pending';
  return 'passing';
}

function checkRunStatus(status: string, conclusion: string): PullRequestCheck['status'] {
  if (status !== 'completed') return 'pending';
  switch (conclusion) {
    case 'success': return 'success';
    case 'neutral': return 'neutral';
    case 'skipped': return 'skipped';
    case 'cancelled': return 'cancelled';
    case 'action_required': return 'action-required';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
    case 'stale':
      return 'failure';
    default:
      return 'pending';
  }
}

function mapCheckRun(value: unknown): PullRequestCheck {
  const run = optionalObject(value);
  const output = optionalObject(run.output);
  const description = nullableString(output.title) ?? nullableString(output.summary);
  return {
    name: (textValue(run.name) || 'check').slice(0, 500),
    status: checkRunStatus(textValue(run.status), textValue(run.conclusion)),
    description: description === null ? null : description.slice(0, 4000),
    url: nullableString(run.details_url),
  };
}

function mapCommitStatus(value: unknown): PullRequestCheck {
  const status = optionalObject(value);
  const state = textValue(status.state);
  return {
    name: (textValue(status.context) || 'status').slice(0, 500),
    status: state === 'success' ? 'success'
      : state === 'pending' ? 'pending'
        : state === 'failure' || state === 'error' ? 'failure'
          : 'pending',
    description: nullableString(status.description),
    url: nullableString(status.target_url),
  };
}

export function reviewDecisionOf(
  reviews: ReadonlyArray<unknown>,
  reviewers: ReadonlyArray<PullRequestAuthor>,
): PullRequestDetail['reviewDecision'] {
  const latest = new Map<string, { state: string; submittedAt: string }>();
  for (const value of reviews) {
    const review = optionalObject(value);
    const author = mapAuthor(review.user);
    if (!author) continue;
    const state = textValue(review.state).toUpperCase();
    if (!state || state === 'COMMENTED' || state === 'PENDING') continue;
    const submittedAt = isoCandidate(review.submitted_at) ?? '1970-01-01T00:00:00.000Z';
    const key = author.login.toLowerCase();
    const current = latest.get(key);
    if (!current || current.submittedAt <= submittedAt) latest.set(key, { state, submittedAt });
  }
  const states = [...latest.values()].map(entry => entry.state);
  if (states.includes('CHANGES_REQUESTED')) return 'changes-requested';
  if (states.includes('APPROVED')) return 'approved';
  return reviewers.length > 0 ? 'review-required' : null;
}

export function mapPullRequestSummary(
  value: unknown,
  repository: RepositoryRef,
  observedAt: string = new Date().toISOString(),
): PullRequestSummary {
  const pullRequest = objectValue(value);
  const head = optionalObject(pullRequest.head);
  const base = optionalObject(pullRequest.base);
  return {
    repository: { owner: repository.owner, name: repository.name },
    number: positiveInt(pullRequest.number, 'PR 编号'),
    title: textValue(pullRequest.title),
    url: textValue(pullRequest.html_url),
    author: mapAuthor(pullRequest.user),
    state: mapState(pullRequest),
    draft: pullRequest.draft === true,
    headBranch: textValue(head.ref),
    baseBranch: textValue(base.ref),
    headSha: nullableString(head.sha),
    createdAt: requiredIso(pullRequest.created_at, 'PR 创建时间'),
    updatedAt: requiredIso(pullRequest.updated_at, 'PR 更新时间'),
    additions: nonNegativeInt(pullRequest.additions),
    deletions: nonNegativeInt(pullRequest.deletions),
    changedFiles: nonNegativeInt(pullRequest.changed_files),
    checksState: 'none',
    reviewDecision: null,
    mergeable: mapMergeable(pullRequest.mergeable),
    observedAt,
    stale: false,
  };
}

/** One entry per repository/number, newest update first. */
export function mergePullRequestSummaries(items: ReadonlyArray<PullRequestSummary>): PullRequestSummary[] {
  const deduped = new Map<string, PullRequestSummary>();
  for (const item of items) {
    const key = `${item.repository.owner.toLowerCase()}/${item.repository.name.toLowerCase()}#${item.number}`;
    const current = deduped.get(key);
    if (!current || current.updatedAt < item.updatedAt) deduped.set(key, item);
  }
  return [...deduped.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function capPatch(patch: string | null): { patch: string | null; truncated: boolean } {
  if (patch === null) return { patch: null, truncated: false };
  if (Buffer.byteLength(patch, 'utf8') <= MAX_PATCH_BYTES) return { patch, truncated: false };
  return { patch: Buffer.from(patch, 'utf8').subarray(0, MAX_PATCH_BYTES).toString('utf8'), truncated: true };
}

const PULL_REQUEST_FILE_STATUSES: Record<PullRequestFile['status'], true> = {
  added: true,
  removed: true,
  modified: true,
  renamed: true,
  copied: true,
  changed: true,
  unchanged: true,
};

function mapFileStatus(value: string): PullRequestFile['status'] {
  return Object.hasOwn(PULL_REQUEST_FILE_STATUSES, value) ? value as PullRequestFile['status'] : 'modified';
}

export function mapPullRequestFile(value: unknown): PullRequestFile {
  const file = objectValue(value);
  const status = mapFileStatus(textValue(file.status));
  const patch = typeof file.patch === 'string' ? file.patch : null;
  const capped = capPatch(patch);
  return {
    path: textValue(file.filename),
    previousPath: nullableString(file.previous_filename),
    status,
    additions: nonNegativeInt(file.additions),
    deletions: nonNegativeInt(file.deletions),
    changes: nonNegativeInt(file.changes),
    patch: capped.patch,
    patchTruncated: capped.truncated,
    binary: patch === null && status !== 'removed',
  };
}

function mapLabel(value: unknown): PullRequestLabel | null {
  const label = optionalObject(value);
  const name = textValue(label.name).slice(0, 200);
  return name ? { name, color: nullableString(label.color) } : null;
}

function mapIssueComment(value: unknown): PullRequestComment {
  const comment = optionalObject(value);
  return {
    id: idOf(comment.id),
    kind: 'issue-comment',
    author: mapAuthor(comment.user),
    body: textValue(comment.body),
    createdAt: requiredIso(comment.created_at, '评论时间'),
    url: nullableString(comment.html_url),
    path: null,
    reviewState: null,
  };
}

function mapReviewComment(value: unknown): PullRequestComment {
  const comment = optionalObject(value);
  return {
    id: idOf(comment.id),
    kind: 'review-comment',
    author: mapAuthor(comment.user),
    body: textValue(comment.body),
    createdAt: requiredIso(comment.created_at, '评论时间'),
    url: nullableString(comment.html_url),
    path: nullableString(comment.path),
    reviewState: null,
  };
}

function mapReview(value: unknown, observedAt: string): PullRequestComment {
  const review = optionalObject(value);
  return {
    id: idOf(review.id),
    kind: 'review',
    author: mapAuthor(review.user),
    body: textValue(review.body),
    createdAt: isoCandidate(review.submitted_at) ?? observedAt,
    url: nullableString(review.html_url),
    path: null,
    reviewState: nullableString(review.state)?.slice(0, 100) ?? null,
  };
}

function mapCommit(value: unknown, observedAt: string): PullRequestCommit {
  const row = objectValue(value);
  const commit = optionalObject(row.commit);
  const commitAuthor = optionalObject(commit.author);
  const ghAuthor = mapAuthor(row.author);
  const name = textValue(commitAuthor.name);
  return {
    sha: textValue(row.sha),
    message: textValue(commit.message),
    author: ghAuthor ?? (name ? { login: name.slice(0, 200), avatarUrl: null } : null),
    committedAt: isoCandidate(commitAuthor.date) ?? isoCandidate(optionalObject(commit.committer).date) ?? observedAt,
  };
}

function idOf(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string' && value) return value;
  throw new GitHubApiError(502, 'github_invalid', 'GitHub 响应缺少有效的记录编号。');
}

/** Deduplicated GitHub repositories reachable from available Agent workspaces. */
async function discoverRepositories(workspaceId?: string): Promise<RepositoryRef[]> {
  const workspaces = listAgentWorkspaces().filter(workspace =>
    workspace.archivedAt === null &&
    workspace.status === 'available' &&
    (workspaceId === undefined || workspace.id === workspaceId));
  const repositories: RepositoryRef[] = [];
  const seen = new Set<string>();
  for (const workspace of workspaces) {
    if (repositories.length >= MAX_REPOSITORIES) break;
    const origin = await readOrigin(workspace.path);
    const repository = origin.repository;
    if (!repository) continue;
    const key = `${repository.owner.toLowerCase()}/${repository.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    repositories.push({ owner: repository.owner, name: repository.name });
  }
  return repositories;
}

function requestedReviewer(value: unknown, viewer: string): boolean {
  const pullRequest = optionalObject(value);
  return authorList(pullRequest.requested_reviewers).some(reviewer => sameLogin(reviewer.login, viewer));
}

function matchesQuery(value: unknown, author: PullRequestAuthor | null, needle: string): boolean {
  const pullRequest = optionalObject(value);
  const head = optionalObject(pullRequest.head);
  const base = optionalObject(pullRequest.base);
  return [
    textValue(pullRequest.title),
    author?.login ?? '',
    textValue(head.ref),
    textValue(base.ref),
  ].some(field => field.toLowerCase().includes(needle));
}

export async function listPullRequests(input: PullRequestListInput = {}): Promise<PullRequestListResponse> {
  const state = input.state ?? 'open';
  // GitHub has no `merged` state; merged PRs are closed, so refresh closed and filter locally.
  const githubState = state === 'merged' ? 'closed' : state;
  const observedAt = new Date().toISOString();
  const repositories = await discoverRepositories(input.workspaceId);
  const viewer = await githubClient.viewer().catch(error => {
    throw githubFailure(error);
  });
  const needle = input.query?.trim().toLowerCase() ?? '';
  const errors: PullRequestListResponse['errors'] = [];
  const collected: PullRequestSummary[] = [];
  let truncated = false;

  await Promise.all(repositories.map(async repository => {
    try {
      const query = new URLSearchParams({
        state: githubState,
        sort: 'updated',
        direction: 'desc',
        per_page: String(PR_PAGE_SIZE),
        page: '1',
      });
      const { value } = await githubClient.request(`${repositoryPath(repository.owner, repository.name)}/pulls?${query.toString()}`);
      if (!Array.isArray(value))
        throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效 PR 列表。');
      if (value.length >= PR_PAGE_SIZE) truncated = true;
      for (const raw of value) {
        const pullRequest = optionalObject(raw);
        const author = mapAuthor(pullRequest.user);
        if (input.involvement === 'authored' && !(author && sameLogin(author.login, viewer))) continue;
        if (input.involvement === 'reviewing' && !requestedReviewer(pullRequest, viewer)) continue;
        if (needle && !matchesQuery(pullRequest, author, needle)) continue;
        const summary = mapPullRequestSummary(pullRequest, repository, observedAt);
        if (state === 'merged' && summary.state !== 'merged') continue;
        collected.push(summary);
      }
    } catch (error) {
      const failure = githubFailure(error);
      errors.push({ repository: `${repository.owner}/${repository.name}`, message: failure.message });
      truncated = true;
    }
  }));

  const merged = mergePullRequestSummaries(collected);
  const limit = Math.min(Math.max(input.limit ?? PR_PAGE_SIZE, 1), MAX_LIST_ITEMS);
  if (merged.length > limit) truncated = true;
  return {
    items: merged.slice(0, limit),
    nextCursor: null,
    truncated,
    errors: errors.sort((left, right) => left.repository.localeCompare(right.repository)),
    viewer,
  };
}

export async function getPullRequestDetail(ref: PullRequestRef): Promise<PullRequestDetail> {
  const base = repositoryPath(ref.owner, ref.repo);
  const pullPath = `${base}/pulls/${ref.number}`;
  const { pullRequest, repository, viewer } = await loadPullRequestContext(ref).catch(error => {
    throw githubFailure(error);
  });

  const headSha = nullableString(optionalObject(pullRequest.head).sha);
  const [reviews, labels, checkRuns, statuses] = await Promise.all([
    githubClient.listPages<unknown>(`${pullPath}/reviews`),
    githubClient.listPages<unknown>(`${base}/issues/${ref.number}/labels`),
    headSha ? githubClient.listPages<unknown>(`${base}/commits/${encodeURIComponent(headSha)}/check-runs`, 'check_runs') : Promise.resolve([]),
    headSha ? githubClient.listPages<unknown>(`${base}/commits/${encodeURIComponent(headSha)}/statuses`) : Promise.resolve([]),
  ]).catch(error => {
    throw githubFailure(error);
  });

  const observedAt = new Date().toISOString();
  const summary = mapPullRequestSummary(pullRequest, { owner: ref.owner, name: ref.repo }, observedAt);
  const reviewers = authorList(pullRequest.requested_reviewers);
  const checks = [
    ...checkRuns.map(mapCheckRun),
    ...statuses.map(mapCommitStatus),
  ];
  const mappedLabels: PullRequestLabel[] = [];
  for (const label of labels) {
    const mapped = mapLabel(label);
    if (mapped) mappedLabels.push(mapped);
  }
  return {
    ...summary,
    body: textValue(pullRequest.body),
    reviewers,
    labels: mappedLabels,
    checks,
    permissions: permissionsOf(viewer, pullRequest, repository),
    mergeMethods: mergeMethodsOf(repository),
    closedAt: isoCandidate(pullRequest.closed_at),
    mergedAt: isoCandidate(pullRequest.merged_at),
    checksState: checksStateOf(checks),
    reviewDecision: reviewDecisionOf(reviews, reviewers),
    mergeable: mapMergeable(pullRequest.mergeable),
    observedAt,
    stale: false,
  };
}

function parseDiffCursor(cursor: string | null | undefined): number {
  if (cursor === undefined || cursor === null || cursor === '') return 1;
  if (!/^[1-9][0-9]{0,4}$/u.test(cursor))
    throw new DurableError(400, 'invalid_cursor', '分页游标无效。');
  return Number(cursor);
}

export async function getPullRequestDiff(
  ref: PullRequestRef,
  cursor?: string | null,
): Promise<PullRequestDiffResponse> {
  const page = parseDiffCursor(cursor);
  const base = repositoryPath(ref.owner, ref.repo);
  const headBefore = await pullRequestHeadOrFail(ref);
  const response = await githubClient.request(
    `${base}/pulls/${ref.number}/files?per_page=${DIFF_PAGE_SIZE}&page=${page}`,
  ).catch(error => {
    throw githubFailure(error);
  });
  if (!Array.isArray(response.value))
    throw new GitHubApiError(502, 'github_invalid', 'GitHub 返回了无效的 PR 文件列表。');
  const rows = response.value;
  const headAfter = await pullRequestHeadOrFail(ref);
  if (headBefore !== headAfter)
    throw new DurableError(409, 'pr_head_changed', '读取 PR 差异期间头提交已变化；请刷新后重试。');

  const files = rows.map(mapPullRequestFile);
  const hasMore = rows.length >= DIFF_PAGE_SIZE;
  return {
    files,
    nextCursor: hasMore ? String(page + 1) : null,
    truncated: hasMore || files.some(file => file.patchTruncated),
    headSha: headAfter ?? headBefore,
    observedAt: new Date().toISOString(),
  };
}

export async function getPullRequestActivity(ref: PullRequestRef): Promise<PullRequestActivity> {
  const base = repositoryPath(ref.owner, ref.repo);
  const pullPath = `${base}/pulls/${ref.number}`;
  const headBefore = await pullRequestHeadOrFail(ref);
  const [issueComments, reviewComments, reviews, commitRows] = await Promise.all([
    githubClient.listPagesBounded<unknown>(`${base}/issues/${ref.number}/comments`, undefined, ACTIVITY_MAX_PAGES),
    githubClient.listPagesBounded<unknown>(`${pullPath}/comments`, undefined, ACTIVITY_MAX_PAGES),
    githubClient.listPagesBounded<unknown>(`${pullPath}/reviews`, undefined, ACTIVITY_MAX_PAGES),
    githubClient.listPagesBounded<unknown>(`${pullPath}/commits`, undefined, ACTIVITY_MAX_PAGES),
  ]).catch(error => {
    throw githubFailure(error);
  });
  const headAfter = await pullRequestHeadOrFail(ref);
  if (headBefore !== headAfter)
    throw new DurableError(409, 'pr_head_changed', '读取 PR 活动期间头提交已变化；请刷新后重试。');

  const observedAt = new Date().toISOString();
  const comments = [
    ...issueComments.rows.map(mapIssueComment),
    ...reviewComments.rows.map(mapReviewComment),
    ...reviews.rows.map(value => mapReview(value, observedAt)),
  ].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const commits = commitRows.rows
    .map(value => mapCommit(value, observedAt))
    .sort((left, right) => left.committedAt.localeCompare(right.committedAt));
  return {
    comments,
    commits,
    truncated: issueComments.truncated || reviewComments.truncated || reviews.truncated || commitRows.truncated,
    headSha: headAfter ?? headBefore,
    observedAt,
  };
}

function writeFailure(error: unknown): DurableError {
  if (error instanceof DurableError) return error;
  if (error instanceof GitHubApiError) {
    if (error.status === 422)
      return new DurableError(409, 'pull_request_rejected', 'GitHub 拒绝了该 PR 操作；请刷新后核对权限、分支保护和 PR 状态。');
    if (error.status === 405)
      return new DurableError(409, 'pull_request_not_mergeable', 'GitHub 报告该 PR 当前不可合并；请刷新后核对冲突与分支保护。');
    if (error.status === 409)
      return new DurableError(409, 'pull_request_conflict', 'PR 状态已变化；请刷新后重新操作。');
  }
  return githubFailure(error);
}

/**
 * One explicit write per request. GitHub is the source of truth; nothing is retried
 * or forced, and merge always requires an explicit `merge` action.
 */
export async function writePullRequest(
  ref: PullRequestRef,
  input: PullRequestWriteRequest,
): Promise<PullRequestWriteResult> {
  const request = pullRequestWriteRequestSchema.parse(input);
  const base = repositoryPath(ref.owner, ref.repo);
  const pullPath = `${base}/pulls/${ref.number}`;
  try {
    const { pullRequest, repository, viewer } = await loadPullRequestContext(ref);
    const permissions = permissionsOf(viewer, pullRequest, repository);

    if (request.action === 'comment') {
      if (!permissions.canComment)
        throw new DurableError(403, 'comment_forbidden', '当前 GitHub 身份不能评论该 PR。');
      await githubClient.request(`${base}/issues/${ref.number}/comments`, {
        method: 'POST',
        body: { body: request.body },
      });
      return { ok: true };
    }

    if (request.action === 'review') {
      if (!permissions.canReview)
        throw new DurableError(403, 'review_forbidden', '当前 GitHub 身份不能评审该 PR。');
      const event = request.verdict === 'approve' ? 'APPROVE'
        : request.verdict === 'request-changes' ? 'REQUEST_CHANGES'
          : 'COMMENT';
      await githubClient.request(`${pullPath}/reviews`, {
        method: 'POST',
        body: { body: request.body, event },
      });
      return { ok: true };
    }

    if (request.action === 'merge') {
      if (!permissions.canMerge)
        throw new DurableError(403, 'merge_forbidden', '当前 GitHub 身份没有该仓库的合并权限。');
      if (textValue(pullRequest.state) !== 'open' || nullableString(pullRequest.merged_at))
        throw new DurableError(409, 'pull_request_not_open', '只有打开的 PR 可以合并。');
      if (!mergeMethodsOf(repository).includes(request.method))
        throw new DurableError(409, 'merge_method_unavailable', '该仓库未启用所选合并方式。');
      await githubClient.request(`${pullPath}/merge`, {
        method: 'PUT',
        body: { merge_method: request.method },
      });
      return { ok: true };
    }

    if (request.action === 'close' || request.action === 'reopen') {
      if (!permissions.canClose)
        throw new DurableError(403, 'close_forbidden', '当前 GitHub 身份没有关闭或重新打开该 PR 的权限。');
      await githubClient.request(pullPath, {
        method: 'PATCH',
        body: { state: request.action === 'close' ? 'closed' : 'open' },
      });
      return { ok: true };
    }

    if (!permissions.canMerge)
      throw new DurableError(403, 'write_forbidden', '当前 GitHub 身份没有修改该 PR 的权限。');
    const nodeId = textValue(pullRequest.node_id);
    if (!nodeId)
      throw new DurableError(502, 'github_invalid', 'GitHub 未返回可变的 PR 节点标识；未执行草稿状态修改。');
    const mutation = request.draft
      ? 'mutation ConvertPullRequestToDraft($input: ConvertPullRequestToDraftInput!) { convertPullRequestToDraft(input: $input) { pullRequest { isDraft } } }'
      : 'mutation MarkPullRequestReadyForReview($input: MarkPullRequestReadyForReviewInput!) { markPullRequestReadyForReview(input: $input) { pullRequest { isDraft } } }';
    await githubClient.graphql(mutation, { input: { pullRequestId: nodeId } });
    return { ok: true };
  } catch (error) {
    throw writeFailure(error);
  }
}
