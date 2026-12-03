import { z } from 'zod';

/**
 * Session-scoped source control contracts.
 *
 * The Session's server-resolved execution directory is the only Git root.
 * Pull-request snapshots are remote observations, never local authority.
 */

export const sourceControlRepositorySchema = z.strictObject({
  host: z.literal('github.com'),
  owner: z.string().regex(/^[A-Za-z0-9-]+$/).max(100),
  name: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
  remoteUrl: z.string().max(2048),
});
export type SourceControlRepository = z.infer<typeof sourceControlRepositorySchema>;

export const gitFileStatusSchema = z.enum([
  'added', 'modified', 'deleted', 'renamed', 'copied', 'untracked', 'conflicted',
]);
export type GitFileStatus = z.infer<typeof gitFileStatusSchema>;

export const gitChangedFileSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  oldPath: z.string().min(1).max(4096).optional(),
  status: gitFileStatusSchema,
  staged: z.boolean(),
  unstaged: z.boolean(),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type GitChangedFile = z.infer<typeof gitChangedFileSchema>;

export const gitWorktreeKindSchema = z.enum(['source', 'chat', 'delivery', 'collaboration']);
export type GitWorktreeKind = z.infer<typeof gitWorktreeKindSchema>;

export const gitStatusResponseSchema = z.strictObject({
  repo: z.boolean(),
  root: z.string().optional(),
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  aheadOfDefault: z.number().int().nonnegative().nullable(),
  defaultBranch: z.string().nullable(),
  detached: z.boolean(),
  hasUpstream: z.boolean(),
  hasRemote: z.boolean(),
  repository: sourceControlRepositorySchema.nullable(),
  worktreeKind: gitWorktreeKindSchema,
  managed: z.enum(['delivery', 'collaboration']).nullable(),
  head: z.string().nullable(),
  stagedFingerprint: z.string().nullable(),
  files: z.array(gitChangedFileSchema),
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type GitStatusResponse = z.infer<typeof gitStatusResponseSchema>;

export const gitDiffResponseSchema = z.strictObject({
  path: z.string(),
  staged: z.boolean(),
  patch: z.string(),
  truncated: z.boolean(),
  untracked: z.boolean(),
});
export type GitDiffResponse = z.infer<typeof gitDiffResponseSchema>;

export const gitActionSchema = z.enum(['stage', 'unstage', 'commit', 'push', 'create-pr']);
export type GitAction = z.infer<typeof gitActionSchema>;

const actionId = z.string().min(1).max(128);
const threadId = z.string().min(1).max(256);
const sha = z.string().regex(/^[a-f0-9]{40,64}$/);
const paths = z.array(z.string().min(1).max(4096)).min(1).max(1000);

export const gitActionRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ actionId, threadId, action: z.literal('stage'), paths }),
  z.strictObject({ actionId, threadId, action: z.literal('unstage'), paths }),
  z.strictObject({
    actionId, threadId, action: z.literal('commit'), paths,
    message: z.string().trim().min(1).max(10_000),
    expectedHead: sha,
    expectedStagedFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    confirm: z.literal(true),
  }),
  z.strictObject({
    actionId, threadId, action: z.literal('push'), expectedHead: sha, confirm: z.literal(true),
  }),
  z.strictObject({
    actionId, threadId, action: z.literal('create-pr'), expectedHead: sha,
    baseBranch: z.string().min(1).max(200), title: z.string().trim().min(1).max(500),
    body: z.string().max(65_536), draft: z.boolean(), confirm: z.literal(true),
  }),
]);
export type GitActionRequest = z.infer<typeof gitActionRequestSchema>;

