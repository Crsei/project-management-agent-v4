import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import type { GitStatusResponse } from "@agent-workspace/contracts/source-control";
import { workspaceClient } from "../network";
import { useAgentText, type AgentText } from "../i18n";
import { errorMessage } from "../workspace/inspector/api";
import styles from "./session-git.module.css";

type SessionGitContextValue = {
  status: GitStatusResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  openGit: () => void;
};

const SessionGitContext = createContext<SessionGitContextValue | null>(null);

/** One bounded status read shared by the composer chip and the Session details card. */
export function SessionGitProvider({
  threadId,
  enabled,
  onOpenGit,
  children,
}: {
  threadId?: string;
  enabled: boolean;
  onOpenGit: () => void;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    request.current?.abort();
    if (!threadId || !enabled) {
      setStatus(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const value = await workspaceClient.json<GitStatusResponse>(
        `/api/source-control/status?threadId=${encodeURIComponent(threadId)}`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && mounted.current) setStatus(value);
    } catch (cause) {
      if (!controller.signal.aborted && mounted.current) {
        setError(errorMessage(cause));
        // Keep the last successful projection; a failed refresh is not an empty repository.
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted && mounted.current) setLoading(false);
    }
  }, [enabled, threadId]);

  useEffect(() => {
    mounted.current = true;
    setStatus(null);
    setError(null);
    void load();
    return () => {
      mounted.current = false;
      request.current?.abort();
      request.current = null;
    };
  }, [load]);

  useEffect(() => {
    const refresh = () => void load();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const onGitChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string }>).detail;
      if (!detail?.threadId || detail.threadId === threadId) refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("agent-session-git-changed", onGitChanged);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("agent-session-git-changed", onGitChanged);
    };
  }, [load, threadId]);

  return <SessionGitContext.Provider value={{ status, loading, error, refresh: () => void load(), openGit: onOpenGit }}>{children}</SessionGitContext.Provider>;
}

export function useSessionGit(): SessionGitContextValue | null {
  return useContext(SessionGitContext);
}

function worktreeLabel(status: GitStatusResponse, t: AgentText): string {
  if (status.worktreeKind === "chat") return t("Chat worktree", "Chat worktree");
  if (status.worktreeKind === "delivery") return t("交付工作树", "Delivery worktree");
  if (status.worktreeKind === "collaboration") return t("协作目录", "Collaboration folder");
  return t("主目录", "Main checkout");
}

function branchLabel(status: GitStatusResponse, t: AgentText): string {
  if (status.detached) return t("游离 HEAD", "Detached HEAD");
  return status.branch ?? t("未选择分支", "No branch");
}

/** Compact branch line below the composer; it never changes the branch. */
export function SessionGitChip() {
  const t = useAgentText();
  const git = useSessionGit();
  if (!git || !git.status?.repo) return null;
  const status = git.status;
  const dirty = status.files.length;
  const dirtyLabel = status.truncated ? `${dirty}+` : String(dirty);
  const title = [
    status.repository ? `${status.repository.owner}/${status.repository.name}` : null,
    branchLabel(status, t),
    worktreeLabel(status, t),
    status.upstream ? `${t("上游", "Upstream")}: ${status.upstream}` : null,
  ].filter(Boolean).join(" · ");
  return <div className={styles.chipRow}>
    <button type="button" className={styles.chip} onClick={git.openGit} title={title} aria-label={`${t("Git 分支", "Git branch")}: ${branchLabel(status, t)}`}>
      <GitBranchIcon aria-hidden="true" />
      <span className={styles.chipBranch}>{branchLabel(status, t)}</span>
      <span className={styles.chipMeta}>{worktreeLabel(status, t)}</span>
      {status.ahead > 0 && <span className={styles.chipMeta}><ArrowUpIcon aria-hidden="true" />{status.ahead}</span>}
      {status.behind > 0 && <span className={styles.chipMeta}><ArrowDownIcon aria-hidden="true" />{status.behind}</span>}
      {dirty > 0 && <span className={styles.chipDirty}>{t(`${dirtyLabel} 个改动`, `${dirtyLabel} changed`)}</span>}
    </button>
    {git.loading && <RefreshCwIcon className={styles.chipSpinner} aria-label={t("正在刷新 Git", "Refreshing Git")} />}
  </div>;
}

