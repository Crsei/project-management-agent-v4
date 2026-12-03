import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeftIcon, GitPullRequestIcon, Loader2Icon, RefreshCwIcon } from "lucide-react";
import type { PullRequestListResponse } from "@agent-workspace/contracts/source-control";
import { useAgentText, type AgentText } from "../i18n";
import styles from "./pr-page.module.css";
import { PullRequestDetailPane } from "./pr-detail";
import {
  checksLabel,
  failureOf,
  fetchPullRequests,
  involvementOptionLabel,
  isAccessDenied,
  isMissingEndpoint,
  isRateLimited,
  parsePullRequestKey,
  pullRequestKey,
  relativeFreshness,
  stateLabel,
  stateOptionLabel,
  type PullRequestFailure,
  type PullRequestInvolvement,
  type PullRequestStateFilter,
} from "./pr-model";

type ListLoad = {
  loading: boolean;
  data?: PullRequestListResponse;
  error?: PullRequestFailure;
};

const STATES: PullRequestStateFilter[] = ["open", "closed", "merged", "all"];
const INVOLVEMENTS: PullRequestInvolvement[] = ["all", "authored", "reviewing"];

export default function PullRequestsPage() {
  const t = useAgentText();
  const [params, setParams] = useSearchParams();
  const state = STATES.includes(params.get("state") as PullRequestStateFilter) ? (params.get("state") as PullRequestStateFilter) : "open";
  const involvement = INVOLVEMENTS.includes(params.get("involvement") as PullRequestInvolvement) ? (params.get("involvement") as PullRequestInvolvement) : "all";
  const query = params.get("q") ?? "";
  const selected = parsePullRequestKey(params.get("pr"));
  const [searchDraft, setSearchDraft] = useState(query);
  const [version, setVersion] = useState(0);
  const [load, setLoad] = useState<ListLoad>({ loading: true });
  const filterKey = `${state}:${involvement}:${query}`;
  const previousFilter = useRef(filterKey);

  const updateParams = useCallback((patch: Record<string, string | null>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const [name, value] of Object.entries(patch)) {
        if (!value) next.delete(name);
        else next.set(name, value);
      }
      return next;
    }, { replace: true });
  }, [setParams]);

  useEffect(() => {
    if (searchDraft === query) return;
    const timer = window.setTimeout(() => updateParams({ q: searchDraft.trim() || null, pr: null }), 350);
    return () => window.clearTimeout(timer);
  }, [searchDraft, query, updateParams]);

  useEffect(() => {
    setSearchDraft(current => (current.trim() === query ? current : query));
  }, [query]);

  useEffect(() => {
    if (previousFilter.current !== filterKey) {
      previousFilter.current = filterKey;
      setLoad({ loading: true });
    }
  }, [filterKey]);

  useEffect(() => {
    const controller = new AbortController();
    setLoad(current => ({ loading: true, data: current.data }));
    void fetchPullRequests({ state, involvement, query }, controller.signal).then(
      data => {
        if (controller.signal.aborted) return;
        setLoad({ loading: false, data });
      },
      error => {
        if (controller.signal.aborted) return;
        const failure = failureOf(error);
        setLoad(current => ({ loading: false, data: isAccessDenied(failure) ? undefined : current.data, error: failure }));
      },
    );
    return () => controller.abort();
  }, [state, involvement, query, version]);

  const items = load.data?.items ?? [];
  const listError = load.error;

  return <div className={styles.page} data-selected={selected ? "true" : undefined}>
    <header className={styles.header}>
      <div className={styles.headerTitle}>
        <Link to="/agent/workspace" className={styles.backLink}><ArrowLeftIcon aria-hidden="true" />{t("返回对话", "Back to chat")}</Link>
        <div>
          <h1><GitPullRequestIcon aria-hidden="true" />{t("拉取请求", "Pull requests")}</h1>
          <p className={styles.muted}>{t("来自 GitHub 的实时状态；不会自动合并或完成任务。", "Live status from GitHub; nothing is merged or completed automatically.")}</p>
        </div>
      </div>
      <button type="button" className={styles.button} disabled={load.loading} onClick={() => setVersion(current => current + 1)}>
        {load.loading ? <Loader2Icon className={styles.spin} aria-hidden="true" /> : <RefreshCwIcon aria-hidden="true" />}
        {t("刷新", "Refresh")}
      </button>
    </header>

    <div className={styles.filters} role="search">
      <label><span>{t("状态", "State")}</span><select value={state} onChange={event => updateParams({ state: event.target.value, pr: null })}>
        {STATES.map(value => <option key={value} value={value}>{stateOptionLabel(value, t)}</option>)}
      </select></label>
      <label><span>{t("参与方式", "Involvement")}</span><select value={involvement} onChange={event => updateParams({ involvement: event.target.value, pr: null })}>
        {INVOLVEMENTS.map(value => <option key={value} value={value}>{involvementOptionLabel(value, t)}</option>)}
      </select></label>
      <label className={styles.searchField}><span>{t("搜索", "Search")}</span><input type="search" value={searchDraft} placeholder={t("标题、仓库或编号", "Title, repository or number")} onChange={event => setSearchDraft(event.target.value)} /></label>
      {load.data?.viewer && <span className={styles.viewer}>{t("GitHub 身份", "GitHub identity")}: {load.data.viewer}</span>}
    </div>

    {loadErrorNotice(listError, t, () => setVersion(current => current + 1), resolveListError(listError, t), !!load.data)}

    <div className={styles.columns}>
      <section className={styles.listPane} aria-label={t("拉取请求列表", "Pull request list")}>
        {load.loading && !items.length && <p className={styles.muted} role="status">{t("正在读取拉取请求…", "Loading pull requests…")}</p>}
        {load.loading && items.length > 0 && <p className={styles.muted} role="status">{t("正在刷新列表…", "Refreshing the list…")}</p>}
        {!load.loading && !load.error && items.length === 0 && <p className={styles.muted}>{t("没有符合条件的拉取请求。", "No pull requests match these filters.")}</p>}
        {load.data?.truncated && <p className={styles.notice}>{t("列表已截断；请缩小搜索范围以查看更多结果。", "The list is truncated; narrow the search to see more results.")}</p>}
        {load.data?.errors.map(error => <p className={styles.notice} role="status" key={`${error.repository}:${error.message}`}>{error.repository}: {error.message}</p>)}
        <ul className={styles.list}>
          {items.map(item => {
            const key = pullRequestKey(item);
            return <li key={key}>
              <button type="button" className={styles.listItem} aria-pressed={selected ? pullRequestKey(selected) === key : undefined} onClick={() => updateParams({ pr: key })}>
                <span className={styles.listHeading}>
                  <span className={styles.badge} data-tone={item.state}>{stateLabel(item.state, item.draft, t)}</span>
                  <strong>{item.title}</strong>
                </span>
                <span className={styles.muted}>{item.repository.owner}/{item.repository.name} #{item.number} · {stateLabel(item.state, item.draft, t)}</span>
                <span className={styles.listMeta}>
                  <span data-tone={item.checksState}>{checksLabel(item.checksState, t)}</span>
                  <span>{item.author?.login ?? t("未知作者", "Unknown author")}</span>
                  {(item.additions > 0 || item.deletions > 0) && <span>+{item.additions} / −{item.deletions}</span>}
                  {item.stale && <span className={styles.stale}>{t("过期快照", "Stale snapshot")}</span>}
                </span>
                <span className={styles.muted}>{relativeFreshness(item.observedAt, item.stale, t)}</span>
              </button>
            </li>;
          })}
        </ul>
      </section>

      <aside className={styles.detailPane} data-empty={selected ? undefined : "true"}>
        {selected
          ? <PullRequestDetailPane
            key={pullRequestKey(selected)}
            reference={selected}
            refreshToken={version}
            onBack={() => updateParams({ pr: null })}
            onMutated={() => setVersion(current => current + 1)}
          />
          : <div className={styles.placeholder}>
            <GitPullRequestIcon aria-hidden="true" />
            <p>{t("选择一个拉取请求查看详情。", "Select a pull request to see details.")}</p>
          </div>}
      </aside>
    </div>
  </div>;
}

