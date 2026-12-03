import {
  pullRequestActivitySchema,
  pullRequestDetailSchema,
  pullRequestDiffResponseSchema,
  pullRequestListResponseSchema,
  pullRequestWorktreeResponseSchema,
  threadPullRequestLinkResponseSchema,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestDiffResponse,
  type PullRequestFile,
  type PullRequestListResponse,
  type PullRequestRef,
  type PullRequestSummary,
  type PullRequestWriteRequest,
  type PullRequestWorktreeResponse,
  type ThreadPullRequestLink,
  type ThreadPullRequestLinkResponse,
} from "@agent-workspace/contracts/source-control";
import type { AgentText } from "../i18n";
import { workspaceClient } from "../network";

export type PullRequestStateFilter = "open" | "closed" | "merged" | "all";
export type PullRequestInvolvement = "all" | "authored" | "reviewing";
export type PullRequestTab = "overview" | "conversation" | "files";

export type PullRequestFailure = {
  message: string;
  status?: number;
  code?: string;
};

export function failureOf(error: unknown): PullRequestFailure {
  if (typeof error === "object" && error !== null) {
    const candidate = error as { status?: unknown; code?: unknown };
    const status = typeof candidate.status === "number" ? candidate.status : undefined;
    const code = typeof candidate.code === "string" ? candidate.code : undefined;
    return {
      message: error instanceof Error ? error.message : String(error),
      ...(status === undefined ? {} : { status }),
      ...(code === undefined ? {} : { code }),
    };
  }
  return { message: String(error) };
}

export function isAccessDenied(failure: PullRequestFailure | undefined): boolean {
  return failure?.status === 401 || failure?.status === 403;
}

export function isRateLimited(failure: PullRequestFailure | undefined): boolean {
  return failure?.status === 429;
}

export function isMissingEndpoint(failure: PullRequestFailure | undefined): boolean {
  return failure?.status === 405 || failure?.status === 501 || (failure?.status === 404 && !failure.code);
}

const API = "/api/source-control";

function refPath(ref: PullRequestRef): string {
  return `${API}/pull-requests/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/${ref.number}`;
}

export function pullRequestKey(value: Pick<PullRequestRef, "owner" | "repo" | "number">): string;
export function pullRequestKey(value: Pick<PullRequestSummary, "repository" | "number">): string;
export function pullRequestKey(value: Pick<PullRequestRef, "owner" | "repo" | "number"> | Pick<PullRequestSummary, "repository" | "number">): string {
  return "repository" in value
    ? `${value.repository.owner}/${value.repository.name}/${value.number}`
    : `${value.owner}/${value.repo}/${value.number}`;
}

export function parsePullRequestKey(value: string | null | undefined): PullRequestRef | null {
  if (!value) return null;
  const [owner, repo, number, ...rest] = value.split("/");
  if (rest.length || !owner || !repo || !number) return null;
  if (!/^[A-Za-z0-9-]{1,100}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo)) return null;
  const parsed = Number(number);
  if (!Number.isInteger(parsed) || parsed <= 0) return null;
  return { owner, repo, number: parsed };
}

export type PullRequestListQuery = {
  state: PullRequestStateFilter;
  involvement: PullRequestInvolvement;
  query: string;
};

export async function fetchPullRequests(
  request: PullRequestListQuery,
  signal: AbortSignal,
): Promise<PullRequestListResponse> {
  const params = new URLSearchParams({ state: request.state });
  const query = request.query.trim();
  if (request.involvement !== "all") params.set("involvement", request.involvement);
  if (query) params.set("query", query);
  const value = await workspaceClient.json<unknown>(`${API}/pull-requests?${params.toString()}`, { signal });
  return pullRequestListResponseSchema.parse(value);
}

export async function fetchPullRequest(ref: PullRequestRef, signal: AbortSignal): Promise<PullRequestDetail> {
  const value = await workspaceClient.json<unknown>(refPath(ref), { signal });
  return pullRequestDetailSchema.parse(value);
}

export async function fetchPullRequestDiff(ref: PullRequestRef, cursor: string | undefined, signal: AbortSignal): Promise<PullRequestDiffResponse> {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  const suffix = params.size ? `?${params.toString()}` : "";
  const value = await workspaceClient.json<unknown>(`${refPath(ref)}/diff${suffix}`, { signal });
  return pullRequestDiffResponseSchema.parse(value);
}

export async function fetchPullRequestActivity(ref: PullRequestRef, signal: AbortSignal): Promise<PullRequestActivity> {
  const value = await workspaceClient.json<unknown>(`${refPath(ref)}/activity`, { signal });
  return pullRequestActivitySchema.parse(value);
}

/**
 * Writes are single-shot: callers must not retry automatically. A transport
 * failure leaves the outcome unknown, so the UI re-reads instead of assuming.
 */
