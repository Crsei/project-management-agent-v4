import { GitBranch, Minus, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@pm/ui/base/button";
import { Checkbox } from "@pm/ui/radix/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@pm/ui/base/dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@pm/ui/radix/context-menu";
import type {
  GitActionReceipt,
  GitActionRequest,
  GitChangedFile,
  GitDiffResponse,
  GitFileStatus,
  GitStatusResponse,
  SourceControlCapabilities,
} from "@agent-workspace/contracts/source-control";
import { errorMessage } from "./api";
import { InspectorExecution, useInspectorScope, useInspectorUrl } from "./scope";
import { workspaceClient } from "@agent/src/network";
import { DiffView } from "./diff-view";
import { useAgentText, type AgentText } from "../../i18n";
import { useMessageContextDraft } from "../../chat/message-context";
import { ContextCodeView } from "./context-code-view";
import {
  actionFailure,
  actionPathsForFile,
  busyConflictCode,
  defaultBranchNotice,
  gitWriteAvailability,
  pullRequestRepositoryIdentity,
  receiptView,
  shortSha,
  stagedFileCount,
  stagedPaths,
  unstagedPaths,
  type ActionFailure,
} from "./git-panel-actions";

type DiffMode = "staged" | "worktree";

type Selection = { path: string; mode: DiffMode };

type WriteDialog = "commit" | "push" | "create-pr";

const STATUS_TEXT: Record<GitFileStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "??",
  conflicted: "U",
};

const STATUS_TONE: Record<GitFileStatus, "added" | "deleted" | "modified"> = {
  added: "added",
  deleted: "deleted",
  modified: "modified",
  renamed: "modified",
  copied: "modified",
  untracked: "modified",
  conflicted: "modified",
};

function statusTitle(t: AgentText): Record<GitFileStatus, string> {
  return {
    added: t("新增", "Added"),
    modified: t("修改", "Modified"),
    deleted: t("删除", "Deleted"),
    renamed: t("重命名", "Renamed"),
    copied: t("复制", "Copied"),
    untracked: t("未跟踪", "Untracked"),
    conflicted: t("冲突", "Conflicted"),
  };
}

function stagingLabel(t: AgentText, file: GitChangedFile): string {
  if (file.staged && file.unstaged) return t("已暂存 · 工作区", "Staged · Worktree");
  if (file.staged) return t("已暂存", "Staged");
  return t("工作区", "Worktree");
}

export function GitPanel({ active = true }: { active?: boolean }) {
  return <InspectorExecution><GitRootPanel active={active} /></InspectorExecution>;
}