function resolveListError(failure: PullRequestFailure | undefined, t: AgentText): string | undefined {
  if (!failure) return undefined;
  if (isAccessDenied(failure)) return t("没有读取拉取请求的权限。请确认 Agent 登录与 GitHub 授权。", "You cannot read pull requests. Check the Agent session and GitHub authorization.");
  if (isRateLimited(failure)) return t("GitHub 请求已达速率限制，请稍后再试。", "GitHub rate limit reached. Try again later.");
  if (isMissingEndpoint(failure)) return t("此服务器尚未提供拉取请求接口。", "This server does not provide the pull request API yet.");
  return failure.message;
}

function loadErrorNotice(failure: PullRequestFailure | undefined, t: AgentText, retry: () => void, message: string | undefined, hasData: boolean) {
  if (!failure) return null;
  return <div className={styles.noticeError} role="alert">
    {message}
    {hasData && <small>{t("下方保留的是上一次成功读取的列表，不是实时结果。", "The list below is from the last successful read, not live.")}</small>}
    {failure.message && failure.message !== message && <small>{failure.message}</small>}
    {failure.status === 429 && failure.code && <small>{failure.code}</small>}
    <button type="button" className={styles.button} onClick={retry}>{t("重试读取", "Retry read")}</button>
  </div>;
}
