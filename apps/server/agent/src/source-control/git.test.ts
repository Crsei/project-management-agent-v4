import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, test } from 'node:test';
import { assertSafeGitPaths, readHead, stagedFingerprint } from './git.ts';
import { readSourceControlDiff, readSourceControlStatus } from './status.ts';

const exec = promisify(execFile);
let root = '';

async function git(...args: string[]): Promise<string> {
  return (await exec('git', args, { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'source-control-'));
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Test User');
  await git('config', 'user.email', 'test@example.com');
  await writeFile(path.join(root, 'tracked.txt'), 'one\n');
  await git('add', 'tracked.txt');
  await git('commit', '-m', 'initial');
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test('status distinguishes staged and unstaged files and reports a stable fingerprint', async () => {
  await writeFile(path.join(root, 'tracked.txt'), 'one\ntwo\n');
  await writeFile(path.join(root, 'new.txt'), 'fresh\n');
  await git('add', 'new.txt');
  const head = await readHead(root);
  const fingerprint = await stagedFingerprint(root);
  const status = await readSourceControlStatus(root, { managed: null, worktreeKind: 'source' });
  assert.equal(status.repo, true);
  assert.equal(status.head, head);
  assert.equal(status.stagedFingerprint, fingerprint);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  const tracked = status.files.find(file => file.path === 'tracked.txt');
  assert.equal(tracked?.unstaged, true);
  assert.equal(tracked?.staged, false);
  assert.ok((tracked?.insertions ?? 0) >= 1);
  const added = status.files.find(file => file.path === 'new.txt');
  assert.equal(added?.staged, true);
  assert.equal(added?.status, 'added');
  assert.equal(status.insertions >= 1, true);
});

test('staged and worktree diffs are read without escaping the repository', async () => {
  const staged = await readSourceControlDiff(root, 'new.txt', true);
  assert.equal(staged.staged, true);
  assert.match(staged.patch, /fresh/);
  const worktree = await readSourceControlDiff(root, 'tracked.txt', false);
  assert.match(worktree.patch, /\+two/);
});

test('Git paths reject traversal, management paths and symlinks', async () => {
  await mkdir(path.join(root, 'sub'));
  await writeFile(path.join(root, 'sub', 'file.txt'), 'x');
  await assert.rejects(assertSafeGitPaths(root, ['../outside']), (error: unknown) =>
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'invalid_path');
  await assert.rejects(assertSafeGitPaths(root, ['.git/config']), (error: unknown) =>
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'sensitive_path');
  const link = path.join(root, 'link.txt');
  await symlink('/etc/hosts', link);
  await assert.rejects(assertSafeGitPaths(root, ['link.txt']), (error: unknown) =>
    typeof error === 'object' && error !== null && 'code' in error && (error.code === 'symlink_path' || error.code === 'invalid_path'));
});
