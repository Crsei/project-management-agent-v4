import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeftIcon, CheckIcon, ExternalLinkIcon, Loader2Icon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type {
  PullRequestActivity,
  PullRequestDetail,
  PullRequestDiffResponse,
  PullRequestRef,
  PullRequestWriteRequest,
} from "@agent-workspace/contracts/source-control";
import { useAgentText, type AgentText } from "../i18n";
import { DiffView } from "../workspace/inspector/diff-view";
import styles from "./pr-page.module.css";
import {
  checkStatusLabel,
  checksLabel,
  commentKindLabel,
  failureOf,
  fetchPullRequest,
  fetchPullRequestActivity,
  fetchPullRequestDiff,
  createPullRequestWorktree,
  fileStatusLabel,
  formatTimestamp,
  isAccessDenied,
  isRateLimited,
  mergeMethodLabel,
  mergeableLabel,
  relativeFreshness,
  reviewDecisionLabel,
  stateLabel,
  submitPullRequestAction,
  type PullRequestFailure,
  type PullRequestTab,
} from "./pr-model";

type DetailLoad = {
  loading: boolean;
  detail?: PullRequestDetail;
  error?: PullRequestFailure;
};

type DiffLoad = {
  loading: boolean;
  data?: PullRequestDiffResponse;
  error?: PullRequestFailure;
};

type ActivityLoad = {
  loading: boolean;
  data?: PullRequestActivity;
  error?: PullRequestFailure;
};

function errorText(failure: PullRequestFailure, t: AgentText): string {
  if (isAccessDenied(failure)) return t("没有读取或写入此拉取请求的权限。请确认 Agent 会话与 GitHub 授权。", "You cannot read or write this pull request. Check the Agent session and GitHub authorization.");
  if (isRateLimited(failure)) return t("GitHub 请求已达速率限制，请稍后再试。", "GitHub rate limit reached. Try again later.");
  return failure.message;
}

const TABS: PullRequestTab[] = ["overview", "conversation", "files"];

function tabLabel(tab: PullRequestTab, t: AgentText): string {
  switch (tab) {
    case "conversation": return t("对话", "Conversation");
    case "files": return t("文件", "Files");
    default: return t("概览", "Overview");
  }
}

