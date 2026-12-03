import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  pullRequestFileSchema,
  pullRequestSummarySchema,
} from '../../../../../packages/agent-contracts/src/source-control.ts';
import {
  checksStateOf,
  mapPullRequestFile,
  mapPullRequestSummary,
  mergeMethodsOf,
  mergePullRequestSummaries,
  reviewDecisionOf,
} from './pull-requests.ts';

const observedAt = '2026-01-04T00:00:00.000Z';

function rawPullRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 12,
    title: 'Add PR view',
    html_url: 'https://github.com/acme/widgets/pull/12',
    user: { login: 'alice', avatar_url: 'https://avatars.example/alice' },
    state: 'closed',
    merged_at: '2026-01-02T00:00:00Z',
    draft: false,
    head: { ref: 'feature/pr-view', sha: 'a'.repeat(40) },
    base: { ref: 'main' },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-03T00:00:00Z',
    additions: 10,
    deletions: 2,
    changed_files: 3,
    mergeable: false,
    ...overrides,
  };
}

test('mapPullRequestSummary maps GitHub pull data and merges the repository identity', () => {
  const summary = mapPullRequestSummary(rawPullRequest(), { owner: 'acme', name: 'widgets' }, observedAt);
  pullRequestSummarySchema.parse(summary);
  assert.deepEqual(summary.repository, { owner: 'acme', name: 'widgets' });
  assert.equal(summary.number, 12);
  assert.equal(summary.state, 'merged');
  assert.equal(summary.draft, false);
  assert.deepEqual(summary.author, { login: 'alice', avatarUrl: 'https://avatars.example/alice' });
  assert.equal(summary.headBranch, 'feature/pr-view');
  assert.equal(summary.baseBranch, 'main');
  assert.equal(summary.headSha, 'a'.repeat(40));
  assert.equal(summary.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(summary.updatedAt, '2026-01-03T00:00:00.000Z');
  assert.equal(summary.additions, 10);
  assert.equal(summary.deletions, 2);
  assert.equal(summary.changedFiles, 3);
  assert.equal(summary.checksState, 'none');
  assert.equal(summary.reviewDecision, null);
  assert.equal(summary.mergeable, 'conflicting');
  assert.equal(summary.observedAt, observedAt);
  assert.equal(summary.stale, false);
});

test('mapPullRequestSummary keeps open PRs open and unknown mergeability', () => {
  const summary = mapPullRequestSummary(
    rawPullRequest({ state: 'open', merged_at: null, mergeable: null }),
    { owner: 'acme', name: 'widgets' },
    observedAt,
  );
  assert.equal(summary.state, 'open');
  assert.equal(summary.mergeable, 'unknown');
  assert.equal(pullRequestSummarySchema.safeParse(summary).success, true);
});

test('mergePullRequestSummaries deduplicates by repository/number and sorts by updatedAt', () => {
  const summary = mapPullRequestSummary(rawPullRequest(), { owner: 'acme', name: 'widgets' }, observedAt);
  const newer = { ...summary, number: 13, updatedAt: '2026-01-05T00:00:00.000Z' };
  const staleDuplicate = { ...summary, updatedAt: '2026-01-01T00:00:00.000Z' };
  const merged = mergePullRequestSummaries([staleDuplicate, newer, summary]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0]?.number, 13);
  assert.equal(merged[1]?.number, 12);
  assert.equal(merged[1]?.updatedAt, summary.updatedAt);
});

test('mapPullRequestFile maps patches, renames, removals, binary files and the patch cap', () => {
  const renamed = mapPullRequestFile({
    filename: 'src/new.ts',
    previous_filename: 'src/old.ts',
    status: 'renamed',
    additions: 4,
    deletions: 1,
    changes: 5,
    patch: '@@ -1 +1 @@\n-old\n+new',
  });
  pullRequestFileSchema.parse(renamed);
  assert.equal(renamed.previousPath, 'src/old.ts');
  assert.equal(renamed.status, 'renamed');
  assert.equal(renamed.binary, false);
  assert.equal(renamed.patchTruncated, false);

  const binary = mapPullRequestFile({ filename: 'logo.png', status: 'modified', additions: 0, deletions: 0, changes: 0 });
  assert.equal(binary.patch, null);
  assert.equal(binary.binary, true);

  const removed = mapPullRequestFile({ filename: 'gone.bin', status: 'removed', additions: 0, deletions: 5, changes: 5 });
  assert.equal(removed.status, 'removed');
  assert.equal(removed.binary, false);

  const large = mapPullRequestFile({
    filename: 'src/large.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    changes: 1,
    patch: 'x'.repeat(70 * 1024),
  });
  assert.equal(large.patchTruncated, true);
  assert.ok(Buffer.byteLength(large.patch ?? '', 'utf8') <= 64 * 1024);
});

test('checksStateOf prioritizes failing, then pending, then passing', () => {
  const check = (status: 'pending' | 'success' | 'failure' | 'neutral' | 'skipped' | 'cancelled' | 'action-required') => ({
    name: 'ci', status, description: null, url: null,
  });
  assert.equal(checksStateOf([]), 'none');
  assert.equal(checksStateOf([check('success'), check('neutral')]), 'passing');
  assert.equal(checksStateOf([check('success'), check('pending')]), 'pending');
  assert.equal(checksStateOf([check('pending'), check('failure')]), 'failing');
  assert.equal(checksStateOf([check('action-required')]), 'failing');
});

test('reviewDecisionOf uses the latest non-comment review per author', () => {
  const reviewer = { login: 'bob', avatarUrl: null };
  assert.equal(reviewDecisionOf([], []), null);
  assert.equal(reviewDecisionOf([], [reviewer]), 'review-required');
  assert.equal(reviewDecisionOf([
    { user: { login: 'bob' }, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' },
  ], [reviewer]), 'approved');
  assert.equal(reviewDecisionOf([
    { user: { login: 'bob' }, state: 'APPROVED', submitted_at: '2026-01-01T00:00:00Z' },
    { user: { login: 'bob' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-02T00:00:00Z' },
  ], [reviewer]), 'changes-requested');
  assert.equal(reviewDecisionOf([
    { user: { login: 'bob' }, state: 'COMMENTED', submitted_at: '2026-01-03T00:00:00Z' },
  ], [reviewer]), 'review-required');
  assert.equal(reviewDecisionOf([
    { user: { login: 'bob' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-01T00:00:00Z' },
    { user: { login: 'bob' }, state: 'DISMISSED', submitted_at: '2026-01-02T00:00:00Z' },
    { user: { login: 'carol' }, state: 'APPROVED', submitted_at: '2026-01-03T00:00:00Z' },
  ], [reviewer, { login: 'carol', avatarUrl: null }]), 'approved');
});

test('mergeMethodsOf respects repository merge flags', () => {
  assert.deepEqual(mergeMethodsOf({}), ['merge', 'squash', 'rebase']);
  assert.deepEqual(mergeMethodsOf({
    allow_merge_commit: false,
    allow_squash_merge: true,
    allow_rebase_merge: false,
  }), ['squash']);
});