export const gitActionReceiptSchema = z.strictObject({
  actionId,
  threadId,
  action: gitActionSchema,
  state: z.enum(['pending', 'completed', 'unknown']),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expected: z.strictObject({
    head: z.string().optional(),
    message: z.string().optional(),
    branch: z.string().optional(),
    baseBranch: z.string().optional(),
    remote: z.string().optional(),
  }).optional(),
  result: z.strictObject({
    head: z.string().optional(),
    commitSubject: z.string().optional(),
    remoteHead: z.string().optional(),
    pr: z.strictObject({ number: z.number().int().positive(), url: z.string(), created: z.boolean() }).optional(),
  }).optional(),
  error: z.strictObject({ code: z.string(), message: z.string() }).optional(),
});
export type GitActionReceipt = z.infer<typeof gitActionReceiptSchema>;

export const sourceControlCapabilitiesSchema = z.strictObject({
  git: z.strictObject({ available: z.boolean(), version: z.string().nullable() }),
  github: z.strictObject({
    available: z.boolean(),
    authenticated: z.boolean(),
    viewer: z.string().nullable(),
    reason: z.string().nullable(),
  }),
  repository: z.strictObject({
    root: z.string(),
    branch: z.string().nullable(),
    managed: z.enum(['delivery', 'collaboration']).nullable(),
    worktreeKind: gitWorktreeKindSchema,
  }).nullable(),
});
export type SourceControlCapabilities = z.infer<typeof sourceControlCapabilitiesSchema>;

export const pullRequestRefSchema = z.strictObject({
  owner: z.string().regex(/^[A-Za-z0-9-]+$/).max(100),
  repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
  number: z.number().int().positive(),
});
export type PullRequestRef = z.infer<typeof pullRequestRefSchema>;

export const pullRequestAuthorSchema = z.strictObject({
  login: z.string().min(1).max(200),
  avatarUrl: z.string().nullable(),
});
export type PullRequestAuthor = z.infer<typeof pullRequestAuthorSchema>;

export const pullRequestCheckSchema = z.strictObject({
  name: z.string().min(1).max(500),
  status: z.enum(['pending', 'success', 'failure', 'neutral', 'skipped', 'cancelled', 'action-required']),
  description: z.string().nullable(),
  url: z.string().nullable(),
});
export type PullRequestCheck = z.infer<typeof pullRequestCheckSchema>;

export const pullRequestLabelSchema = z.strictObject({
  name: z.string().min(1).max(200),
  color: z.string().nullable(),
});
export type PullRequestLabel = z.infer<typeof pullRequestLabelSchema>;

export const pullRequestSummarySchema = z.strictObject({
  repository: z.strictObject({ owner: z.string(), name: z.string() }),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  author: pullRequestAuthorSchema.nullable(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  headBranch: z.string(),
  baseBranch: z.string(),
  headSha: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
  checksState: z.enum(['none', 'pending', 'passing', 'failing']),
  reviewDecision: z.enum(['approved', 'changes-requested', 'review-required']).nullable(),
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']),
  observedAt: z.iso.datetime(),
  stale: z.boolean(),
});
export type PullRequestSummary = z.infer<typeof pullRequestSummarySchema>;

export const pullRequestDetailSchema = pullRequestSummarySchema.extend({
  body: z.string(),
  reviewers: z.array(pullRequestAuthorSchema),
  labels: z.array(pullRequestLabelSchema),
  checks: z.array(pullRequestCheckSchema),
  permissions: z.strictObject({
    viewer: z.string().nullable(),
    canComment: z.boolean(),
    canReview: z.boolean(),
    canMerge: z.boolean(),
    canClose: z.boolean(),
  }),
  mergeMethods: z.array(z.enum(['merge', 'squash', 'rebase'])),
  closedAt: z.iso.datetime().nullable(),
  mergedAt: z.iso.datetime().nullable(),
});
export type PullRequestDetail = z.infer<typeof pullRequestDetailSchema>;

export const pullRequestListResponseSchema = z.strictObject({
  items: z.array(pullRequestSummarySchema),
  nextCursor: z.string().nullable(),
  truncated: z.boolean(),
  errors: z.array(z.strictObject({ repository: z.string(), message: z.string() })),
  viewer: z.string().nullable(),
});
export type PullRequestListResponse = z.infer<typeof pullRequestListResponseSchema>;

export const pullRequestFileSchema = z.strictObject({
  path: z.string(),
  previousPath: z.string().nullable(),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changes: z.number().int().nonnegative(),
  patch: z.string().nullable(),
  patchTruncated: z.boolean(),
  binary: z.boolean(),
});
export type PullRequestFile = z.infer<typeof pullRequestFileSchema>;

export const pullRequestDiffResponseSchema = z.strictObject({
  files: z.array(pullRequestFileSchema),
  nextCursor: z.string().nullable(),
  truncated: z.boolean(),
  headSha: z.string().nullable(),
  observedAt: z.iso.datetime(),
});
export type PullRequestDiffResponse = z.infer<typeof pullRequestDiffResponseSchema>;

export const pullRequestCommentSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['issue-comment', 'review-comment', 'review']),
  author: pullRequestAuthorSchema.nullable(),
  body: z.string(),
  createdAt: z.iso.datetime(),
  url: z.string().nullable(),
  path: z.string().nullable(),
  reviewState: z.string().nullable(),
});
export type PullRequestComment = z.infer<typeof pullRequestCommentSchema>;

