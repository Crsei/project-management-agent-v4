import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import type { AgentStorage } from "@agent-workspace/contracts/diagnostics";
import { WorkspaceClientError } from "@agent-workspace/client-runtime";
import { Button } from "@pm/ui/base/button";
import { useAgentText, type AgentText } from "../i18n";
import { workspaceClient } from "../network";
import { SettingsNotice, SettingsSection } from "./settings-layout";
import "./diagnostics-storage-pages.css";

/** Read-only storage manifest. This page never cleans, deletes, backs up, or restores data. */

type Failure = { kind: "auth" | "http" | "invalid" | "network"; status?: number };
type Label = readonly [zh: string, en: string];
class InvalidStorageManifest extends Error {}

const KIND_LABELS: Readonly<Record<string, Label>> = {
  database: ["数据库", "Database"],
  "provider-config": ["Provider 配置", "Provider config"],
  "provider-credentials": ["Provider 凭据", "Provider credentials"],
  "provider-homes": ["Provider Home", "Provider homes"],
  "maintenance-lock": ["维护锁", "Maintenance lock"],
};
const STATUS_LABELS: Readonly<Record<string, Label>> = {
  present: ["存在", "Present"],
  missing: ["缺失", "Missing"],
  unavailable: ["不可用", "Unavailable"],
};
const OWNER_LABELS: Readonly<Record<string, Label>> = {
  "Agent service": ["本机 Agent 服务", "Local Agent service"],
};

const label = (labels: Readonly<Record<string, Label>>, value: string): Label => labels[value] ?? [value, value];

function classify(cause: unknown): Failure {
  if (cause instanceof InvalidStorageManifest) return { kind: "invalid" };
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
      return t(`没有读取存储清单的权限（HTTP ${failure.status ?? "401/403"}）。请重新登录并确认当前工作区授权后重试；页面没有显示任何缓存数据。`,
        `Not authorized to read the storage manifest (HTTP ${failure.status ?? "401/403"}). Sign in again and confirm workspace access, then retry. No cached data is shown.`);
    case "invalid":
      return t("服务返回了无法识别的存储清单，本次结果已丢弃。", "The service returned an unrecognized storage manifest; this result was discarded.");
    case "http":
      return t(`存储清单读取失败（HTTP ${failure.status ?? "未知"}），未显示任何缓存数据。`,
        `Reading the storage manifest failed (HTTP ${failure.status ?? "unknown"}); no cached data is shown.`);
    case "network":
      return t("无法连接本地 Agent 服务，未显示任何缓存数据，也没有自动重试。",
        "Could not reach the local Agent service; no cached data is shown and nothing was retried automatically.");
  }
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

