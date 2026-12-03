import assert from "node:assert/strict";
import test from "node:test";
import type {
  GitActionReceipt,
  GitChangedFile,
  GitStatusResponse,
  SourceControlCapabilities,
} from "@agent-workspace/contracts/source-control";
import {
  actionFailure,
  actionPathsForFile,
  busyConflictCode,
  canCreatePullRequest,
  commitInputsReady,
  defaultBranchNotice,
  gitWriteAvailability,
  isAmbiguousFailure,
  isDefaultBranch,
  pullRequestRepositoryIdentity,
  receiptView,
  shortSha,
  stagedFileCount,
  stagedPaths,
  unstagedPaths,
  writeBlockReason,
} from "./git-panel-actions.ts";

const SHA = "a".repeat(40);
const FINGERPRINT = "b".repeat(64);

function file(path: string, staged: boolean, unstaged: boolean): GitChangedFile {
  return {
    path,
    status: "modified",
    staged,
    unstaged,
    insertions: 1,
    deletions: 1,
  };
}

function status(overrides: Partial<GitStatusResponse> = {}): GitStatusResponse {
  return {
    repo: true,
    root: "/repo",
    branch: "feature",
    upstream: "origin/feature",
    ahead: 0,
    behind: 0,
    aheadOfDefault: 2,
    defaultBranch: "main",
    detached: false,
    hasUpstream: true,
    hasRemote: true,
    repository: { host: "github.com", owner: "acme", name: "widget", remoteUrl: "git@github.com:acme/widget.git" },
    worktreeKind: "chat",
    managed: null,
    head: SHA,
    stagedFingerprint: FINGERPRINT,
    files: [],
    insertions: 1,
    deletions: 1,
    truncated: false,
    ...overrides,
  };
}

function capabilities(authenticated = true): SourceControlCapabilities {
  return {
    git: { available: true, version: "git version 2.43.0" },
    github: { available: authenticated, authenticated, viewer: "octocat", reason: null },
    repository: { root: "/repo", branch: "feature", managed: null, worktreeKind: "chat" },
  };
}

function receipt(overrides: Partial<GitActionReceipt> = {}): GitActionReceipt {
  return {
    actionId: "action-1",
    threadId: "thread-1",
    action: "commit",
    state: "completed",
    createdAt: "2026-11-23T00:00:00.000Z",
    updatedAt: "2026-11-23T00:00:01.000Z",
    ...overrides,
  };
}

test("staged paths are the sorted unique index paths, never worktree-only paths", () => {
  const value = status({
    files: [
      file("src/z.ts", true, false),
      file("src/a.ts", true, true),
      file("src/m.ts", false, true),
      file("src/a.ts", true, true),
    ],
  });
  assert.deepEqual(stagedPaths(value), ["src/a.ts", "src/z.ts"]);
  assert.deepEqual(unstagedPaths(value), ["src/a.ts", "src/m.ts"]);
  assert.equal(stagedFileCount(value), 2);
  assert.equal(stagedFileCount(null), 0);
  // The server compares these paths against Git's default-sorted `--name-only` output.
  assert.deepEqual(
    stagedPaths(status({ files: [file("é.ts", true, false), file("z.ts", true, false)] })),
    ["z.ts", "é.ts"],
  );
  const renamed = status({
    files: [{ ...file("new.ts", true, false), status: "renamed", oldPath: "old.ts" }],
  });
  // A staged rename is a delete+add for `git diff --cached --no-renames`, so both paths commit.
  assert.deepEqual(stagedPaths(renamed), ["new.ts", "old.ts"]);
  assert.equal(stagedFileCount(renamed), 1);
});