export const pullRequestCommitSchema = z.strictObject({
  sha: z.string(),
  message: z.string(),
  author: pullRequestAuthorSchema.nullable(),
  committedAt: z.iso.datetime(),
});
export type PullRequestCommit = z.infer<typeof pullRequestCommitSchema>;

export const pullRequestActivitySchema = z.strictObject({
  comments: z.array(pullRequestCommentSchema),
  commits: z.array(pullRequestCommitSchema),
  truncated: z.boolean(),
  headSha: z.string().nullable(),
  observedAt: z.iso.datetime(),
});
export type PullRequestActivity = z.infer<typeof pullRequestActivitySchema>;

export const pullRequestWriteRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('comment'), body: z.string().trim().min(1).max(65_536) }),
  z.strictObject({
    action: z.literal('review'),
    verdict: z.enum(['comment', 'approve', 'request-changes']),
    body: z.string().max(65_536),
  }),
  z.strictObject({ action: z.literal('merge'), method: z.enum(['merge', 'squash', 'rebase']) }),
  z.strictObject({ action: z.literal('close') }),
  z.strictObject({ action: z.literal('reopen') }),
  z.strictObject({ action: z.literal('ready'), draft: z.boolean() }),
]);
export type PullRequestWriteRequest = z.infer<typeof pullRequestWriteRequestSchema>;

export const pullRequestWorktreeResponseSchema = z.strictObject({
  threadId: z.string(),
  agentWorkspaceId: z.string(),
  worktree: z.strictObject({
    branch: z.string(),
    directory: z.string(),
    headSha: z.string(),
    baseSha: z.string(),
  }),
});
export type PullRequestWorktreeResponse = z.infer<typeof pullRequestWorktreeResponseSchema>;

export const threadPullRequestLinkSchema = z.strictObject({
  threadId: z.string(),
  repository: z.strictObject({ owner: z.string(), name: z.string() }),
  number: z.number().int().positive(),
  url: z.string(),
  source: z.enum(['manual', 'created']),
  createdAt: z.iso.datetime(),
});
export type ThreadPullRequestLink = z.infer<typeof threadPullRequestLinkSchema>;

export const threadPullRequestLinkRequestSchema = z.strictObject({
  url: z.string().url().max(2048),
});
export type ThreadPullRequestLinkRequest = z.infer<typeof threadPullRequestLinkRequestSchema>;

export const threadPullRequestLinkResponseSchema = z.strictObject({
  links: z.array(threadPullRequestLinkSchema),
});
export type ThreadPullRequestLinkResponse = z.infer<typeof threadPullRequestLinkResponseSchema>;
