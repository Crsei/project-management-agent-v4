import { useEffect, useId, useState } from "react";
import { ExternalLinkIcon, GitPullRequestIcon, Loader2Icon, PlusIcon, RefreshCwIcon, UnlinkIcon } from "lucide-react";
import type { ThreadPullRequestLink } from "@agent-workspace/contracts/source-control";
import { Link } from "react-router-dom";
import { useAgentText } from "../i18n";
import styles from "./pr-page.module.css";
import {
  failureOf,
  fetchThreadPullRequests,
  isMissingEndpoint,
  linkThreadPullRequest,
  unlinkThreadPullRequest,
  type PullRequestFailure,
} from "./pr-model";

type LinksLoad = {
  loading: boolean;
  links: ThreadPullRequestLink[];
  unavailable?: boolean;
  error?: PullRequestFailure;
};

export function ThreadPullRequestsSection({ threadId }: { threadId?: string }) {
  const t = useAgentText();
  const headingId = useId();
  const [load, setLoad] = useState<LinksLoad>({ loading: false, links: [] });
  const [draftUrl, setDraftUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<PullRequestFailure>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setDraftUrl("");
    setWriteError(undefined);
    if (!threadId) return;
    const controller = new AbortController();
    setLoad(current => ({ ...current, loading: true, unavailable: undefined, error: undefined }));
    void fetchThreadPullRequests(threadId, controller.signal).then(
      response => {
        if (controller.signal.aborted) return;
        setLoad({ loading: false, links: response.links });
      },
      error => {
        if (controller.signal.aborted) return;
        const failure = failureOf(error);
        setLoad(current => ({
          loading: false,
          links: current.links,
          ...(isMissingEndpoint(failure) ? { unavailable: true } : { error: failure }),
        }));
      },
    );
    return () => controller.abort();
  }, [threadId, version]);

  if (!threadId) return null;

  const add = async () => {
    if (busy) return;
    const url = draftUrl.trim();
    if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/u.test(url)) {
      setWriteError({ message: t("请输入 https://github.com/<owner>/<repo>/pull/<number> 形式的 GitHub 拉取请求链接（不含查询或片段）。", "Enter a GitHub pull request URL in the form https://github.com/<owner>/<repo>/pull/<number> (no query or fragment).") });
      return;
    }
    setBusy(true);
    setWriteError(undefined);
    try {
      const response = await linkThreadPullRequest(threadId, url);
      setLoad({ loading: false, links: response.links });
      setDraftUrl("");
    } catch (error) {
      setWriteError(failureOf(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (link: ThreadPullRequestLink) => {
    if (busy) return;
    setBusy(true);
    setWriteError(undefined);
    try {
      const response = await unlinkThreadPullRequest(threadId, link);
      setLoad({ loading: false, links: response.links });
    } catch (error) {
      setWriteError(failureOf(error));
    } finally {
      setBusy(false);
    }
  };

  return <section className={styles.threadSection} aria-labelledby={headingId}>
    <div className={styles.threadHeader}>
      <h3 id={headingId}>{t("拉取请求", "Pull requests")}</h3>
      <button type="button" className={styles.iconButton} disabled={load.loading || busy} aria-label={t("刷新关联的拉取请求", "Refresh linked pull requests")} title={t("刷新关联的拉取请求", "Refresh linked pull requests")} onClick={() => setVersion(current => current + 1)}>
        <RefreshCwIcon aria-hidden="true" />
      </button>
    </div>

    {load.loading && !load.links.length && <p className={styles.muted} role="status">{t("正在读取关联的拉取请求…", "Loading linked pull requests…")}</p>}
    {load.unavailable && <p className={styles.muted}>{t("此服务器尚未提供会话与拉取请求的关联接口。", "This server does not provide thread pull request linking yet.")}</p>}
    {load.error && <div className={styles.noticeError} role="alert">{load.error.message}<button type="button" className={styles.button} onClick={() => setVersion(current => current + 1)}>{t("重试读取", "Retry read")}</button></div>}
    {!load.loading && !load.unavailable && !load.error && load.links.length === 0 && <p className={styles.muted}>{t("此会话尚未关联拉取请求。", "This session has no linked pull requests.")}</p>}

    {load.links.length > 0 && <ul className={styles.threadLinks}>{load.links.map(link => <li key={`${link.repository.owner}/${link.repository.name}#${link.number}`}>
      <GitPullRequestIcon aria-hidden="true" />
      <Link className={styles.threadLink} to={`/agent/pull-requests?state=all&pr=${encodeURIComponent(`${link.repository.owner}/${link.repository.name}/${link.number}`)}`}>
        {link.repository.owner}/{link.repository.name} #{link.number}
        <small className={styles.muted}>{link.source === "created" ? t("由会话创建", "Created by session") : t("手动关联", "Linked manually")}</small>
      </Link>
      <a className={styles.iconButton} href={link.url} target="_blank" rel="noreferrer noopener" aria-label={t("在 GitHub 打开", "Open on GitHub")} title={t("在 GitHub 打开", "Open on GitHub")}><ExternalLinkIcon aria-hidden="true" /></a>
      <button type="button" className={styles.iconButton} disabled={busy} aria-label={t("取消关联", "Unlink")} title={t("取消关联", "Unlink")} onClick={() => void remove(link)}><UnlinkIcon aria-hidden="true" /></button>
    </li>)}</ul>}

    {!load.unavailable && <div className={styles.threadAdd}>
      <label><span>{t("关联 GitHub 拉取请求链接", "Link a GitHub pull request URL")}</span>
        <input type="url" value={draftUrl} placeholder="https://github.com/owner/repo/pull/123" disabled={busy} onChange={event => setDraftUrl(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void add(); } }} />
      </label>
      <button type="button" className={styles.button} disabled={busy || !draftUrl.trim()} onClick={() => void add()}>
        {busy ? <Loader2Icon className={styles.spin} aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
        {t("关联", "Link")}
      </button>
    </div>}
    {writeError && <div className={styles.noticeError} role="alert">{writeError.message}</div>}
  </section>;
}