export function PullRequestDetailPane({
  reference,
  refreshToken,
  onBack,
  onMutated,
}: {
  reference: PullRequestRef;
  refreshToken: number;
  onBack?: () => void;
  onMutated?: () => void;
}) {
  const t = useAgentText();
  const navigate = useNavigate();
  const key = `${reference.owner}/${reference.repo}/${reference.number}`;
  const [tab, setTab] = useState<PullRequestTab>("overview");
  const [version, setVersion] = useState(0);
  const [load, setLoad] = useState<DetailLoad>({ loading: true });
  const [diff, setDiff] = useState<DiffLoad>({ loading: false });
  const [activity, setActivity] = useState<ActivityLoad>({ loading: false });
  const [selectedPath, setSelectedPath] = useState<string>();
  const [actionError, setActionError] = useState<PullRequestFailure>();
  const [submitting, setSubmitting] = useState(false);
  const [comment, setComment] = useState("");
  const [reviewVerdict, setReviewVerdict] = useState<"comment" | "approve" | "request-changes">("comment");
  const [reviewBody, setReviewBody] = useState("");
  const [mergeMethod, setMergeMethod] = useState<"merge" | "squash" | "rebase">("merge");
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const [worktreeError, setWorktreeError] = useState<PullRequestFailure>();
  const actionInFlight = useRef(false);

  useEffect(() => {
    setTab("overview");
    setVersion(0);
    setSelectedPath(undefined);
    setComment("");
    setReviewBody("");
    setConfirmMerge(false);
    setWorktreeError(undefined);
  }, [key]);

  useEffect(() => {
    const controller = new AbortController();
    setLoad(current => ({ loading: true, detail: current.detail }));
    void fetchPullRequest(reference, controller.signal).then(
      detail => {
        if (controller.signal.aborted) return;
        setLoad({ loading: false, detail });
        setMergeMethod(detail.mergeMethods[0] ?? "merge");
        setDiff(current => (current.data?.headSha === detail.headSha ? current : { loading: false }));
        setActivity(current => (current.data?.headSha === detail.headSha ? current : { loading: false }));
      },
      error => {
        if (controller.signal.aborted) return;
        setLoad(current => ({ loading: false, detail: current.detail, error: failureOf(error) }));
      },
    );
    return () => controller.abort();
  }, [reference.owner, reference.repo, reference.number, refreshToken, version]);

  useEffect(() => {
    if (tab !== "files" || !load.detail || diff.data || diff.loading || diff.error) return;
    const controller = new AbortController();
    setDiff({ loading: true });
    void fetchPullRequestDiff(reference, undefined, controller.signal).then(
      data => {
        if (controller.signal.aborted) return;
        setDiff({ loading: false, data });
        if (!selectedPath && data.files[0]) setSelectedPath(data.files[0].path);
      },
      error => {
        if (controller.signal.aborted) return;
        setDiff({ loading: false, error: failureOf(error) });
      },
    );
    return () => controller.abort();
  }, [tab, load.detail, diff.data, diff.loading, diff.error, reference.owner, reference.repo, reference.number, selectedPath]);

  useEffect(() => {
    if (tab !== "conversation" || !load.detail || activity.data || activity.loading || activity.error) return;
    const controller = new AbortController();
    setActivity({ loading: true });
    void fetchPullRequestActivity(reference, controller.signal).then(
      data => {
        if (controller.signal.aborted) return;
        setActivity({ loading: false, data });
      },
      error => {
        if (controller.signal.aborted) return;
        setActivity({ loading: false, error: failureOf(error) });
      },
    );
    return () => controller.abort();
  }, [tab, load.detail, activity.data, activity.loading, activity.error, reference.owner, reference.repo, reference.number]);

  const runAction = useCallback(async (request: PullRequestWriteRequest) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setSubmitting(true);
    setActionError(undefined);
    try {
      await submitPullRequestAction(reference, request);
      setComment("");
      setReviewBody("");
      setConfirmMerge(false);
      setActivity({ loading: false });
      setVersion(current => current + 1);
      onMutated?.();
    } catch (error) {
      setActionError(failureOf(error));
    } finally {
      actionInFlight.current = false;
      setSubmitting(false);
    }
  }, [onMutated, reference.owner, reference.repo, reference.number]);

  const openWorktree = useCallback(async () => {
    if (worktreeBusy || actionInFlight.current) return;
    setWorktreeBusy(true);
    setWorktreeError(undefined);
    try {
      const result = await createPullRequestWorktree(reference);
      navigate({ pathname: "/agent/workspace", search: new URLSearchParams({ thread: result.threadId }).toString() });
    } catch (error) {
      setWorktreeError(failureOf(error));
    } finally {
      setWorktreeBusy(false);
    }
  }, [navigate, reference.owner, reference.repo, reference.number, worktreeBusy]);

  const detail = load.detail;
  const files = diff.data?.files ?? [];
  const selectedFile = files.find(file => file.path === selectedPath) ?? files[0];
  const permissions = detail?.permissions;
  const open = detail?.state === "open";
  const canReopen = !!permissions?.canClose && detail?.state === "closed";

  return <section className={styles.detail} aria-label={detail ? `#${detail.number} ${detail.title}` : t("拉取请求详情", "Pull request detail")}>
    <header className={styles.detailHeader}>
      <div className={styles.detailHeading}>
        {onBack && <button type="button" className={styles.iconButton} onClick={onBack} aria-label={t("返回列表", "Back to list")} title={t("返回列表", "Back to list")}><ArrowLeftIcon aria-hidden="true" /></button>}
        <div className={styles.detailTitle}>
          <h2>{load.loading && !detail ? t("正在载入拉取请求…", "Loading pull request…") : detail ? `#${detail.number} ${detail.title}` : t("拉取请求", "Pull request")}</h2>
          {detail && <p className={styles.muted}>{detail.repository.owner}/{detail.repository.name} · {detail.headBranch} → {detail.baseBranch}</p>}
        </div>
      </div>
      <div className={styles.row}>
        {detail && <button type="button" className={styles.button} disabled={worktreeBusy} onClick={() => void openWorktree()} title={t("为 PR head 创建新的私有 Chat 工作树；不修改当前仓库", "Create a private Chat worktree for the PR head; the current checkout is unchanged")}>{worktreeBusy ? t("正在检出…", "Checking out…") : t("在新会话中检出", "Check out in new session")}</button>}
        {detail && <a className={styles.linkButton} href={detail.url} target="_blank" rel="noreferrer noopener">{t("在 GitHub 打开", "Open on GitHub")}<ExternalLinkIcon aria-hidden="true" /></a>}
        <button type="button" className={styles.iconButton} disabled={load.loading} onClick={() => setVersion(current => current + 1)} aria-label={t("刷新拉取请求", "Refresh pull request")} title={t("刷新拉取请求", "Refresh pull request")}><RefreshCwIcon aria-hidden="true" /></button>
      </div>
    </header>

    {worktreeError && <div className={styles.noticeError} role="alert">{t("无法创建 PR 工作树：", "Could not create the PR worktree: ")}{worktreeError.message}</div>}
    {load.error && <div className={styles.noticeError} role="alert">{detail ? t("刷新失败，下方保留的是上一次成功读取的快照。", "Refresh failed; the snapshot below is from the last successful read.") : errorText(load.error, t)}<button type="button" className={styles.button} onClick={() => setVersion(current => current + 1)}>{t("重试读取", "Retry read")}</button></div>}
    {detail?.stale && <div className={styles.notice} role="status">{t("这是过期的 GitHub 快照，操作前请刷新。", "This is a stale GitHub snapshot; refresh before acting.")}</div>}

    {!detail && load.loading && <p className={styles.muted} role="status">{t("正在读取…", "Loading…")}</p>}
    {!detail && !load.loading && !load.error && <p className={styles.muted}>{t("未找到此拉取请求。", "This pull request was not found.")}</p>}

    {detail && <>
      <div className={styles.tabs} role="tablist" aria-label={t("拉取请求视图", "Pull request views")}>
        {TABS.map(value => <button key={value} type="button" role="tab" aria-selected={tab === value} className={styles.tab} onClick={() => setTab(value)}>{tabLabel(value, t)}{value === "files" && diff.data ? ` · ${diff.data.files.length}` : ""}</button>)}
      </div>

      {tab === "overview" && <div className={styles.tabPanel} role="tabpanel">
        <div className={styles.badges}>
          <span className={styles.badge} data-tone={detail.state}>{stateLabel(detail.state, detail.draft, t)}</span>
          <span className={styles.badge} data-tone={detail.checksState}>{checksLabel(detail.checksState, t)}</span>
          <span className={styles.badge}>{reviewDecisionLabel(detail.reviewDecision, t)}</span>
          <span className={styles.badge} data-tone={detail.mergeable}>{mergeableLabel(detail.mergeable, t)}</span>
        </div>

        <dl className={styles.facts}>
          <div><dt>{t("作者", "Author")}</dt><dd>{detail.author?.login ?? "—"}</dd></div>
          <div><dt>{t("分支", "Branches")}</dt><dd><code>{detail.headBranch}</code> → <code>{detail.baseBranch}</code></dd></div>
          <div><dt>{t("变更", "Changes")}</dt><dd>+{detail.additions} / −{detail.deletions} · {t(`${detail.changedFiles} 个文件`, `${detail.changedFiles} files`)}</dd></div>
          <div><dt>{t("创建", "Created")}</dt><dd>{formatTimestamp(detail.createdAt)}</dd></div>
          <div><dt>{t("最近更新", "Updated")}</dt><dd>{formatTimestamp(detail.updatedAt)}</dd></div>
          {detail.closedAt && <div><dt>{t("关闭", "Closed")}</dt><dd>{formatTimestamp(detail.closedAt)}</dd></div>}
          {detail.mergedAt && <div><dt>{t("合并", "Merged")}</dt><dd>{formatTimestamp(detail.mergedAt)}</dd></div>}
          <div><dt>{t("观测", "Observation")}</dt><dd>{relativeFreshness(detail.observedAt, detail.stale, t)}</dd></div>
        </dl>

        {detail.labels.length > 0 && <div className={styles.row}>{detail.labels.map(label => <span key={label.name} className={styles.label} title={label.color ?? undefined}>{label.name}</span>)}</div>}

        {detail.reviewers.length > 0 && <section className={styles.block}>
          <h3>{t("评审人", "Reviewers")}</h3>
          <ul className={styles.plainList}>{detail.reviewers.map(reviewer => <li key={reviewer.login}>{reviewer.login}</li>)}</ul>
        </section>}

        <section className={styles.block}>
          <h3>{t("检查", "Checks")}</h3>
          {detail.checks.length === 0
            ? <p className={styles.muted}>{t("此拉取请求没有报告检查结果。", "This pull request reports no checks.")}</p>
            : <ul className={styles.checkList}>{detail.checks.map((check, index) => <li key={`${check.name}:${check.status}:${index}`}>
              <span className={styles.checkState} data-tone={check.status}>{checkStatusLabel(check.status, t)}</span>
              {check.url ? <a href={check.url} target="_blank" rel="noreferrer noopener">{check.name}</a> : <span>{check.name}</span>}
              {check.description && <small className={styles.muted}>{check.description}</small>}
            </li>)}</ul>}
        </section>

        <section className={styles.block}>
          <h3>{t("描述", "Description")}</h3>
          {detail.body.trim()
            ? <pre className={styles.body}>{detail.body}</pre>
            : <p className={styles.muted}>{t("没有描述。", "No description.")}</p>}
        </section>
      </div>}

      {tab === "conversation" && <div className={styles.tabPanel} role="tabpanel">
        {activity.loading && <p className={styles.muted} role="status">{t("正在读取对话…", "Loading conversation…")}</p>}
        {activity.error && <div className={styles.noticeError} role="alert">{errorText(activity.error, t)}<button type="button" className={styles.button} onClick={() => setActivity({ loading: false })}>{t("重新读取", "Read again")}</button></div>}
        {activity.data && <>
          <p className={styles.muted}>{t(`对话观测于 ${formatTimestamp(activity.data.observedAt)}`, `Conversation observed ${formatTimestamp(activity.data.observedAt)}`)}{activity.data.headSha ? ` · ${t("提交", "head")} ${activity.data.headSha.slice(0, 10)}` : ""}</p>
          {activity.data.truncated && <p className={styles.notice}>{t("对话较长，仅显示部分内容。", "The conversation is long; only part of it is shown.")}</p>}
          <section className={styles.block}>
            <h3>{t("评论与评审", "Comments and reviews")} · {activity.data.comments.length}</h3>
            {activity.data.comments.length === 0
              ? <p className={styles.muted}>{t("还没有评论。", "No comments yet.")}</p>
              : <ul className={styles.timeline}>{activity.data.comments.map(item => <li key={item.id}>
                <div className={styles.timelineMeta}>
                  <span>{commentKindLabel(item, t)}</span>
                  <span className={styles.muted}>{item.author?.login ?? t("未知用户", "Unknown author")} · {formatTimestamp(item.createdAt)}</span>
                </div>
                {item.path && <code className={styles.muted}>{item.path}</code>}
                <pre className={styles.body}>{item.body || t("（无正文）", "(no body)")}</pre>
                {item.url && <a href={item.url} target="_blank" rel="noreferrer noopener">{t("在 GitHub 查看", "View on GitHub")}</a>}
              </li>)}</ul>}
          </section>
          <section className={styles.block}>
            <h3>{t("提交", "Commits")} · {activity.data.commits.length}</h3>
            {activity.data.commits.length === 0
              ? <p className={styles.muted}>{t("没有可显示的提交。", "No commits to show.")}</p>
              : <ul className={styles.timeline}>{activity.data.commits.map(commit => <li key={commit.sha}>
                <div className={styles.timelineMeta}><code>{commit.sha.slice(0, 10)}</code><span className={styles.muted}>{commit.author?.login ?? t("未知作者", "Unknown author")} · {formatTimestamp(commit.committedAt)}</span></div>
                <pre className={styles.body}>{commit.message}</pre>
              </li>)}</ul>}
          </section>
        </>}
      </div>}

      {tab === "files" && <div className={`${styles.tabPanel} ${styles.filesPanel}`} role="tabpanel">
        {diff.loading && <p className={styles.muted} role="status">{t("正在读取文件差异…", "Loading file diffs…")}</p>}
        {diff.error && <div className={styles.noticeError} role="alert">{errorText(diff.error, t)}<button type="button" className={styles.button} onClick={() => setDiff({ loading: false })}>{t("重新读取", "Read again")}</button></div>}
        {diff.data && diff.data.files.length === 0 && <p className={styles.muted}>{t("此拉取请求没有文件差异。", "This pull request has no file diffs.")}</p>}
        {diff.data && diff.data.files.length > 0 && <p className={styles.muted}>{t(`差异观测于 ${formatTimestamp(diff.data.observedAt)}`, `Diffs observed ${formatTimestamp(diff.data.observedAt)}`)}{diff.data.headSha ? ` · ${t("提交", "head")} ${diff.data.headSha.slice(0, 10)}` : ""}{diff.data.truncated ? ` · ${t("已截断", "truncated")}` : ""}</p>}
        {diff.data && diff.data.files.length > 0 && <div className={styles.filesLayout}>
          <nav className={styles.fileList} aria-label={t("变更文件", "Changed files")}>
            {diff.data.files.map(file => <button key={file.path} type="button" className={styles.fileItem} aria-current={selectedFile?.path === file.path ? "true" : undefined} onClick={() => setSelectedPath(file.path)}>
              <span className={styles.filePath}>{file.path}</span>
              <small className={styles.muted}>{fileStatusLabel(file.status, t)} · +{file.additions} / −{file.deletions}</small>
            </button>)}
            {diff.data.truncated && <p className={styles.muted}>{t("文件列表已截断。", "The file list is truncated.")}</p>}
            {diff.data.nextCursor && <button type="button" className={styles.button} disabled={diff.loading} onClick={() => {
              const cursor = diff.data?.nextCursor;
              if (!cursor) return;
              setDiff({ loading: true, data: diff.data });
              const controller = new AbortController();
              void fetchPullRequestDiff(reference, cursor, controller.signal).then(
                next => setDiff(current => ({ loading: false, data: current.data ? { ...next, files: [...current.data.files, ...next.files] } : next })),
                error => setDiff(current => ({ loading: false, data: current.data, error: failureOf(error) })),
              );
            }}>{t("载入更多文件", "Load more files")}</button>}
          </nav>
          <div className={styles.fileDiff}>
            {selectedFile && <>
              <div className={styles.fileDiffHeader}>
                <strong>{selectedFile.path}</strong>
                {selectedFile.previousPath && <small className={styles.muted}>{t("原路径", "Previous path")}: {selectedFile.previousPath}</small>}
              </div>
              {selectedFile.binary
                ? <p className={styles.notice}>{t("二进制文件，未显示内容。", "Binary file; content is not shown.")}</p>
                : !selectedFile.patch
                  ? <p className={styles.notice}>{t("GitHub 未返回此文件的补丁内容。", "GitHub returned no patch for this file.")}</p>
                  : <DiffView patch={selectedFile.patch} path={selectedFile.path} truncated={selectedFile.patchTruncated} />}
              {selectedFile.patchTruncated && !selectedFile.binary && <p className={styles.notice}>{t("补丁过大，仅显示前一部分。", "The patch is large; only the beginning is shown.")}</p>}
            </>}
          </div>
        </div>}
      </div>}

      <section className={styles.actions} aria-label={t("拉取请求操作", "Pull request actions")}>
        {actionError && <div className={styles.noticeError} role="alert">{errorText(actionError, t)}</div>}
        {permissions?.canComment && <form className={styles.actionForm} onSubmit={event => { event.preventDefault(); if (comment.trim()) void runAction({ action: "comment", body: comment }); }}>
          <label><span>{t("添加评论", "Add a comment")}</span><textarea value={comment} rows={3} maxLength={65536} onChange={event => setComment(event.target.value)} disabled={submitting} /></label>
          <button type="submit" className={styles.primaryButton} disabled={submitting || !comment.trim()}>{t("发表评论", "Comment")}</button>
        </form>}

        {permissions?.canReview && <form className={styles.actionForm} onSubmit={event => { event.preventDefault(); void runAction({ action: "review", verdict: reviewVerdict, body: reviewBody }); }}>
          <label><span>{t("评审", "Review")}</span><select value={reviewVerdict} disabled={submitting} onChange={event => setReviewVerdict(event.target.value as typeof reviewVerdict)}>
            <option value="comment">{t("仅评论", "Comment only")}</option>
            <option value="approve">{t("批准", "Approve")}</option>
            <option value="request-changes">{t("要求修改", "Request changes")}</option>
          </select></label>
          <label><span>{t("评审说明（可选）", "Review note (optional)")}</span><textarea value={reviewBody} rows={2} maxLength={65536} onChange={event => setReviewBody(event.target.value)} disabled={submitting} /></label>
          <button type="submit" className={styles.primaryButton} disabled={submitting}>{t("提交评审", "Submit review")}</button>
        </form>}

        {(permissions?.canMerge || permissions?.canClose) && <div className={styles.actionForm}>
          {permissions.canClose && open && <button type="button" className={styles.dangerButton} disabled={submitting} onClick={() => void runAction({ action: "close" })}>{t("关闭拉取请求", "Close pull request")}</button>}
          {canReopen && <button type="button" className={styles.button} disabled={submitting} onClick={() => void runAction({ action: "reopen" })}>{t("重新打开", "Reopen")}</button>}
          {permissions.canClose && open && <button type="button" className={styles.button} disabled={submitting} onClick={() => void runAction({ action: "ready", draft: !detail.draft })}>{detail.draft ? t("标记为可评审", "Mark ready for review") : t("转为草稿", "Convert to draft")}</button>}
          {permissions.canMerge && open && detail.mergeMethods.length > 0 && <div className={styles.mergeBox}>
            <label><span>{t("合并方式", "Merge method")}</span><select value={mergeMethod} disabled={submitting} onChange={event => { setMergeMethod(event.target.value as typeof mergeMethod); setConfirmMerge(false); }}>
              {detail.mergeMethods.map(method => <option key={method} value={method}>{mergeMethodLabel(method, t)}</option>)}
            </select></label>
            {detail.mergeable === "conflicting" && <p className={styles.noticeError} role="alert">{t("当前存在合并冲突；服务端将拒绝合并。", "There are merge conflicts; the server will refuse the merge.")}</p>}
            {!confirmMerge
              ? <button type="button" className={styles.primaryButton} disabled={submitting} onClick={() => setConfirmMerge(true)}>{t("合并…", "Merge…")}</button>
              : <div className={styles.confirmRow} role="alertdialog" aria-label={t("确认合并", "Confirm merge")}>
                <span>{t(`确认以「${mergeMethodLabel(mergeMethod, t)}」合并 #${detail.number}？`, `Merge #${detail.number} using “${mergeMethodLabel(mergeMethod, t)}”?`)}</span>
                <button type="button" className={styles.dangerButton} disabled={submitting} onClick={() => void runAction({ action: "merge", method: mergeMethod })}>{submitting ? <Loader2Icon className={styles.spin} aria-hidden="true" /> : <CheckIcon aria-hidden="true" />}{t("确认合并", "Confirm merge")}</button>
                <button type="button" className={styles.button} disabled={submitting} onClick={() => setConfirmMerge(false)}>{t("取消", "Cancel")}</button>
              </div>}
            <p className={styles.muted}>{t("合并不执行也不会完成任务；请在对应会话中另行核对。", "Merging does not complete tasks; verify that separately in the owning session.")}</p>
          </div>}
        </div>}

        {permissions && !permissions.canComment && !permissions.canReview && !permissions.canMerge && !permissions.canClose && <p className={styles.muted}><TriangleAlertIcon aria-hidden="true" /> {t("当前账号在此拉取请求上没有可用的写入权限。", "The current account has no write permissions on this pull request.")}</p>}
      </section>
    </>}
  </section>;
}
