import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Download, RefreshCw } from "lucide-react";
import type { AgentDiagnostics } from "@agent-workspace/contracts/diagnostics";
import { WorkspaceClientError } from "@agent-workspace/client-runtime";
import { Button } from "@pm/ui/base/button";
import { useI18n } from "@pm/ui/lib/i18n-provider";
import { useAgentText, type AgentText } from "../i18n";
import { workspaceClient } from "../network";
import { SettingsNotice, SettingsSection } from "./settings-layout";
import "./diagnostics-storage-pages.css";

/** Read-only diagnostics. Nothing here probes providers, opens stores, or writes settings. */

type Failure = { kind: "auth" | "http" | "invalid" | "network"; status?: number };
type Tone = "ok" | "warn" | "bad" | "muted";
type Label = readonly [zh: string, en: string];
class InvalidReport extends Error {}

const STATUS_LABELS: Readonly<Record<string, Label>> = {
  ok: ["可用", "Available"],
  unavailable: ["不可用", "Unavailable"],
  unknown: ["未知", "Unknown"],
};
const INTEGRITY_LABELS: Readonly<Record<string, Label>> = {
  ok: ["正常", "OK"],
  failed: ["失败", "Failed"],
  "not-checked": ["未检查", "Not checked"],
};
const AUTH_LABELS: Readonly<Record<string, Label>> = {
  authenticated: ["已认证", "Authenticated"],
  unauthenticated: ["未认证", "Not authenticated"],
  "not-installed": ["未安装", "Not installed"],
  unknown: ["未知", "Unknown"],
};
const AUTH_TONES: Readonly<Record<string, Tone>> = {
  authenticated: "ok",
  unauthenticated: "warn",
  "not-installed": "warn",
  unknown: "muted",
};
const CONNECTION_LABELS: Readonly<Record<string, Label>> = {
  ok: ["正常", "OK"],
  failed: ["失败", "Failed"],
  unknown: ["未知", "Unknown"],
};
const CONNECTION_TONES: Readonly<Record<string, Tone>> = {
  ok: "ok",
  failed: "bad",
  unknown: "muted",
};
const SOURCE_LABELS: Readonly<Record<string, Label>> = {
  chat: ["聊天", "Chat"],
  execution: ["执行", "Execution"],
};
const ERROR_CLASS_LABELS: Readonly<Record<string, Label>> = {
  usage_limit: ["用量限制", "Usage limit"],
  authentication: ["身份认证", "Authentication"],
  cancelled: ["已取消", "Cancelled"],
  unsupported: ["不支持", "Unsupported"],
  provider_error: ["Provider 错误", "Provider error"],
  interrupted: ["已中断", "Interrupted"],
  unknown: ["未知", "Unknown"],
};

const label = (labels: Readonly<Record<string, Label>>, value: string): Label => labels[value] ?? [value, value];

function classify(cause: unknown): Failure {
  if (cause instanceof InvalidReport) return { kind: "invalid" };
  if (cause instanceof WorkspaceClientError) {
    if (cause.status === 401 || cause.status === 403) return { kind: "auth", status: cause.status };
    if (cause.kind === "invalid-response") return { kind: "invalid" };
    return { kind: "http", status: cause.status };
  }
  return { kind: "network" };
}

function failureText(failure: Failure, t: AgentText): string {
  switch (failure.kind) {
    case "auth":
      return t(`没有读取诊断的权限（HTTP ${failure.status ?? "401/403"}）。请重新登录并确认当前工作区授权后重试；页面没有显示任何缓存数据。`,
        `Not authorized to read diagnostics (HTTP ${failure.status ?? "401/403"}). Sign in again and confirm workspace access, then retry. No cached data is shown.`);
    case "invalid":
      return t("服务返回了无法识别的诊断数据，本次结果已丢弃。", "The service returned unrecognized diagnostics; this result was discarded.");
    case "http":
      return t(`诊断接口读取失败（HTTP ${failure.status ?? "未知"}），未显示任何缓存数据。`,
        `Reading diagnostics failed (HTTP ${failure.status ?? "unknown"}); no cached data is shown.`);
    case "network":
      return t("无法连接本地 Agent 服务，未显示任何缓存数据，也没有自动重试。",
        "Could not reach the local Agent service; no cached data is shown and nothing was retried automatically.");
  }
}

function downloadFailureText(failure: Failure, t: AgentText): string {
  switch (failure.kind) {
    case "auth":
      return t(`没有下载诊断报告的权限（HTTP ${failure.status ?? "401/403"}）。请重新登录并确认当前工作区授权后重试。`,
        `Not authorized to download the diagnostics report (HTTP ${failure.status ?? "401/403"}). Sign in again and confirm workspace access, then retry.`);
    case "invalid":
      return t("服务响应不是诊断报告，未保存任何文件。", "The service response was not a diagnostics report; no file was saved.");
    case "http":
      return t(`诊断报告下载失败（HTTP ${failure.status ?? "未知"}），未保存任何文件。`,
        `Downloading the diagnostics report failed (HTTP ${failure.status ?? "unknown"}); no file was saved.`);
    case "network":
      return t("无法连接本地 Agent 服务，未保存任何文件。", "Could not reach the local Agent service; no file was saved.");
  }
}

