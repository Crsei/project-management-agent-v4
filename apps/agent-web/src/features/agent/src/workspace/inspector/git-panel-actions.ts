import type {
  GitActionReceipt,
  GitFileStatus,
  GitStatusResponse,
  SourceControlCapabilities,
  SourceControlRepository,
} from "@agent-workspace/contracts/source-control";

/** Admission state for the session-scoped Git write controls. */
export type GitWriteContext = {
  status: GitStatusResponse | null;
  capabilities?: SourceControlCapabilities | null;
  /** A receipt-backed action request is in flight. */
  busy?: boolean;
  /** The server rejected a write because the Session is busy (for example `agent_busy`). */
  agentBusy?: boolean;
};

export type GitWriteBlockReason =
  | "git-unavailable"
  | "not-repository"
  | "managed"
  | "agent-busy"
  | "busy"
  | null;

export type GitWriteAvailability = {
  writable: boolean;
  blockReason: GitWriteBlockReason;
  stage: boolean;
  unstage: boolean;
  commit: boolean;
  push: boolean;
  createPr: boolean;
};

export const WRITE_BUSY_CODES = ["agent_busy", "pending_native_fork"] as const;

function sortedUnique(paths: readonly string[]): string[] {
  // The server compares the submitted commit paths against `git diff --cached` paths
  // using the default UTF-16 sort, so the client must not use locale collation here.
  return [...new Set(paths)].sort();
}

/** Every path whose index differs from HEAD; these are the only paths a commit may include. */
export function stagedPaths(status: GitStatusResponse | null): string[] {
  if (!status) return [];
  const paths: string[] = [];
  for (const file of status.files) {
    if (!file.staged) continue;
    paths.push(file.path);
    // `git diff --cached --name-only --no-renames` lists both sides of a staged rename,
    // and the server compares the submitted commit paths against that list.
    if (file.status === "renamed" && file.oldPath) paths.push(file.oldPath);
  }
  return sortedUnique(paths);
}

/** Every path whose worktree differs from the index. */
export function unstagedPaths(status: GitStatusResponse | null): string[] {
  if (!status) return [];
  return sortedUnique(status.files.filter((file) => file.unstaged).map((file) => file.path));
}

/** Human-facing count of changed files with staged content, not the number of index paths. */
export function stagedFileCount(status: GitStatusResponse | null): number {
  if (!status) return 0;
  return new Set(status.files.filter((file) => file.staged).map((file) => file.path)).size;
}

/** A commit is only safe when both HEAD and the reviewed staged fingerprint exist. */
export function commitInputsReady(status: GitStatusResponse | null): boolean {
  return Boolean(
    status?.repo
    && status.head
    && status.stagedFingerprint
    && stagedPaths(status).length > 0,
  );
}

export function isDefaultBranch(status: GitStatusResponse | null): boolean {
  return Boolean(
    status?.repo
    && status.branch
    && status.defaultBranch
    && status.branch === status.defaultBranch,
  );
}

export type DefaultBranchNotice = {
  branch: string;
  defaultBranch: string;
  /** Wording is chosen by the component; this only records that confirmation is due. */
  required: true;
};

/** Commits and pushes on the default branch require an explicit extra confirmation. */
export function defaultBranchNotice(status: GitStatusResponse | null): DefaultBranchNotice | null {
  if (!isDefaultBranch(status) || !status?.branch || !status.defaultBranch) return null;
  return { branch: status.branch, defaultBranch: status.defaultBranch, required: true };
}

export function canCreatePullRequest(
  status: GitStatusResponse | null,
  capabilities: SourceControlCapabilities | null | undefined,
): boolean {
  if (!status?.repo || !status.repository || !status.head || !status.branch || status.detached) return false;
  if (!capabilities?.github.authenticated) return false;
  return !status.hasUpstream || (status.aheadOfDefault ?? 0) > 0;
}

export function writeBlockReason(context: GitWriteContext): GitWriteBlockReason {
  const { status, capabilities, busy, agentBusy } = context;
  if (capabilities && !capabilities.git.available) return "git-unavailable";
  if (!status?.repo) return "not-repository";
  if (status.managed !== null) return "managed";
  if (agentBusy) return "agent-busy";
  if (busy) return "busy";
  return null;
}

