import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { closeStore } from '../durable/store.ts';
import {
  addThreadPullRequestLink,
  listThreadPullRequestLinks,
  parsePullRequestUrl,
  removeThreadPullRequestLink,
  threadPullRequestLinkKey,
} from './links.ts';

let directory: string;
let previousDataDirectory: string | undefined;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'source-control-links-'));
  previousDataDirectory = process.env.AGENT_WORKSPACE_DATA_DIR;
  process.env.AGENT_WORKSPACE_DATA_DIR = directory;
});

afterEach(async () => {
  closeStore();
  if (previousDataDirectory === undefined) delete process.env.AGENT_WORKSPACE_DATA_DIR;
  else process.env.AGENT_WORKSPACE_DATA_DIR = previousDataDirectory;
  await rm(directory, { recursive: true, force: true });
});

test('parsePullRequestUrl accepts canonical GitHub pull URLs', () => {
  assert.deepEqual(parsePullRequestUrl('https://github.com/acme/widgets/pull/42'), {
    owner: 'acme',
    repo: 'widgets',
    number: 42,
    url: 'https://github.com/acme/widgets/pull/42',
  });
});

test('parsePullRequestUrl rejects credentials, query, fragment and non-pull URLs', () => {
  for (const url of [
    'http://github.com/acme/widgets/pull/42',
    'https://token@github.com/acme/widgets/pull/42',
    'https://github.com/acme/widgets/pull/42?diff=split',
    'https://github.com/acme/widgets/pull/42#files',
    'https://gitlab.com/acme/widgets/pull/42',
    'https://github.com/acme/widgets/issues/42',
    'https://github.com/acme/widgets/pull/0',
    'https://github.com/acme/widgets/pull/42/commits',
  ]) {
    assert.throws(() => parsePullRequestUrl(url));
  }
});

test('thread pull-request links round-trip, deduplicate case-insensitively and remove', () => {
  const first = addThreadPullRequestLink({
    threadId: 'thread-one',
    url: 'https://github.com/acme/widgets/pull/42',
  });
  assert.equal(first.length, 1);
  assert.deepEqual(first[0]?.repository, { owner: 'acme', name: 'widgets' });
  assert.equal(first[0]?.number, 42);
  assert.equal(first[0]?.source, 'manual');
  assert.equal(first[0]?.threadId, 'thread-one');
  assert.equal(
    threadPullRequestLinkKey('thread-one', { owner: 'ACME', repo: 'Widgets', number: 42 }),
    'thread-one:acme/widgets#42',
  );

  const duplicate = addThreadPullRequestLink({
    threadId: 'thread-one',
    url: 'https://github.com/ACME/Widgets/pull/42',
    source: 'created',
  });
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0]?.createdAt, first[0]?.createdAt);

  addThreadPullRequestLink({ threadId: 'thread-two', url: 'https://github.com/acme/widgets/pull/43' });
  assert.equal(listThreadPullRequestLinks('thread-one').length, 1);
  assert.equal(listThreadPullRequestLinks('thread-two').length, 1);

  const remaining = removeThreadPullRequestLink('thread-one', { owner: 'Acme', repo: 'WIDGETS', number: 42 });
  assert.equal(remaining.length, 0);
  assert.equal(removeThreadPullRequestLink('thread-one', { owner: 'acme', repo: 'widgets', number: 42 }).length, 0);
  assert.equal(listThreadPullRequestLinks('thread-two').length, 1);
});