function formatTime(locale: string, value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString(locale);
}

function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="agent-diagnostics-badge" data-tone={tone}>{children}</span>;
}

export default function DiagnosticsPage() {
  const t = useAgentText();
  const { locale } = useI18n();
  const [data, setData] = useState<AgentDiagnostics>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Failure>();
  const [downloading, setDownloading] = useState(false);
  const [downloadFailure, setDownloadFailure] = useState<Failure>();

  const refresh = useCallback(async () => {
    setLoading(true);
    setFailure(undefined);
    try {
      const report = await workspaceClient.json<AgentDiagnostics>("/api/settings/diagnostics");
      if (!report || report.schemaVersion !== 1) throw new InvalidReport();
      setData(report);
    } catch (cause) {
      // A failed read never keeps an older report on screen as if it were current.
      setData(undefined);
      setFailure(classify(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const download = useCallback(async () => {
    setDownloading(true);
    setDownloadFailure(undefined);
    try {
      const response = await workspaceClient.request("/api/settings/diagnostics/report");
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) throw new InvalidReport();
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "agent-diagnostics.json";
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setDownloadFailure(classify(cause));
    } finally {
      setDownloading(false);
    }
  }, []);

  const generatedAt = data ? formatTime(locale, data.generatedAt) : null;

  return <div className="agent-diagnostics-page">
    <div className="agent-diagnostics-toolbar">
      <p>{data
        ? t(`数据读取于 ${generatedAt ?? "未知时间"}；仅展示服务白名单状态，不含凭据、消息或原始错误。`,
          `Read at ${generatedAt ?? "unknown time"}; only allowlisted service status is shown — no credentials, messages, or raw errors.`)
        : loading ? t("正在读取真实诊断状态…", "Reading live diagnostics…") : t("当前没有可显示的诊断数据。", "No diagnostics are available to show right now.")}</p>
      <div className="agent-diagnostics-actions">
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
          <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
          {t("刷新诊断", "Refresh diagnostics")}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={downloading} onClick={() => void download()}>
          <Download aria-hidden="true" />
          {downloading ? t("正在准备报告…", "Preparing report…") : t("下载诊断报告", "Download report")}
        </Button>
      </div>
    </div>
    {loading && <SettingsNotice kind="loading">{t("正在读取服务状态、运行时与持久化观察…", "Loading service status, runtime, and persisted observations…")}</SettingsNotice>}
    {!loading && failure && <SettingsNotice kind="error" onRetry={() => void refresh()}>{failureText(failure, t)}</SettingsNotice>}
    {downloadFailure && <SettingsNotice kind="error">
      <p>{downloadFailureText(downloadFailure, t)}</p>
      <Button type="button" variant="outline" size="sm" disabled={downloading} onClick={() => void download()}>
        <Download aria-hidden="true" />{t("重试下载", "Retry download")}
      </Button>
    </SettingsNotice>}

    {data && <>
      <SettingsSection title={t("服务状态", "Service status")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("HTTP 服务", "HTTP service")}</dt><dd><Badge tone="ok">{t("正在响应", "Responding")}</Badge></dd></div>
          <div><dt>{t("持久化存储", "Durable store")}</dt><dd><Badge tone={data.service.durableStore === "ok" ? "ok" : data.service.durableStore === "unavailable" ? "warn" : "muted"}>{t(...label(STATUS_LABELS, data.service.durableStore))}</Badge></dd></div>
          <div><dt>{t("存储所有权", "Store ownership")}</dt><dd>{data.service.ownsStore ? t("由本进程独占持有", "Held exclusively by this process") : t("未由本进程持有", "Not held by this process")}</dd></div>
          <div><dt>{t("完整性检查", "Integrity check")}</dt><dd><Badge tone={data.service.integrity === "ok" ? "ok" : data.service.integrity === "failed" ? "bad" : "muted"}>{t(...label(INTEGRITY_LABELS, data.service.integrity))}</Badge></dd></div>
          <div><dt>{t("会话 / 历史 / 消息", "Threads / histories / messages")}</dt><dd>{data.service.threads ?? "—"} / {data.service.histories ?? "—"} / {data.service.messages ?? "—"}</dd></div>
        </dl>
        <p className="agent-diagnostics-note">{t("计数来自当前连接的只读查询；— 表示存储未初始化或本次无法读取，不代表为零。",
          "Counts come from read-only queries on the current connection; — means the store is uninitialized or unreadable, not zero.")}</p>
      </SettingsSection>

      <SettingsSection title={t("运行时", "Runtime")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("应用版本", "Application version")}</dt><dd>{data.runtime.applicationVersion ?? t("未知", "Unknown")} <code>{data.runtime.versionSource}</code></dd></div>
          <div><dt>Node.js</dt><dd><code>{data.runtime.nodeVersion}</code></dd></div>
          <div><dt>{t("平台 / 架构", "Platform / architecture")}</dt><dd><code>{data.runtime.platform} / {data.runtime.architecture}</code></dd></div>
        </dl>
      </SettingsSection>

      <SettingsSection title={t("Provider 观察", "Provider observations")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("配置读取", "Configuration read")}</dt><dd><Badge tone={data.providers.configuration === "ok" ? "ok" : data.providers.configuration === "unavailable" ? "warn" : "muted"}>{t(...label(STATUS_LABELS, data.providers.configuration))}</Badge></dd></div>
          <div><dt>{t("实例总数 / 原生 / 未启用", "Instances / native / inactive")}</dt><dd>{data.providers.total} / {data.providers.native} / {data.providers.inactive}</dd></div>
        </dl>
        <p className="agent-diagnostics-note">{t("这些是已持久化的观察值，不是网络或登录探测；未启用或驱动不支持的实例仅计数，不探测。",
          "These are persisted observations, not network or login probes; disabled or unsupported drivers are only counted, never probed.")}</p>
        {data.providers.observations.length === 0
          ? <p className="agent-diagnostics-empty">{t("没有可显示的 Provider 观察（配置不可用或尚未配置实例）。",
            "No provider observations to show (configuration unavailable or no instances configured).")}</p>
          : <div className="agent-diagnostics-table-wrap">
            <table className="agent-diagnostics-table" aria-label={t("Provider 观察列表", "Provider observations")}>
              <thead><tr>
                <th scope="col">#</th>
                <th scope="col">{t("驱动", "Driver")}</th>
                <th scope="col">{t("启用", "Enabled")}</th>
                <th scope="col">{t("认证", "Authentication")}</th>
                <th scope="col">{t("连接", "Connection")}</th>
                <th scope="col">{t("检查时间", "Checked at")}</th>
              </tr></thead>
              <tbody>
                {data.providers.observations.map((observation) => <tr key={observation.index}>
                  <td>{observation.index}</td>
                  <td><code>{observation.driver}</code></td>
                  <td><Badge tone={observation.enabled ? "ok" : "muted"}>{observation.enabled ? t("已启用", "Enabled") : t("未启用", "Disabled")}</Badge></td>
                  <td><Badge tone={AUTH_TONES[observation.authentication] ?? "muted"}>{t(...label(AUTH_LABELS, observation.authentication))}</Badge></td>
                  <td><Badge tone={CONNECTION_TONES[observation.connection] ?? "muted"}>{t(...label(CONNECTION_LABELS, observation.connection))}</Badge></td>
                  <td>{formatTime(locale, observation.checkedAt) ?? t("未记录", "Not recorded")}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}
      </SettingsSection>

      <SettingsSection title={t("近期失败", "Recent failures")} scope="service">
        {!data.recentFailures.available
          ? <p className="agent-diagnostics-empty">{t("失败记录不可用：持久化存储未初始化或读取失败，不能据此认为没有失败。",
            "Failure history is unavailable: the durable store is uninitialized or unreadable, so this does not mean there were no failures.")}</p>
          : data.recentFailures.items.length === 0
            ? <p className="agent-diagnostics-empty">{t("没有已记录的近期失败。", "No recent failures are recorded.")}</p>
            : <ul className="agent-diagnostics-rows">
              {data.recentFailures.items.map((item, index) => <li key={`${item.source}-${item.endedAt ?? "unknown"}-${index}`}>
                <div className="agent-diagnostics-row-meta">
                  <Badge tone={item.status === "failed" ? "bad" : "warn"}>{item.status === "failed" ? t("失败", "Failed") : t("已中断", "Interrupted")}</Badge>
                  <span>{t(...label(SOURCE_LABELS, item.source))}</span>
                  <span>{t(...label(ERROR_CLASS_LABELS, item.errorClass))}</span>
                  <span>{formatTime(locale, item.endedAt) ?? t("时间不可用", "Time unavailable")}</span>
                </div>
              </li>)}
            </ul>}
        <p className="agent-diagnostics-note">{t("仅列出已持久化的失败分类，最多 10 条；不含提示词、错误原文或请求内容。",
          "Only persisted failure categories are listed (up to 10); prompts, raw errors, and request contents are excluded.")}</p>
      </SettingsSection>

      <SettingsSection title={t("隐私与排除项", "Privacy and exclusions")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("报告内容", "Report contents")}</dt><dd><code>{data.privacy.reportContains}</code></dd></div>
          <div><dt>{t("Provider 执行验证", "Provider execution verified")}</dt><dd><Badge tone="warn">{t("未验证", "Not verified")}</Badge></dd></div>
        </dl>
        <p className="agent-diagnostics-note">{t("本页与下载的报告只含状态白名单，不是备份；页面不会探测账号、网络、凭据或 Provider 执行。",
          "This page and the downloaded report contain allowlisted status only and are not a backup; the page never probes accounts, networks, credentials, or provider execution.")}</p>
        <ul className="agent-diagnostics-bullets">{data.privacy.excludes.map((item) => <li key={item}>{item}</li>)}</ul>
      </SettingsSection>
    </>}
  </div>;
}