export default function StoragePage() {
  const t = useAgentText();
  const [data, setData] = useState<AgentStorage>();
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Failure>();

  const refresh = useCallback(async () => {
    setLoading(true);
    setFailure(undefined);
    try {
      const manifest = await workspaceClient.json<AgentStorage>("/api/settings/storage");
      if (!manifest || typeof manifest.dataDirectory !== "string" || !Array.isArray(manifest.entries)) throw new InvalidStorageManifest();
      setData(manifest);
    } catch (cause) {
      // A failed read never keeps an older manifest on screen as if it were current.
      setData(undefined);
      setFailure(classify(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return <div className="agent-diagnostics-page">
    <div className="agent-diagnostics-toolbar">
      <p>{t("只读清单：本页不会清理、删除、备份或恢复任何数据，也不会读取文件内容。",
        "Read-only manifest: this page never cleans, deletes, backs up, or restores data, and never reads file contents.")}</p>
      <div className="agent-diagnostics-actions">
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
          <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
          {t("刷新存储清单", "Refresh storage manifest")}
        </Button>
      </div>
    </div>
    {loading && <SettingsNotice kind="loading">{t("正在读取 Agent 数据目录清单…", "Loading the Agent data directory manifest…")}</SettingsNotice>}
    {!loading && failure && <SettingsNotice kind="error" onRetry={() => void refresh()}>{failureText(failure, t)}</SettingsNotice>}

    {data && <>
      <SettingsSection title={t("数据目录", "Data directory")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("目录", "Directory")}</dt><dd><code className="agent-diagnostics-path">{data.dataDirectory}</code></dd></div>
        </dl>
        <p className="agent-diagnostics-note">{t("路径由服务返回，便于运维核对；本页不提供打开目录、下载、导出或清理操作。",
          "The path is returned by the service for operator checks; this page offers no open, download, export, or cleanup actions.")}</p>
      </SettingsSection>

      <SettingsSection title={t("存储条目", "Storage entries")} scope="service">
        <div className="agent-diagnostics-table-wrap">
          <table className="agent-diagnostics-table" aria-label={t("Agent 存储条目", "Agent storage entries")}>
            <thead><tr>
              <th scope="col">{t("类型", "Type")}</th>
              <th scope="col">{t("路径", "Path")}</th>
              <th scope="col">{t("所有者", "Owner")}</th>
              <th scope="col">{t("状态", "Status")}</th>
              <th scope="col">{t("大小", "Size")}</th>
              <th scope="col">{t("敏感", "Sensitive")}</th>
              <th scope="col">{t("备份策略", "Backup policy")}</th>
            </tr></thead>
            <tbody>
              {data.entries.map((entry) => <tr key={`${entry.kind}:${entry.path}`} data-sensitive={entry.sensitive || undefined}>
                <td>{t(...label(KIND_LABELS, entry.kind))}</td>
                <td><code className="agent-diagnostics-path">{entry.path}</code></td>
                <td>{t(...label(OWNER_LABELS, entry.owner))}</td>
                <td><span className="agent-diagnostics-badge" data-tone={entry.status === "present" ? "ok" : entry.status === "missing" ? "warn" : "bad"}>{t(...label(STATUS_LABELS, entry.status))}</span></td>
                <td>{formatBytes(entry.bytes)}</td>
                <td>{entry.sensitive
                  ? <span className="agent-diagnostics-badge" data-tone="warn"><ShieldAlert aria-hidden="true" />{t("敏感", "Sensitive")}</span>
                  : <span className="agent-diagnostics-badge" data-tone="muted">{t("否", "No")}</span>}</td>
                <td>{entry.backupPolicy}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
        {data.entries.length === 0 && <p className="agent-diagnostics-empty">{t("服务未返回任何存储条目。", "The service returned no storage entries.")}</p>}
        <p className="agent-diagnostics-note">{t("敏感条目标记为“敏感”；其备份策略文本由服务返回，说明离线备份时凭据与环境覆盖的处理方式。",
          "Sensitive entries are marked “Sensitive”; backup policy text is returned by the service and describes offline credential and environment-override handling.")}</p>
      </SettingsSection>

      <SettingsSection title={t("不在此清单内", "Not in this manifest")} scope="service">
        <ul className="agent-diagnostics-bullets">{data.exclusions.map((item) => <li key={item}>{item}</li>)}</ul>
      </SettingsSection>

      <SettingsSection title={t("维护方式", "Maintenance")} scope="service">
        <dl className="agent-diagnostics-facts">
          <div><dt>{t("离线维护", "Offline maintenance")}</dt><dd><span className="agent-diagnostics-badge" data-tone={data.maintenance.offlineOnly ? "warn" : "muted"}>{data.maintenance.offlineOnly ? t("必须停止服务后执行", "Requires the service to be stopped") : t("未声明", "Not declared")}</span></dd></div>
          <div><dt>{t("HTTP 备份", "HTTP backup")}</dt><dd><span className="agent-diagnostics-badge" data-tone={data.maintenance.httpBackupAvailable ? "warn" : "muted"}>{data.maintenance.httpBackupAvailable ? t("可用", "Available") : t("不可用", "Unavailable")}</span></dd></div>
          <div><dt>{t("恢复目标", "Restore target")}</dt><dd><span className="agent-diagnostics-badge" data-tone={data.maintenance.restoreRequiresEmptyTarget ? "warn" : "muted"}>{data.maintenance.restoreRequiresEmptyTarget ? t("必须是独立空目录", "Must be a separate empty directory") : t("未声明", "Not declared")}</span></dd></div>
        </dl>
        <p className="agent-diagnostics-note">{t("以下命令由操作者在服务停止后于本机执行；本页只展示，不运行任何命令，也不提供清理或删除操作。",
          "The commands below are run locally by an operator while the service is stopped; this page only displays them and runs nothing, and offers no cleanup or delete actions.")}</p>
        <ul className="agent-diagnostics-commands">{data.maintenance.commands.map((command) => <li key={command}><code>{command}</code></li>)}</ul>
        {data.maintenance.commands.length === 0 && <p className="agent-diagnostics-empty">{t("服务未返回维护命令。", "The service returned no maintenance commands.")}</p>}
      </SettingsSection>
    </>}
  </div>;
}
