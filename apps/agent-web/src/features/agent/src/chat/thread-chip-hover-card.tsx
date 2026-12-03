import { useEffect, useState, type ReactNode } from "react";
import { MessagesSquareIcon } from "lucide-react";
import type { RemoteThread } from "@agent-workspace/contracts/chat";
import { workspaceClient } from "../network";
import { useAgentText } from "../i18n";
import { useChatBrowserPreferences } from "../settings/browser-preferences";
import { ContextChip, ContextChipLabel } from "./context-chip";
import { HoverCardAnchor } from "./session-hover-card";
import { threadChipCardDetails, truncateThreadPreview } from "./thread-chip-hover-card-model";

type ThreadChipHoverCardProps = {
  threadId: string;
  /** Accepted label; also the honest title fallback when the thread cannot be read. */
  title: string;
  snapshot: string;
  error?: string;
  children: ReactNode;
};

export function ThreadChipHoverCard({ threadId, title, snapshot, error, children }: ThreadChipHoverCardProps) {
  const t = useAgentText();
  const { preferences } = useChatBrowserPreferences();
  const [open, setOpen] = useState(false);
  const [thread, setThread] = useState<RemoteThread>();
  const [failure, setFailure] = useState(false);
  // Thread metadata is currently-authorized content: each open re-reads it and
  // nothing survives the close, so revocation cannot be masked by stale data.
  useEffect(() => {
    setThread(undefined);
    setFailure(false);
    if (!open) return;
    const controller = new AbortController();
    void workspaceClient.json<{ thread: RemoteThread }>(`/api/chat/threads/${encodeURIComponent(threadId)}`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setThread(result.thread);
      }, () => {
        if (controller.signal.aborted) return;
        setFailure(true);
        setThread(undefined);
      });
    return () => controller.abort();
  }, [open, threadId]);
  const state = failure ? "unavailable" : thread ? "ready" : "loading";
  const details = threadChipCardDetails(thread, state, t, preferences.timestampFormat);
  const preview = truncateThreadPreview(snapshot);
  const card = <>
    <strong className="break-words">{thread?.title?.trim() || title}</strong>
    {details.status && <span>{details.status}</span>}
    {details.rows.map(row => <span key={row.key} className="grid grid-cols-[auto_1fr] gap-x-2">
      <span className="whitespace-nowrap">{row.label}</span>
      <span className={row.mono ? "font-mono" : undefined}>{row.value}</span>
    </span>)}
    <span data-thread-chip-snapshot className="mt-1 max-h-40 overflow-hidden whitespace-pre-wrap border-t border-border/60 pt-1">
      {preview.text || t("保存的快照为空。", "The saved snapshot is empty.")}
    </span>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </>;
  return <HoverCardAnchor content={card} onOpenChange={setOpen} element="span" className="inline-flex max-w-full min-w-0 align-baseline" surfaceWidth={340} surfaceHeight={300}>{children}</HoverCardAnchor>;
}

/** The chip keeps its existing click-to-open behavior; the card only adds hover/focus context. */
export function ThreadContextChip({ threadId, title, snapshot, error, label, onClick }: Omit<ThreadChipHoverCardProps, "children"> & { label: string; onClick: () => void }) {
  const t = useAgentText();
  return <ThreadChipHoverCard threadId={threadId} title={title} snapshot={snapshot} error={error}>
    <ContextChip kind="thread" render={<button type="button" />} aria-label={t(`会话，${title}`, `Thread, ${title}`)} onClick={onClick}>
      <MessagesSquareIcon /><ContextChipLabel>{label}</ContextChipLabel>
    </ContextChip>
  </ThreadChipHoverCard>;
}