test("per-file actions only name a path in the relevant half of the index", () => {
  assert.deepEqual(actionPathsForFile(file("a", false, true), "stage"), ["a"]);
  assert.deepEqual(actionPathsForFile(file("a", true, false), "stage"), []);
  assert.deepEqual(actionPathsForFile(file("a", true, false), "unstage"), ["a"]);
  assert.deepEqual(actionPathsForFile(file("a", false, true), "unstage"), []);
  const renamed = { ...file("new.ts", true, false), status: "renamed" as const, oldPath: "old.ts" };
  assert.deepEqual(actionPathsForFile({ ...renamed, unstaged: true }, "stage"), ["new.ts"]);
  assert.deepEqual(actionPathsForFile(renamed, "unstage"), ["new.ts", "old.ts"]);
  // Copying leaves the source path untouched, so it must not be unstaged.
  const copied = { ...file("new.ts", true, false), status: "copied" as const, oldPath: "source.ts" };
  assert.deepEqual(actionPathsForFile(copied, "unstage"), ["new.ts"]);
});

test("commit inputs require a repository HEAD, staged fingerprint and staged paths", () => {
  const staged = status({ files: [file("a", true, false)] });
  assert.equal(commitInputsReady(staged), true);
  assert.equal(commitInputsReady(status({ files: [file("a", false, true)] })), false);
  assert.equal(commitInputsReady(status({ head: null, files: [file("a", true, false)] })), false);
  assert.equal(commitInputsReady(status({ stagedFingerprint: null, files: [file("a", true, false)] })), false);
  assert.equal(commitInputsReady(status({ repo: false, files: [file("a", true, false)] })), false);
});

test("default branch confirmation is only required when the current branch is the default", () => {
  assert.equal(isDefaultBranch(status({ branch: "main" })), true);
  assert.equal(isDefaultBranch(status({ branch: "feature" })), false);
  assert.equal(isDefaultBranch(status({ branch: null })), false);
  assert.deepEqual(defaultBranchNotice(status({ branch: "main" })), {
    branch: "main",
    defaultBranch: "main",
    required: true,
  });
  assert.equal(defaultBranchNotice(status({ branch: "feature" })), null);
});

test("write admission blocks unavailable Git, non-repositories, managed worktrees, and busy sessions", () => {
  assert.equal(writeBlockReason({ status: status() }), null);
  assert.equal(writeBlockReason({ status: null }), "not-repository");
  assert.equal(writeBlockReason({ status: status({ repo: false }) }), "not-repository");
  assert.equal(writeBlockReason({ status: status({ managed: "delivery" }) }), "managed");
  assert.equal(writeBlockReason({ status: status({ managed: "collaboration" }) }), "managed");
  assert.equal(writeBlockReason({ status: status(), busy: true }), "busy");
  assert.equal(writeBlockReason({ status: status(), agentBusy: true }), "agent-busy");
  assert.equal(writeBlockReason({
    status: status(),
    capabilities: { ...capabilities(), git: { available: false, version: null } },
  }), "git-unavailable");
});

test("availability exposes stage, unstage, commit, push and PR enablement separately", () => {
  const value = status({
    files: [file("a", true, true), file("b", false, true)],
  });
  const available = gitWriteAvailability({ status: value, capabilities: capabilities() });
  assert.equal(available.writable, true);
  assert.equal(available.stage, true);
  assert.equal(available.unstage, true);
  assert.equal(available.commit, true);
  assert.equal(available.push, true);
  assert.equal(available.createPr, true);

  const blocked = gitWriteAvailability({ status: value, capabilities: capabilities(), busy: true });
  assert.equal(blocked.writable, false);
  assert.equal(blocked.stage || blocked.unstage || blocked.commit || blocked.push || blocked.createPr, false);

  const behind = gitWriteAvailability({ status: status({ behind: 1, files: [file("a", true, false)] }), capabilities: capabilities() });
  assert.equal(behind.push, false);

  const detached = gitWriteAvailability({ status: status({ branch: null, detached: true }), capabilities: capabilities() });
  assert.equal(detached.push, false);
  assert.equal(detached.createPr, false);
});