export function gitWriteAvailability(context: GitWriteContext): GitWriteAvailability {
  const blockReason = writeBlockReason(context);
  const writable = blockReason === null;
  const { status } = context;
  const staged = stagedPaths(status);
  const unstaged = unstagedPaths(status);
  return {
    writable,
    blockReason,
    stage: writable && unstaged.length > 0,
    unstage: writable && staged.length > 0,
    commit: writable && commitInputsReady(status),
    push: writable && Boolean(status?.head && status.branch && !status.detached && status.behind === 0),
    createPr: writable && canCreatePullRequest(status, context.capabilities),
  };
}

/** A stage/unstage request may only name paths that are currently in the relevant half of the index. */
export function actionPathsForFile(
  file: { path: string; oldPath?: string; status: GitFileStatus; staged: boolean; unstaged: boolean },
  action: "stage" | "unstage",
): string[] {
  if (action === "stage") return file.unstaged ? [file.path] : [];
  if (!file.staged) return [];
  // Unstaging a rename must restore both sides of the index entry.
  return file.status === "renamed" && file.oldPath ? [file.path, file.oldPath] : [file.path];
}

export type PullRequestRepositoryIdentity = {
  owner: string;
  name: string;
  label: string;
  url: string;
} | null;

export function pullRequestRepositoryIdentity(
  repository: SourceControlRepository | null,
): PullRequestRepositoryIdentity {
  if (!repository) return null;
  return {
    owner: repository.owner,
    name: repository.name,
    label: `${repository.owner}/${repository.name}`,
    url: `https://${repository.host}/${repository.owner}/${repository.name}`,
  };
}

export function shortSha(value: string | null | undefined): string | null {
  return value ? value.slice(0, 12) : null;
}

export type GitReceiptView = {
  actionId: string;
  action: GitActionReceipt["action"];
  state: GitActionReceipt["state"];
  /** A completed receipt is final; pending/unknown receipts can be re-read but not resent. */
  canRecheck: boolean;
  completed: boolean;
  shortHead: string | null;
  shortRemoteHead: string | null;
  commitSubject: string | null;
  branch: string | null;
  baseBranch: string | null;
  remote: string | null;
  pr: NonNullable<GitActionReceipt["result"]>["pr"] | null;
  error: GitActionReceipt["error"] | null;
};

/** Receipts are the only authority for what an action actually did. */
export function receiptView(receipt: GitActionReceipt | null): GitReceiptView | null {
  if (!receipt) return null;
  return {
    actionId: receipt.actionId,
    action: receipt.action,
    state: receipt.state,
    canRecheck: receipt.state !== "completed",
    completed: receipt.state === "completed",
    shortHead: shortSha(receipt.result?.head),
    shortRemoteHead: shortSha(receipt.result?.remoteHead),
    commitSubject: receipt.result?.commitSubject ?? null,
    branch: receipt.expected?.branch ?? null,
    baseBranch: receipt.expected?.baseBranch ?? null,
    remote: receipt.expected?.remote ?? null,
    pr: receipt.result?.pr ?? null,
    error: receipt.error ?? null,
  };
}

export type ActionFailure = {
  status: number | null;
  code: string | null;
  message: string;
  /** The HTTP result cannot prove the side effect did not happen. */
  ambiguous: boolean;
};

function failureDetails(error: unknown): { status: number | null; code: string | null } {
  const candidate = error as { status?: unknown; code?: unknown } | null;
  const status = typeof candidate?.status === "number" && Number.isInteger(candidate.status)
    ? candidate.status
    : null;
  const code = typeof candidate?.code === "string" && candidate.code ? candidate.code : null;
  return { status, code };
}

/**
 * Transport failures and gateway/server failures leave the outcome unproven.
 * A definitive 4xx is not ambiguous; the server rejected the request.
 */
export function isAmbiguousFailure(error: unknown): boolean {
  if ((error as { kind?: unknown } | null)?.kind === "invalid-response") return true;
  const { status } = failureDetails(error);
  if (status === null) return true;
  return status === 408 || status === 429 || status >= 500;
}

export function busyConflictCode(error: unknown): string | null {
  const { status, code } = failureDetails(error);
  return status === 409 && code && (WRITE_BUSY_CODES as readonly string[]).includes(code) ? code : null;
}

export function actionFailure(error: unknown, fallbackMessage: string): ActionFailure {
  const { status, code } = failureDetails(error);
  return {
    status,
    code,
    message: error instanceof Error && error.message.trim() ? error.message : fallbackMessage,
    ambiguous: isAmbiguousFailure(error),
  };
}
