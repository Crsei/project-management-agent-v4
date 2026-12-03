import type { ReactElement, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@pm/ui/radix/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@pm/ui/radix/context-menu";
import { MoreHorizontalIcon } from "lucide-react";
import type { RemoteThread } from "@agent-workspace/contracts/chat";
import type { GitStatusResponse } from "@agent-workspace/contracts/inspector";
import { workspaceClient } from "../network";
import { useAgentText, type AgentText } from "../i18n";
import { inspectUrl } from "../workspace/inspector/api";
import { getChatBrowserPreferences } from "../settings/browser-preferences";

type SidebarAction = "pin" | "unpin" | "settle" | "unsettle" | "snooze" | "wake" | "auto-settle" | "mark-unread" | "visit";
type MenuProps = {
  children: (ellipsis: ReactNode) => ReactElement;
  thread: RemoteThread;
  title: string;
  path?: string | null;
  disabled: boolean;
  running: boolean;
  filtered: boolean;
  onSidebar: (action: SidebarAction, options?: { snoozedUntil?: string; enabled?: boolean }) => void;
  onRename: () => void;
  onRegenerate: () => void;
  onCustomSnooze: () => void;
  onFilter: () => void;
  onSettings: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onError: (message: string) => void;
};

function presets(now: Date, t: AgentText) {
  const hour = 60 * 60 * 1000;
  const evening = new Date(now); evening.setHours(18, 0, 0, 0);
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
  const nextWeek = new Date(now); nextWeek.setDate(nextWeek.getDate() + ((1 - now.getDay() + 7) % 7 || 7)); nextWeek.setHours(9, 0, 0, 0);
  return [
    { label: t("1 小时后", "In 1 hour"), date: new Date(now.getTime() + hour) },
    { label: t("3 小时后", "In 3 hours"), date: new Date(now.getTime() + 3 * hour) },
    ...(evening.getTime() - now.getTime() > hour ? [{ label: t("今晚", "This evening"), date: evening }] : []),
    { label: t("明天", "Tomorrow"), date: tomorrow },
    ...(nextWeek.getTime() !== tomorrow.getTime() ? [{ label: t("下周", "Next week"), date: nextWeek }] : []),
  ];
}

export function SessionMenu(props: MenuProps) {
  const t = useAgentText();
  const [open, setOpen] = useState<"dropdown" | "context">();
  const [target, setTarget] = useState<MenuProps>();
  const [branch, setBranch] = useState<string>();
  const dialogOpening = useRef(false);
  const { thread, title, path, filtered, onSidebar, onRename, onRegenerate, onCustomSnooze, onFilter, onSettings, onArchive, onDelete, onError } = target ?? props;
  const { disabled } = props;
  const running = props.running || props.thread.sidebar.running;
  const sidebar = thread.sidebar;
  const changeOpen = (next: boolean, kind: "dropdown" | "context") => {
    if (next) {
      setTarget(props);
      dialogOpening.current = false;
      setOpen(kind);
    } else {
      setOpen((current) => current === kind ? undefined : current);
    }
  };
  useEffect(() => {
    setBranch(undefined);
    if (!open || !thread.executionSelection?.agentWorkspaceId || !path) return;
    const controller = new AbortController();
    void workspaceClient.json<GitStatusResponse>(inspectUrl("/api/inspector/git", { threadId: thread.remoteId }), { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted && result.repo && result.branch) setBranch(result.branch); })
      .catch(() => {});
    return () => controller.abort();
  }, [open, thread.remoteId, path]);
  const copy = (value: string) => { void (async () => { try { await navigator.clipboard.writeText(value); } catch (error) { onError(error instanceof Error ? error.message : String(error)); } })(); };
  const showDialog = (action: () => void) => { dialogOpening.current = true; action(); };
  const closeAutoFocus = (event: Event) => { if (dialogOpening.current) event.preventDefault(); };
  const renderActions = (kind: "dropdown" | "context") => {
    const Item = kind === "context" ? ContextMenuItem : DropdownMenuItem;
    const Separator = kind === "context" ? ContextMenuSeparator : DropdownMenuSeparator;
    const Sub = kind === "context" ? ContextMenuSub : DropdownMenuSub;
    const SubTrigger = kind === "context" ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
    const SubContent = kind === "context" ? ContextMenuSubContent : DropdownMenuSubContent;
    const item = (label: string, action: () => void, unavailable = false, reason?: string) => <Item className="pm-session-menu-item" disabled={disabled || unavailable} title={reason} onSelect={action}>{label}</Item>;
    const submenu = (label: string, children: ReactNode, unavailable = false) => <Sub><SubTrigger className="pm-session-menu-item pm-session-sub-trigger" disabled={disabled || unavailable}>{label}</SubTrigger><SubContent className="pm-session-menu-popup" sideOffset={3}>{children}</SubContent></Sub>;
    return <>
      {item(sidebar.pinnedAt ? t("取消置顶", "Unpin") : t("置顶", "Pin"), () => {
        const action = sidebar.pinnedAt ? "unpin" : "pin";
        if (action === "unpin" && getChatBrowserPreferences().confirmThreadUnpin
          && !window.confirm(t("取消置顶这个会话？它将回到未置顶的列表。", "Unpin this session? It returns to the unpinned list."))) return;
        onSidebar(action);
      })}
      {item(sidebar.settledAt ? t("取消归置", "Un-settle") : t("归置", "Settle"), () => onSidebar(sidebar.settledAt ? "unsettle" : "settle"))}
      {sidebar.snoozedAt ? item(t("唤醒", "Wake"), () => onSidebar("wake")) : submenu(t("稍后提醒", "Snooze"), <>{presets(new Date(), t).map(({ label, date }) => <Item key={label} className="pm-session-menu-item" disabled={disabled} onSelect={() => onSidebar("snooze", { snoozedUntil: date.toISOString() })}>{label} ({date.toLocaleString()})</Item>)}<Separator className="pm-agent-menu-separator" />{item(t("自定义时间…", "Custom…"), () => showDialog(onCustomSnooze))}</>, !sidebar.canSnooze)}
      <Separator className="pm-agent-menu-separator" />
      {item(t("重命名", "Rename"), () => showDialog(onRename))}
      {item(t("重新生成标题", "Regenerate title"), onRegenerate)}
      {item(t("标为未读", "Mark unread"), () => onSidebar("mark-unread"))}
      {thread.executionSelection?.agentWorkspaceId && item(filtered ? t("显示所有文件夹", "Show all folders") : t("仅显示此文件夹", "Filter by folder"), onFilter)}
      {submenu(t("自动归置", "Auto-settle"), <>{item(`${sidebar.autoSettle ? "✓ " : ""}${t("启用", "Enabled")}`, () => onSidebar("auto-settle", { enabled: true }))}{item(`${!sidebar.autoSettle ? "✓ " : ""}${t("停用", "Disabled")}`, () => onSidebar("auto-settle", { enabled: false }))}</>)}
      <Separator className="pm-agent-menu-separator" />
      {submenu(t("复制", "Copy"), <>{path && item(t("路径", "Path"), () => copy(path))}{branch && item(t("分支", "Branch"), () => copy(branch))}{item(t("会话 ID", "Thread ID"), () => copy(thread.remoteId))}</>)}
      {item(t("重命名文件夹", "Rename folder"), () => showDialog(onSettings), !thread.executionSelection?.agentWorkspaceId)}
      <Separator className="pm-agent-menu-separator" />
      {item(t("归档会话", "Archive"), onArchive, running, running ? t("请先停止生成，再归档会话。", "Stop generation before archiving the session.") : undefined)}
      <Item className="pm-session-menu-item pm-session-menu-danger" disabled={disabled} title={running ? t("删除会先请求停止生成；未确认停止时会保留历史。", "Deleting first requests generation to stop; history is kept until stopping is confirmed.") : undefined} onSelect={() => showDialog(onDelete)}>{t("删除会话", "Delete")}</Item>
    </>;
  };
  const ellipsis = <DropdownMenu open={open === "dropdown"} onOpenChange={(next) => changeOpen(next, "dropdown")}>
    <DropdownMenuTrigger className="pm-agent-session-menu-trigger" aria-label={t(`${props.title}的操作`, `${props.title} actions`)}><MoreHorizontalIcon /></DropdownMenuTrigger>
    <DropdownMenuContent className="pm-session-menu-popup" side="bottom" align="start" sideOffset={6} onCloseAutoFocus={closeAutoFocus}>
      {renderActions("dropdown")}
    </DropdownMenuContent>
  </DropdownMenu>;
  return <ContextMenu open={open === "context"} onOpenChange={(next) => changeOpen(next, "context")}>
    <ContextMenuTrigger asChild>{props.children(ellipsis)}</ContextMenuTrigger>
    <ContextMenuContent className="pm-session-menu-popup" aria-label={t(`${title}的操作`, `${title} actions`)} onCloseAutoFocus={closeAutoFocus}>
      {renderActions("context")}
    </ContextMenuContent>
  </ContextMenu>;
}