export async function submitPullRequestAction(ref: PullRequestRef, request: PullRequestWriteRequest): Promise<void> {
  await workspaceClient.json<unknown>(`${refPath(ref)}/actions`, {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export async function createPullRequestWorktree(ref: PullRequestRef): Promise<PullRequestWorktreeResponse> {
  const value = await workspaceClient.json<unknown>(`${refPath(ref)}/worktree`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  return pullRequestWorktreeResponseSchema.parse(value);
}

export async function fetchThreadPullRequests(threadId: string, signal: AbortSignal): Promise<ThreadPullRequestLinkResponse> {
  const value = await workspaceClient.json<unknown>(`${API}/threads/${encodeURIComponent(threadId)}/pull-requests`, { signal });
  return threadPullRequestLinkResponseSchema.parse(value);
}

export async function linkThreadPullRequest(threadId: string, url: string): Promise<ThreadPullRequestLinkResponse> {
  const value = await workspaceClient.json<unknown>(`${API}/threads/${encodeURIComponent(threadId)}/pull-requests`, {
    method: "POST",
    body: JSON.stringify({ url }),
  });
  return threadPullRequestLinkResponseSchema.parse(value);
}

export async function unlinkThreadPullRequest(threadId: string, link: Pick<ThreadPullRequestLink, "repository" | "number">): Promise<ThreadPullRequestLinkResponse> {
  const params = new URLSearchParams({ owner: link.repository.owner, repo: link.repository.name });
  const value = await workspaceClient.json<unknown>(`${API}/threads/${encodeURIComponent(threadId)}/pull-requests/${link.number}?${params.toString()}`, {
    method: "DELETE",
  });
  return threadPullRequestLinkResponseSchema.parse(value);
}

/* ── Labels ────────────────────────────────────────────────────────────── */

export function stateLabel(state: "open" | "closed" | "merged", draft: boolean, t: AgentText): string {
  if (state === "merged") return t("已合并", "Merged");
  if (state === "closed") return t("已关闭", "Closed");
  return draft ? t("草稿", "Draft") : t("开放中", "Open");
}

export function involvementLabel(value: PullRequestInvolvement, t: AgentText): string {
  switch (value) {
    case "authored": return t("我创建的", "Authored");
    case "reviewing": return t("待我评审", "Reviewing");
    default: return t("全部", "All");
  }
}

export function involvementOptionLabel(value: PullRequestInvolvement, t: AgentText): string {
  switch (value) {
    case "authored": return t("我创建的", "Authored by me");
    case "reviewing": return t("待我评审", "Awaiting my review");
    default: return t("所有参与", "All involvement");
  }
}

export function stateOptionLabel(value: PullRequestStateFilter, t: AgentText): string {
  switch (value) {
    case "closed": return t("已关闭", "Closed");
    case "merged": return t("已合并", "Merged");
    case "all": return t("全部状态", "All states");
    default: return t("开放中", "Open");
  }
}

export function checksLabel(state: PullRequestDetail["checksState"], t: AgentText): string {
  switch (state) {
    case "none": return t("未配置检查", "No checks");
    case "pending": return t("检查进行中", "Checks pending");
    case "passing": return t("检查通过", "Checks passing");
    case "failing": return t("检查失败", "Checks failing");
  }
}

export function checkStatusLabel(status: PullRequestDetail["checks"][number]["status"], t: AgentText): string {
  switch (status) {
    case "pending": return t("进行中", "Pending");
    case "success": return t("成功", "Success");
    case "failure": return t("失败", "Failure");
    case "neutral": return t("中性", "Neutral");
    case "skipped": return t("已跳过", "Skipped");
    case "cancelled": return t("已取消", "Cancelled");
    case "action-required": return t("需要操作", "Action required");
  }
}

export function reviewDecisionLabel(decision: PullRequestDetail["reviewDecision"], t: AgentText): string {
  switch (decision) {
    case "approved": return t("已批准", "Approved");
    case "changes-requested": return t("要求修改", "Changes requested");
    case "review-required": return t("等待评审", "Review required");
    default: return t("无评审结论", "No review decision");
  }
}

export function mergeableLabel(value: PullRequestDetail["mergeable"], t: AgentText): string {
  switch (value) {
    case "mergeable": return t("可合并", "Mergeable");
    case "conflicting": return t("存在冲突", "Conflicting");
    case "unknown": return t("合并状态未知", "Mergeability unknown");
  }
}

export function mergeMethodLabel(method: "merge" | "squash" | "rebase", t: AgentText): string {
  switch (method) {
    case "squash": return t("Squash 合并", "Squash and merge");
    case "rebase": return t("Rebase 合并", "Rebase and merge");
    default: return t("创建合并提交", "Create a merge commit");
  }
}

export function fileStatusLabel(status: PullRequestFile["status"], t: AgentText): string {
  switch (status) {
    case "added": return t("新增", "Added");
    case "removed": return t("删除", "Removed");
    case "renamed": return t("重命名", "Renamed");
    case "copied": return t("复制", "Copied");
    case "changed": return t("变更", "Changed");
    case "unchanged": return t("未变", "Unchanged");
    default: return t("修改", "Modified");
  }
}

export function commentKindLabel(comment: PullRequestComment, t: AgentText): string {
  if (comment.kind === "review") return comment.reviewState ? t(`评审 · ${comment.reviewState}`, `Review · ${comment.reviewState}`) : t("评审", "Review");
  if (comment.kind === "review-comment") return t("行内评审评论", "Review comment");
  return t("评论", "Comment");
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function relativeFreshness(observedAt: string, stale: boolean, t: AgentText): string {
  const base = observedAt ? t(`观测于 ${formatTimestamp(observedAt)}`, `Observed ${formatTimestamp(observedAt)}`) : t("观测时间未知", "Observation time unknown");
  return stale ? `${base} · ${t("已过期，需刷新", "stale, refresh required")}` : base;
}