function GitRootPanel({ active }: { active: boolean }) {
  const t = useAgentText();
  const inspectUrl = useInspectorUrl();
  const scope = useInspectorScope();
  const messageContext = useMessageContextDraft();
  const [pullRequestUrl, setPullRequestUrl] = useState("");
  const [pullRequestPending, setPullRequestPending] = useState(false);
  const [pullRequestError, setPullRequestError] = useState<string>();
  const pullRequestBusy = useRef(false);
  const mounted = useRef(false);
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [capabilities, setCapabilities] = useState<SourceControlCapabilities | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<GitDiffResponse | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffRevision, setDiffRevision] = useState(0);
  const [menuFile, setMenuFile] = useState<GitChangedFile | null>(null);
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<GitActionReceipt | null>(null);
  const [receiptActionId, setReceiptActionId] = useState<string | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [busyConflict, setBusyConflict] = useState<string | null>(null);
  const [dialog, setDialog] = useState<WriteDialog | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [prBase, setPrBase] = useState("");
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prDraft, setPrDraft] = useState(true);

  const statusRequest = useRef<AbortController | null>(null);
  const diffRequest = useRef<AbortController | null>(null);
  const consumedOpenRequest = useRef<string | undefined>(undefined);
  const actionInFlight = useRef(false);
  const recheckInFlight = useRef(false);

  const loadStatus = useCallback(async () => {
    statusRequest.current?.abort();
    const controller = new AbortController();
    statusRequest.current = controller;

    setLoading(true);
    setStatusError(null);
    try {
      const data = await workspaceClient.json<GitStatusResponse>(inspectUrl("/api/source-control/status"), {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStatus(data);
      setBusyConflict(null);
      setSelection((current) => {
        if (!current) return current;
        const file = data.files.find((item) => item.path === current.path);
        if (!file) return null;
        const mode: DiffMode =
          current.mode === "staged" && !file.staged && file.unstaged ? "worktree" : current.mode;
        return mode === current.mode ? current : { path: current.path, mode };
      });
      setDiffRevision((revision) => revision + 1);
    } catch (error) {
      if (controller.signal.aborted) return;
      setStatusError(errorMessage(error));
    } finally {
      if (statusRequest.current === controller) {
        statusRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [inspectUrl]);

  const loadCapabilities = useCallback(async () => {
    try {
      const data = await workspaceClient.json<SourceControlCapabilities>(
        inspectUrl("/api/source-control/capabilities"),
      );
      if (mounted.current) setCapabilities(data);
    } catch {
      // Capabilities only refine PR enablement; the write controls stay conservative.
      if (mounted.current) setCapabilities(null);
    }
  }, [inspectUrl]);

  const loadDiff = useCallback(async (path: string, mode: DiffMode) => {
    diffRequest.current?.abort();
    const controller = new AbortController();
    diffRequest.current = controller;

    setDiffLoading(true);
    setDiffError(null);
    setDiff(null);
    try {
      const data = await workspaceClient.json<GitDiffResponse>(
        inspectUrl("/api/source-control/diff", {
          path,
          staged: mode === "staged" ? "1" : undefined,
        }),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setDiff(data);
    } catch (error) {
      if (controller.signal.aborted) return;
      setDiffError(errorMessage(error));
    } finally {
      if (diffRequest.current === controller) {
        diffRequest.current = null;
        if (!controller.signal.aborted) setDiffLoading(false);
      }
    }
  }, [inspectUrl]);

  // Cleanup can run during StrictMode's mount replay; every active setup reloads.
  useEffect(() => {
    if (active) {
      void loadStatus();
      void loadCapabilities();
    }
    return () => statusRequest.current?.abort();
  }, [active, loadCapabilities, loadStatus]);

  useEffect(() => {
    if (!selection) {
      diffRequest.current?.abort();
      diffRequest.current = null;
      setDiff(null);
      setDiffError(null);
      setDiffLoading(false);
      return;
    }
    void loadDiff(selection.path, selection.mode);
  }, [selection, diffRevision, loadDiff]);

  useEffect(() => {
    const pendingStatus = statusRequest;
    const pendingDiff = diffRequest;
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingStatus.current?.abort();
      pendingDiff.current?.abort();
    };
  }, []);

  useEffect(() => {
    const request = scope.openRequest;
    if (!active || !request || request.kind !== "git" || request.threadId !== scope.threadId || request.executionPath !== scope.environment?.executionPath || consumedOpenRequest.current === request.id || loading || !status) return;
    consumedOpenRequest.current = request.id;
    const file = request.path ? status.files.find((item) => item.path === request.path || item.oldPath === request.path) : undefined;
    if (!request.path) { setSelection(null); return; }
    const mode: DiffMode = request.staged === undefined ? file?.unstaged ? "worktree" : file?.staged ? "staged" : "worktree" : request.staged ? "staged" : "worktree";
    setSelection({ path: file?.path ?? request.path, mode });
  }, [active, loading, scope.environment?.executionPath, scope.openRequest, scope.threadId, status]);

  function changeMode(mode: DiffMode) {
    setSelection((current) => (current && current.mode !== mode ? { ...current, mode } : current));
  }

  function selectDiff(path: string, mode: DiffMode) {
    setSelection({ path, mode });
  }

  async function addPullRequestReference() {
    if (pullRequestBusy.current || !pullRequestUrl.trim()) return;
    pullRequestBusy.current = true;
    setPullRequestPending(true);
    setPullRequestError(undefined);
    try {
      await messageContext.add({ contextId: crypto.randomUUID(), kind: "review-comment", source: { type: "pull-request", url: pullRequestUrl.trim() } });
      if (mounted.current) setPullRequestUrl("");
    } catch (cause) {
      if (mounted.current) setPullRequestError(errorMessage(cause));
    } finally {
      pullRequestBusy.current = false;
      if (mounted.current) setPullRequestPending(false);
    }
  }

  async function performAction(request: GitActionRequest) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setPending(true);
    setReceipt(null);
    setReceiptActionId(request.actionId);
    setFailure(null);
    setBusyConflict(null);
    try {
      const result = await workspaceClient.json<GitActionReceipt>(inspectUrl("/api/source-control/actions"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!mounted.current) return;
      setReceipt(result);
      setDialog(null);
      if (result.state === "completed") {
        if (request.action === "commit") setCommitMessage("");
        if (request.action === "create-pr") {
          setPrBody("");
          setPrTitle("");
        }
      }
      if (result.state === "completed" || request.action === "stage" || request.action === "unstage") {
        if (scope.threadId) window.dispatchEvent(new CustomEvent("agent-session-git-changed", { detail: { threadId: scope.threadId } }));
        await loadStatus();
      }
    } catch (error) {
      if (!mounted.current) return;
      setDialog(null);
      setFailure(actionFailure(error, t("Git 动作失败。", "The Git action failed.")));
      const busyCode = busyConflictCode(error);
      if (busyCode) setBusyConflict(busyCode);
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setPending(false);
    }
  }

  async function recheckReceipt() {
    const actionId = receipt?.actionId ?? receiptActionId;
    if (!actionId || recheckInFlight.current) return;
    recheckInFlight.current = true;
    setRechecking(true);
    setFailure(null);
    try {
      const result = await workspaceClient.json<GitActionReceipt>(
        inspectUrl(`/api/source-control/actions/${encodeURIComponent(actionId)}`),
      );
      if (!mounted.current) return;
      setReceipt(result);
      setReceiptActionId(result.actionId);
      if (result.state === "completed") {
        if (result.action === "commit") setCommitMessage("");
        setDialog(null);
        if (scope.threadId) window.dispatchEvent(new CustomEvent("agent-session-git-changed", { detail: { threadId: scope.threadId } }));
        await loadStatus();
      }
    } catch (error) {
      if (!mounted.current) return;
      const next = actionFailure(error, t("无法核对动作结果。", "Could not re-check the action result."));
      setFailure(next);
      // A definitive re-read failure cannot be reconciled; release the write lock.
      if (!next.ambiguous) {
        setReceipt(null);
        setReceiptActionId(null);
      }
    } finally {
      recheckInFlight.current = false;
      if (mounted.current) setRechecking(false);
    }
  }

  function stage(action: "stage" | "unstage", paths: string[]) {
    if (!scope.threadId || paths.length === 0 || pending) return;
    void performAction({
      actionId: crypto.randomUUID(),
      threadId: scope.threadId,
      action,
      paths,
    });
  }

  function runFileAction(file: GitChangedFile, action: "stage" | "unstage") {
    stage(action, actionPathsForFile(file, action));
  }

  function confirmCommit() {
    if (!scope.threadId || !status?.head || !status.stagedFingerprint || !commitMessage.trim()) return;
    const paths = stagedPaths(status);
    if (paths.length === 0) return;
    void performAction({
      actionId: crypto.randomUUID(),
      threadId: scope.threadId,
      action: "commit",
      paths,
      message: commitMessage.trim(),
      expectedHead: status.head,
      expectedStagedFingerprint: status.stagedFingerprint,
      confirm: true,
    });
  }

  function confirmPush() {
    if (!scope.threadId || !status?.head) return;
    void performAction({
      actionId: crypto.randomUUID(),
      threadId: scope.threadId,
      action: "push",
      expectedHead: status.head,
      confirm: true,
    });
  }

  function openPullRequestDialog() {
    setPrBase(status?.defaultBranch ?? "");
    setPrTitle(status?.branch ?? "");
    setPrBody("");
    setPrDraft(true);
    setDialog("create-pr");
  }

  function confirmCreatePullRequest() {
    if (!scope.threadId || !status?.head || !prBase.trim() || !prTitle.trim()) return;
    void performAction({
      actionId: crypto.randomUUID(),
      threadId: scope.threadId,
      action: "create-pr",
      expectedHead: status.head,
      baseBranch: prBase.trim(),
      title: prTitle.trim(),
      body: prBody,
      draft: prDraft,
      confirm: true,
    });
  }

  const files = status?.files ?? [];
  const staged = stagedPaths(status);
  const unstaged = unstagedPaths(status);
  const stagedCount = stagedFileCount(status);
  const selectedFile = selection
    ? (files.find((file) => file.path === selection.path) ?? null)
    : null;
  const showModeSwitch = Boolean(selectedFile?.staged && selectedFile.unstaged);
  const receiptDetails = receiptView(receipt);
  const unresolved = receiptDetails?.canRecheck ?? false;
  const availability = gitWriteAvailability({
    status,
    capabilities,
    busy: pending || rechecking || unresolved,
    agentBusy: busyConflict !== null,
  });
  const defaultBranch = defaultBranchNotice(status);
  const repositoryIdentity = pullRequestRepositoryIdentity(status?.repository ?? null);
  const showWriteControls = Boolean(status?.repo && status.managed === null);
  const headShort = shortSha(status?.head);

  return (
    <div className="inspector-panel" style={{ minHeight: 0 }}>
      <div className="inspector-toolbar">
        <GitBranch className="size-4 shrink-0" aria-hidden="true" />
        <span className="text-sm font-medium">Git</span>
        {status?.repo ? (
          <>
            <span className="inspector-muted">
              {status.branch
                ? t(`分支 ${status.branch}`, `Branch ${status.branch}`)
                : t("游离 HEAD", "Detached HEAD")}
            </span>
            <span className="inspector-muted">
              {status.upstream
                ? t(`上游 ${status.upstream}`, `Upstream ${status.upstream}`)
                : t("无上游分支", "No upstream branch")}
            </span>
            {status.ahead > 0 ? (
              <span
                className="inspector-muted"
                title={t("领先上游的提交数", "Commits ahead of upstream")}
              >
                ↑ {status.ahead}
              </span>
            ) : null}
            {status.behind > 0 ? (
              <span
                className="inspector-muted"
                title={t("落后上游的提交数", "Commits behind upstream")}
              >
                ↓ {status.behind}
              </span>
            ) : null}
            {status.upstream && status.ahead === 0 && status.behind === 0 ? (
              <span className="inspector-muted">{t("与上游同步", "Up to date with upstream")}</span>
            ) : null}
            {status.aheadOfDefault !== null ? (
              <span
                className="inspector-muted"
                title={t("领先默认分支的提交数", "Commits ahead of the default branch")}
              >
                {t("距默认分支", "vs default")} ↑ {status.aheadOfDefault}
              </span>
            ) : null}
          </>
        ) : null}
        <span className="inspector-toolbar-spacer" />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void loadStatus()}
          disabled={loading}
          aria-busy={loading}
          aria-label={t("刷新 Git 状态", "Refresh Git status")}
        >
          <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
        </Button>
      </div>

      {status?.repo && repositoryIdentity ? (
        <p className="inspector-muted" style={{ margin: 0 }}>
          {t("GitHub 仓库：", "GitHub repository: ")}
          <a href={repositoryIdentity.url} target="_blank" rel="noreferrer" className="inspector-mono">
            {repositoryIdentity.label}
          </a>
        </p>
      ) : null}

      {status?.repo && status.root ? (
        <p className="inspector-muted inspector-mono" style={{ margin: 0 }} title={status.root}>
          {t("仓库根目录：", "Repository root: ")}
          {status.root}
        </p>
      ) : null}

      {status?.managed ? (
        <div className="inspector-git-banner" data-tone="warning" role="status">
          {status.managed === "delivery"
            ? t(
              "此 Session 绑定任务交付工作树，Git 写入只读；请在任务交付入口执行提交、推送和 Draft PR。",
              "This Session uses a task-delivery worktree. Git writes are read-only here; commit, push and open the Draft PR from the delivery entry point.",
            )
            : t(
              "此 Session 绑定协作 Run 工作树，Git 写入只读。",
              "This Session uses a collaboration-run worktree. Git writes are read-only here.",
            )}
        </div>
      ) : null}

      {defaultBranch ? (
        <div className="inspector-git-banner" data-tone="warning" role="status">
          {t(
            `当前位于默认分支 ${defaultBranch.defaultBranch}；提交和推送会直接影响该分支，确认时会再次提示。`,
            `You are on the default branch ${defaultBranch.defaultBranch}; commits and pushes affect it directly and will ask for an extra confirmation.`,
          )}
        </div>
      ) : null}

      {busyConflict ? (
        <div className="inspector-git-banner" data-tone="danger" role="alert">
          <span>
            {busyConflict === "pending_native_fork"
              ? t("存在待执行的原生 fork；写入已暂停。", "A native fork is pending; writes are paused.")
              : t("Agent 或执行队列仍在运行；Git 写入已暂停。", "The Agent or execution queue is still running; Git writes are paused.")}
          </span>
          <Button size="xs" variant="outline" onClick={() => void loadStatus()} disabled={loading}>
            {t("重新检查", "Check again")}
          </Button>
        </div>
      ) : null}

      {failure ? (
        <div className="inspector-git-banner" data-tone="danger" role="alert">
          <span>{failure.message}</span>
          {failure.code ? <code className="inspector-mono">{failure.code}</code> : null}
          {failure.ambiguous ? (
            <Button size="xs" variant="outline" onClick={() => void recheckReceipt()} disabled={rechecking}>
              {rechecking ? t("正在核对…", "Checking…") : t("重新核对", "Re-check")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {receiptDetails && (receiptDetails.completed || receiptDetails.canRecheck) ? (
        <div
          className="inspector-git-banner"
          data-tone={receiptDetails.completed ? "success" : "warning"}
          role="status"
        >
          {receiptDetails.completed ? (
            <>
              {receiptDetails.action === "commit" ? (
                <span>
                  {t("已提交 ", "Committed ")}
                  <code className="inspector-mono">{receiptDetails.shortHead}</code>
                  {receiptDetails.commitSubject ? ` · ${receiptDetails.commitSubject}` : ""}
                </span>
              ) : null}
              {receiptDetails.action === "push" ? (
                <span>
                  {t("已推送 ", "Pushed to ")}
                  {receiptDetails.remote ?? "origin"}
                  {receiptDetails.branch ? `/${receiptDetails.branch}` : ""}
                  {t("：", ": ")}
                  <code className="inspector-mono">{receiptDetails.shortRemoteHead}</code>
                </span>
              ) : null}
              {receiptDetails.action === "create-pr" && receiptDetails.pr ? (
                <span>
                  {receiptDetails.pr.created
                    ? t("已创建 Pull Request ", "Pull request created ")
                    : t("已存在开放的 Pull Request ", "An open pull request already exists ")}
                  <a href={receiptDetails.pr.url} target="_blank" rel="noreferrer">
                    #{receiptDetails.pr.number}
                  </a>
                </span>
              ) : null}
              {receiptDetails.action === "stage" || receiptDetails.action === "unstage" ? (
                <span>
                  {receiptDetails.action === "stage"
                    ? t("已暂存选中的文件。", "Selected files staged.")
                    : t("已取消暂存选中的文件。", "Selected files unstaged.")}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <span>
                {receiptDetails.state === "pending"
                  ? t("动作结果待确认。", "The action result is pending confirmation.")
                  : t("动作结果未确认。", "The action result is unconfirmed.")}
              </span>
              {receiptDetails.error ? (
                <span>
                  <code className="inspector-mono">{receiptDetails.error.code}</code>{" "}
                  {receiptDetails.error.message}
                </span>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => void recheckReceipt()} disabled={rechecking}>
                {rechecking ? t("正在核对…", "Checking…") : t("重新核对", "Re-check")}
              </Button>
            </>
          )}
        </div>
      ) : null}

      {status?.repo && messageContext.available && <details className="rounded border border-border px-3 py-2 text-sm">
        <summary className="cursor-pointer">{t("添加 Pull Request 引用", "Add a pull request reference")}</summary>
        <form className="mt-2 space-y-2" onSubmit={event => { event.preventDefault(); void addPullRequestReference(); }}>
          <p className="text-xs text-muted-foreground">{t("粘贴真实 PR 链接。仅引用你提供的 URL；不会查询或宣称远端状态。", "Paste a real PR link. This references your URL only; it does not query or claim remote PR status.")}</p>
          <input type="url" required maxLength={4096} value={pullRequestUrl} disabled={pullRequestPending} onChange={event => setPullRequestUrl(event.target.value)} aria-label={t("Pull Request URL", "Pull request URL")} placeholder="https://…" className="w-full rounded border border-border bg-background px-2 py-1" />
          {pullRequestError && <p role="alert" className="text-destructive">{pullRequestError}</p>}
          <Button type="submit" size="xs" disabled={pullRequestPending || !pullRequestUrl.trim()}>{pullRequestPending ? t("正在核验…", "Resolving…") : t("添加到对话", "Add to chat")}</Button>
        </form>
      </details>}

      {statusError ? (
        <div className="inspector-empty" role="alert">
          <p style={{ margin: 0 }}>
            {t("无法读取 Git 状态：", "Could not read Git status: ")}
            {statusError}
          </p>
          <Button
            size="sm"
            variant="outline"
            style={{ marginTop: 8 }}
            onClick={() => void loadStatus()}
          >
            {t("重试", "Retry")}
          </Button>
        </div>
      ) : null}

      {!status && loading ? (
        <p className="inspector-empty">{t("正在读取 Git 状态…", "Reading Git status…")}</p>
      ) : null}

      {status && !status.repo ? (
        <p className="inspector-empty">
          {t(
            "当前项目不是 Git 仓库，或本机没有可用的 Git。",
            "This project is not a Git repository, or Git is unavailable on this machine.",
          )}
        </p>
      ) : null}

      {showWriteControls ? (
        <div className="inspector-git-write">
          <div className="inspector-toolbar">
            <span className="inspector-muted">
              {t(`${stagedCount} 个已暂存文件`, `${stagedCount} staged file${stagedCount === 1 ? "" : "s"}`)}
            </span>
            {files.length > 0 ? (
              <>
                <span className="inspector-toolbar-spacer" />
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!availability.stage}
                  onClick={() => stage("stage", unstaged)}
                >
                  {t("全部暂存", "Stage all")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!availability.unstage}
                  onClick={() => stage("unstage", staged)}
                >
                  {t("全部取消暂存", "Unstage all")}
                </Button>
              </>
            ) : null}
          </div>
          <label className="inspector-muted" htmlFor="git-commit-message">
            {t("提交信息", "Commit message")}
          </label>
          <textarea
            id="git-commit-message"
            className="inspector-git-textarea"
            rows={3}
            maxLength={10_000}
            value={commitMessage}
            disabled={!availability.writable || pending}
            onChange={(event) => setCommitMessage(event.target.value)}
            placeholder={t("描述这次变更…", "Describe this change…")}
          />
          <div className="inspector-toolbar">
            <span className="inspector-muted">
              {headShort ? t(`HEAD ${headShort}`, `HEAD ${headShort}`) : t("没有 HEAD", "No HEAD")}
              {status?.stagedFingerprint ? t(" · 已记录暂存指纹", " · staged fingerprint recorded") : t(" · 缺少暂存指纹", " · no staged fingerprint")}
            </span>
            <span className="inspector-toolbar-spacer" />
            <Button
              size="sm"
              disabled={!availability.commit || !commitMessage.trim()}
              onClick={() => setDialog("commit")}
            >
              {t("提交", "Commit")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!availability.push}
              onClick={() => setDialog("push")}
              title={t("推送当前分支到 origin", "Push the current branch to origin")}
            >
              {t("推送", "Push")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!availability.createPr}
              onClick={openPullRequestDialog}
              title={
                capabilities === null
                  ? t("正在检查 GitHub 能力", "Checking GitHub capability")
                  : capabilities.github.authenticated
                    ? t("创建或复用当前分支的开放 PR", "Create or reuse an open PR for this branch")
                    : t("GitHub 未认证", "GitHub is not authenticated")
              }
            >
              {t("创建 Pull Request", "Create pull request")}
            </Button>
          </div>
        </div>
      ) : null}

      {status?.repo && files.length === 0 && !selection ? (
        <p className="inspector-empty">{t("工作区干净。", "The worktree is clean.")}</p>
      ) : null}

      {status?.repo && (files.length > 0 || selection) ? (
        <div className="inspector-split">
          <div
            className="inspector-scroll"
            style={{
              maxHeight: "38%",
              minHeight: 0,
              flexShrink: 0,
              padding: 4,
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-module)",
            }}
            aria-label={t("变更文件", "Changed files")}
          >
            {status.truncated ? (
              <p className="inspector-muted" style={{ margin: 0, padding: "4px 6px" }}>
                {t(
                  `文件过多，仅显示前 ${files.length} 项。`,
                  `Too many changes; only the first ${files.length} are shown.`,
                )}
              </p>
            ) : null}
            {files.map((file) => {
              const target = menuFile?.path === file.path ? menuFile : file;
              return <div key={file.path} className="inspector-git-file">
                <ContextMenu onOpenChange={(isOpen) => {
                  if (isOpen) setMenuFile(file);
                }}>
                  <ContextMenuTrigger asChild onContextMenu={() => setMenuFile(file)}>
                    <button
                      type="button"
                      className="inspector-tree-row"
                      aria-selected={selection?.path === file.path}
                      title={`${statusTitle(t)[file.status]} ${file.path}`}
                      onClick={() => selectDiff(file.path, file.unstaged ? "worktree" : "staged")}
                    >
                      <span className="inspector-badge" data-tone={STATUS_TONE[file.status]}>
                        {STATUS_TEXT[file.status]}
                      </span>
                      <span className="inspector-tree-label" style={{ flex: 1 }}>
                        {file.oldPath ? (
                          <>
                            <span className="inspector-muted">{file.oldPath} → </span>
                            {file.path}
                          </>
                        ) : (
                          file.path
                        )}
                      </span>
                      <span className="inspector-muted" style={{ flexShrink: 0 }}>
                        {stagingLabel(t, file)}
                      </span>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    {target.unstaged ? (
                      <ContextMenuItem onSelect={() => selectDiff(target.path, "worktree")}>
                        {t("查看工作区差异", "View unstaged diff")}
                      </ContextMenuItem>
                    ) : null}
                    {target.staged ? (
                      <ContextMenuItem onSelect={() => selectDiff(target.path, "staged")}>
                        {t("查看已暂存差异", "View staged diff")}
                      </ContextMenuItem>
                    ) : null}
                    {target.unstaged ? (
                      <ContextMenuItem disabled={!availability.writable} onSelect={() => runFileAction(target, "stage")}>
                        {t("暂存此文件", "Stage this file")}
                      </ContextMenuItem>
                    ) : null}
                    {target.staged ? (
                      <ContextMenuItem disabled={!availability.writable} onSelect={() => runFileAction(target, "unstage")}>
                        {t("取消暂存此文件", "Unstage this file")}
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem disabled={loading} title={loading ? t("正在读取 Git 状态。", "Git status is loading.") : undefined} onSelect={() => void loadStatus()}>
                      {t("刷新 Git 状态", "Refresh Git status")}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
                {showWriteControls ? (
                  <div className="inspector-git-file-actions">
                    {file.unstaged ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={!availability.writable}
                        aria-label={t("暂存此文件", "Stage this file")}
                        title={t("暂存此文件", "Stage this file")}
                        onClick={() => runFileAction(file, "stage")}
                      >
                        <Plus aria-hidden="true" />
                      </Button>
                    ) : null}
                    {file.staged ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={!availability.writable}
                        aria-label={t("取消暂存此文件", "Unstage this file")}
                        title={t("取消暂存此文件", "Unstage this file")}
                        onClick={() => runFileAction(file, "unstage")}
                      >
                        <Minus aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>;
            })}
          </div>

          <div className="inspector-toolbar" style={{ flexShrink: 0 }}>
            <span
              className="inspector-tree-label inspector-mono"
              style={{ flex: 1 }}
              title={selection?.path}
            >
              {selection ? selection.path : t("未选择文件", "No file selected")}
            </span>
            {diffLoading ? (
              <span className="inspector-muted">{t("读取中…", "Loading…")}</span>
            ) : null}
            {selection && showModeSwitch ? (
              <div
                role="group"
                aria-label={t("差异来源", "Diff source")}
                style={{ display: "flex", gap: 4 }}
              >
                <Button
                  size="xs"
                  variant={selection.mode === "staged" ? "secondary" : "ghost"}
                  aria-pressed={selection.mode === "staged"}
                  onClick={() => changeMode("staged")}
                >
                  {t("已暂存", "Staged")}
                </Button>
                <Button
                  size="xs"
                  variant={selection.mode === "worktree" ? "secondary" : "ghost"}
                  aria-pressed={selection.mode === "worktree"}
                  onClick={() => changeMode("worktree")}
                >
                  {t("工作区", "Worktree")}
                </Button>
              </div>
            ) : selection ? (
              <span className="inspector-muted">
                {selection.mode === "staged"
                  ? t("已暂存", "Staged")
                  : t("工作区", "Worktree")}
              </span>
            ) : null}
          </div>

          {!selection ? null : diffError ? (
            <div className="inspector-empty" role="alert">
              {t("无法读取该文件的差异：", "Could not read the diff for this file: ")}
              {diffError}
            </div>
          ) : diff ? (
            diff.patch.trim() && /^@@ /m.test(diff.patch) ? <div className="inspector-diff flex min-h-0 flex-1 flex-col">
              {diff.truncated && <p className="inspector-muted px-3 py-2" role="status">{t("差异过大，仅显示前一部分内容。", "The diff is large; only the first part is shown.")}</p>}
              <ContextCodeView snapshot={{ kind: "diff", path: diff.path, contents: diff.patch, staged: diff.staged }} />
            </div> : <DiffView patch={diff.patch} path={diff.path} truncated={diff.truncated} untracked={diff.untracked} />
          ) : (
            <p className="inspector-empty">{t("正在读取差异…", "Reading diff…")}</p>
          )}
        </div>
      ) : null}

      <Dialog open={dialog === "commit"} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("确认提交", "Confirm commit")}</DialogTitle>
            <DialogDescription>
              {t(
                "只提交当前已暂存的文件；服务端会核对 HEAD 和暂存指纹。",
                "Only currently staged files are committed; the server verifies HEAD and the staged fingerprint.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="inspector-git-summary">
            <p>{commitMessage.trim() || t("（无提交信息）", "(no commit message)")}</p>
            <p className="inspector-muted">
              {t(`${stagedCount} 个文件`, `${stagedCount} file${stagedCount === 1 ? "" : "s"}`)}
              {headShort ? ` · HEAD ${headShort}` : ""}
            </p>
            {defaultBranch ? (
              <p className="inspector-git-summary-warning">
                {t(
                  `注意：当前是默认分支 ${defaultBranch.defaultBranch}。`,
                  `Warning: this is the default branch ${defaultBranch.defaultBranch}.`,
                )}
              </p>
            ) : null}
          </div>
          <DialogFooter showCloseButton={false}>
            <Button variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              onClick={confirmCommit}
              disabled={!availability.commit || !commitMessage.trim() || pending}
            >
              {t("确认提交", "Commit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "push"} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("确认推送", "Confirm push")}</DialogTitle>
            <DialogDescription>
              {t(
                "将当前分支推送到 origin，并设置上游；不会强制推送。",
                "Push the current branch to origin and set its upstream; force-push is never used.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="inspector-git-summary">
            <p className="inspector-mono">{status?.branch ?? t("游离 HEAD", "Detached HEAD")}</p>
            <p className="inspector-muted">{headShort ? `HEAD ${headShort}` : t("没有 HEAD", "No HEAD")}</p>
            {defaultBranch ? (
              <p className="inspector-git-summary-warning">
                {t(
                  `注意：当前是默认分支 ${defaultBranch.defaultBranch}。`,
                  `Warning: this is the default branch ${defaultBranch.defaultBranch}.`,
                )}
              </p>
            ) : null}
          </div>
          <DialogFooter showCloseButton={false}>
            <Button variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              {t("取消", "Cancel")}
            </Button>
            <Button onClick={confirmPush} disabled={!status?.head || pending}>
              {t("确认推送", "Push")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "create-pr"} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="inspector-git-pr-dialog">
          <DialogHeader>
            <DialogTitle>{t("创建 Pull Request", "Create pull request")}</DialogTitle>
            <DialogDescription>
              {t(
                "当前分支必须已推送到 origin。若已有开放的 PR，服务端会返回原 PR。",
                "The current branch must already be pushed to origin. If an open PR exists, the server returns it instead.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="inspector-git-form">
            <label htmlFor="git-pr-base" className="inspector-muted">
              {t("基准分支", "Base branch")}
            </label>
            <input
              id="git-pr-base"
              value={prBase}
              maxLength={200}
              onChange={(event) => setPrBase(event.target.value)}
              disabled={pending}
              className="inspector-git-input"
              placeholder={status?.defaultBranch ?? "main"}
            />
            <label htmlFor="git-pr-title" className="inspector-muted">
              {t("标题", "Title")}
            </label>
            <input
              id="git-pr-title"
              value={prTitle}
              maxLength={500}
              onChange={(event) => setPrTitle(event.target.value)}
              disabled={pending}
              className="inspector-git-input"
            />
            <label htmlFor="git-pr-body" className="inspector-muted">
              {t("描述", "Description")}
            </label>
            <textarea
              id="git-pr-body"
              value={prBody}
              maxLength={65_536}
              rows={4}
              onChange={(event) => setPrBody(event.target.value)}
              disabled={pending}
              className="inspector-git-textarea"
            />
            <label className="inspector-git-check">
              <Checkbox
                checked={prDraft}
                onCheckedChange={setPrDraft}
                disabled={pending}
                aria-label={t("创建为 Draft PR", "Create as a draft pull request")}
              />
              <span>{t("创建为 Draft PR", "Create as a draft pull request")}</span>
            </label>
          </div>
          <DialogFooter showCloseButton={false}>
            <Button variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              {t("取消", "Cancel")}
            </Button>
            <Button
              onClick={confirmCreatePullRequest}
              disabled={!availability.createPr || !prBase.trim() || !prTitle.trim() || pending}
            >
              {t("确认创建", "Create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