/** Git summary at the top of the Session details card. Agent Workspace only; never a PM project. */
export function SessionGitCard({ workspaceName }: { workspaceName?: string }) {
  const t = useAgentText();
  const git = useSessionGit();
  if (!git || !git.status?.repo) return null;
  const status = git.status;
  const dirtyLabel = status.truncated ? `${status.files.length}+` : String(status.files.length);
  return <section className={styles.card} aria-label={t("代码与 Git", "Code and Git")}>
    <header className={styles.cardHeader}>
      <span className={styles.cardIcon}><GitBranchIcon aria-hidden="true" /></span>
      <div className={styles.cardIdentity}>
        <strong title={workspaceName}>{workspaceName ?? t("代码目录", "Code folder")}</strong>
        <span title={status.repository ? `${status.repository.owner}/${status.repository.name}` : undefined}>
          {status.repository ? `${status.repository.owner}/${status.repository.name}` : t("非 GitHub 远端", "Non-GitHub remote")}
        </span>
      </div>
      <button type="button" className={styles.cardRefresh} disabled={git.loading} onClick={git.refresh} aria-label={t("刷新 Git 摘要", "Refresh Git summary")} title={t("刷新 Git 摘要", "Refresh Git summary")}>
        <RefreshCwIcon aria-hidden="true" />
      </button>
    </header>
    <dl className={styles.cardFacts}>
      <div><dt>{t("分支", "Branch")}</dt><dd><code>{branchLabel(status, t)}</code></dd></div>
      <div><dt>{t("目录", "Folder")}</dt><dd>{worktreeLabel(status, t)}</dd></div>
      <div><dt>{t("上游", "Upstream")}</dt><dd>{status.upstream ?? t("无", "None")}</dd></div>
      <div><dt>{t("领先 / 落后", "Ahead / behind")}</dt><dd>{status.ahead} / {status.behind}{status.aheadOfDefault !== null ? ` · ${t("距默认", "vs default")} ${status.aheadOfDefault}` : ""}</dd></div>
      <div><dt>{t("工作区", "Working tree")}</dt><dd>{status.files.length ? t(`${dirtyLabel} 个改动 · +${status.insertions} / −${status.deletions}`, `${dirtyLabel} changed · +${status.insertions} / −${status.deletions}`) : t("干净", "Clean")}</dd></div>
    </dl>
    {git.error && <p className={styles.cardError} role="status" title={git.error}>{t("上次读取失败，显示最近一次成功状态。", "The last read failed; showing the last successful status.")}</p>}
    <button type="button" className={styles.cardAction} onClick={git.openGit}>{t("打开 Git 面板", "Open Git panel")}</button>
  </section>;
}

/** Compact top-right header card; the full Session details card remains available on demand. */
export function SessionGitHeaderCard({ workspaceName }: { workspaceName?: string }) {
  const t = useAgentText();
  const git = useSessionGit();
  if (!git || !git.status?.repo) return null;
  const status = git.status;
  const dirty = status.files.length;
  const dirtyLabel = status.truncated ? `${dirty}+` : String(dirty);
  return <button type="button" className={styles.headerCard} onClick={git.openGit} title={`${workspaceName ?? t("代码目录", "Code folder")} · ${status.repository ? `${status.repository.owner}/${status.repository.name}` : t("非 GitHub 远端", "Non-GitHub remote")} · ${branchLabel(status, t)}`}>
    <span className={styles.headerIcon}><GitBranchIcon aria-hidden="true" /></span>
    <span className={styles.headerText}>
      <strong>{workspaceName ?? t("代码目录", "Code folder")}</strong>
      <span><code>{branchLabel(status, t)}</code>{dirty > 0 ? ` · ${t(`${dirtyLabel} 个改动`, `${dirtyLabel} changed`)}` : ""}</span>
    </span>
  </button>;
}