test("create PR requires GitHub identity, authenticated capability, and unpushed or ahead commits", () => {
  assert.equal(canCreatePullRequest(status(), capabilities()), true);
  assert.equal(canCreatePullRequest(status(), capabilities(false)), false);
  assert.equal(canCreatePullRequest(status({ repository: null }), capabilities()), false);
  assert.equal(canCreatePullRequest(status({ head: null }), capabilities()), false);
  assert.equal(canCreatePullRequest(status({ branch: null }), capabilities()), false);
  assert.equal(canCreatePullRequest(status({ detached: true, branch: null }), capabilities()), false);
  // Upstream present and nothing ahead of the default branch means there is nothing to propose.
  assert.equal(canCreatePullRequest(status({ hasUpstream: true, aheadOfDefault: 0 }), capabilities()), false);
  // No upstream branch is still proposable.
  assert.equal(canCreatePullRequest(status({ hasUpstream: false, upstream: null, aheadOfDefault: null }), capabilities()), true);
  // Unknown ahead-of-default with an upstream is conservative.
  assert.equal(canCreatePullRequest(status({ hasUpstream: true, aheadOfDefault: null }), capabilities()), false);
});

test("pull request repository identity is derived from the GitHub origin only", () => {
  assert.deepEqual(pullRequestRepositoryIdentity(status().repository), {
    owner: "acme",
    name: "widget",
    label: "acme/widget",
    url: "https://github.com/acme/widget",
  });
  assert.equal(pullRequestRepositoryIdentity(null), null);
});

test("receipt parsing exposes completed commit, push and PR results", () => {
  const commit = receiptView(receipt({ result: { head: SHA, commitSubject: "Fix it" } }));
  assert.equal(commit?.completed, true);
  assert.equal(commit?.canRecheck, false);
  assert.equal(commit?.shortHead, SHA.slice(0, 12));
  assert.equal(commit?.commitSubject, "Fix it");

  const push = receiptView(receipt({
    action: "push",
    expected: { head: SHA, branch: "feature", remote: "origin" },
    result: { head: SHA, remoteHead: SHA },
  }));
  assert.equal(push?.shortRemoteHead, SHA.slice(0, 12));
  assert.equal(push?.remote, "origin");
  assert.equal(push?.branch, "feature");

  const pr = receiptView(receipt({
    action: "create-pr",
    result: { pr: { number: 7, url: "https://github.com/acme/widget/pull/7", created: true } },
  }));
  assert.deepEqual(pr?.pr, { number: 7, url: "https://github.com/acme/widget/pull/7", created: true });
});

test("pending and unknown receipts are re-checkable and retain error code and message", () => {
  const pending = receiptView(receipt({ state: "pending" }));
  assert.equal(pending?.canRecheck, true);
  const unknown = receiptView(receipt({
    state: "unknown",
    error: { code: "push_unknown", message: "推送结果未确认。" },
  }));
  assert.equal(unknown?.canRecheck, true);
  assert.equal(unknown?.error?.code, "push_unknown");
  assert.equal(unknown?.error?.message, "推送结果未确认。");
  assert.equal(receiptView(null), null);
});

test("failure classification separates definitive HTTP rejections from ambiguous outcomes", () => {
  assert.equal(isAmbiguousFailure({ status: 409, code: "head_changed", message: "change" }), false);
  assert.equal(isAmbiguousFailure({ status: 400, message: "bad" }), false);
  assert.equal(isAmbiguousFailure({ status: 500, message: "boom" }), true);
  assert.equal(isAmbiguousFailure({ status: 503, message: "unavailable" }), true);
  assert.equal(isAmbiguousFailure({ status: 200, kind: "invalid-response", message: "bad json" }), true);
  assert.equal(isAmbiguousFailure(new TypeError("network down")), true);

  assert.equal(busyConflictCode({ status: 409, code: "agent_busy" }), "agent_busy");
  assert.equal(busyConflictCode({ status: 409, code: "head_changed" }), null);
  assert.equal(busyConflictCode({ status: 400, code: "agent_busy" }), null);

  assert.deepEqual(actionFailure(new Error("network down"), "fallback"), {
    status: null,
    code: null,
    message: "network down",
    ambiguous: true,
  });
  assert.deepEqual(actionFailure(Object.assign(new Error("HEAD 已变化"), { status: 409, code: "head_changed" }), "fallback"), {
    status: 409,
    code: "head_changed",
    message: "HEAD 已变化",
    ambiguous: false,
  });
  assert.equal(shortSha(null), null);
  assert.equal(shortSha(SHA), SHA.slice(0, 12));
});
