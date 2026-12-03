import type { AgentText } from "../i18n";
import { formatChatTimestamp, type ChatTimestampFormat } from "./timestamp-format.ts";

/** Structural subset of RemoteThread; the card never assumes fields a saved snapshot lacks. */
export type ThreadChipCardThread = {
  title?: string | null;
  updatedAt?: string | null;
  messageCount?: number | null;
  executionEnvironment?: {
    agentWorkspaceName?: string | null;
    executionPath?: string | null;
  } | null;
  settings?: {
    providerInstanceId?: string | null;
    model?: string | null;
  } | null;
};

export type ThreadChipCardRow = {
  key: "scope" | "path" | "provider" | "model" | "updated" | "messages";
  label: string;
  value: string;
  mono: boolean;
};

export type ThreadChipCardState = "loading" | "unavailable" | "ready";
export type ThreadChipCardDetails = { rows: ThreadChipCardRow[]; status?: string };

const PREVIEW_CHARACTERS = 320;

function present(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Invalid or absent timestamps stay blank instead of showing "Invalid Date". */
export function formatThreadUpdatedAt(value: string | null | undefined, format: ChatTimestampFormat = "locale"): string | undefined {
  return formatChatTimestamp(value, format);
}

/** Bounded preview keeps the saved snapshot readable without letting it fill the card. */
export function truncateThreadPreview(text: string, maxCharacters = PREVIEW_CHARACTERS): { text: string; truncated: boolean } {
  const characters = Array.from(text ?? "");
  if (maxCharacters <= 0) return { text: "", truncated: characters.length > 0 };
  if (characters.length <= maxCharacters) return { text: characters.join(""), truncated: false };
  return { text: `${characters.slice(0, maxCharacters).join("")}…`, truncated: true };
}

/** Only fields the thread actually reports become rows; nothing is inferred or backfilled. */
export function threadChipCardRows(thread: ThreadChipCardThread | undefined, t: AgentText, format: ChatTimestampFormat = "locale"): ThreadChipCardRow[] {
  if (!thread) return [];
  const rows: ThreadChipCardRow[] = [];
  const scope = present(thread.executionEnvironment?.agentWorkspaceName);
  if (scope) rows.push({ key: "scope", label: t("工作区", "Workspace"), value: scope, mono: false });
  const path = present(thread.executionEnvironment?.executionPath);
  if (path) rows.push({ key: "path", label: t("执行路径", "Execution path"), value: path, mono: true });
  const provider = present(thread.settings?.providerInstanceId);
  if (provider) rows.push({ key: "provider", label: t("提供方实例", "Provider instance"), value: provider, mono: true });
  const model = present(thread.settings?.model);
  if (model) rows.push({ key: "model", label: t("模型", "Model"), value: model, mono: true });
  const updated = formatThreadUpdatedAt(thread.updatedAt, format);
  if (updated) rows.push({ key: "updated", label: t("更新时间", "Updated"), value: updated, mono: false });
  if (typeof thread.messageCount === "number" && Number.isFinite(thread.messageCount) && thread.messageCount >= 0)
    rows.push({ key: "messages", label: t("消息数", "Messages"), value: String(thread.messageCount), mono: false });
  return rows;
}

/** Failure is an honest card state; the caller still renders the saved snapshot. */
export function threadChipCardDetails(thread: ThreadChipCardThread | undefined, state: ThreadChipCardState, t: AgentText, format: ChatTimestampFormat = "locale"): ThreadChipCardDetails {
  if (state === "loading") return { rows: [], status: t("正在加载会话详情…", "Loading session details…") };
  if (state === "unavailable" || !thread) return { rows: [], status: t("会话详情不可用；以下显示已保存的快照。", "Session details are unavailable; the saved snapshot is shown below.") };
  return { rows: threadChipCardRows(thread, t, format) };
}
