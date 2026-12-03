import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { AgentPanelContext } from "./agent-panel-context"
import { agentUrl } from "@/lib/agent-url"
import styles from "./agent-panel.module.css"

const entryKey = (context: AgentPanelContext) => `pm-v3:agent-panel:${JSON.stringify([context.workspaceId, context.projectId ?? null, context.entityId ?? null, context.taskId ?? null])}`

type AgentMessage =
  | { type: "agent:exit" }
  | { type: "agent:thread"; threadId?: unknown }
  | { type: "agent:height"; height?: unknown }
  | { type: "agent:expand"; search?: unknown }

/** PM only supplies context and receives the closed thread/exit protocol. */
export function AgentPanel({ context, threadId, onThreadId, onClose, open }: {
  context: AgentPanelContext
  threadId: string | null
  onThreadId: (id: string | null) => void
  onClose: () => void
  open: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const params = useMemo(() => {
    const next = new URLSearchParams({ workspace: context.workspaceId, panel: "1" })
    if (context.projectId) next.set("project", context.projectId)
    if (context.taskId) next.set("task", context.taskId)
    if (context.entityId) next.set("entity", context.entityId)
    next.set("returnTo", context.returnTo ?? `${window.location.pathname}${window.location.search}${window.location.hash}`)
    try { const thread = threadId || sessionStorage.getItem(entryKey(context)); if (thread) next.set("thread", thread) } catch { if (threadId) next.set("thread", threadId) }
    return next
  }, [context, threadId])
  const src = agentUrl("/workspace", Object.fromEntries(params))

  const onThreadChange = useCallback((id: string | null) => {
    onThreadId(id)
    try { if (id) sessionStorage.setItem(entryKey(context), id); else sessionStorage.removeItem(entryKey(context)) } catch { /* The mounted Chat still retains its selection. */ }
  }, [context, onThreadId])

  useEffect(() => {
    if (!open) return
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
      const message = event.data as AgentMessage | null
      if (!message || typeof message !== "object" || typeof message.type !== "string") return
      if (message.type === "agent:exit") onClose()
      else if (message.type === "agent:thread" && typeof message.threadId === "string") onThreadChange(message.threadId)
      else if (message.type === "agent:height" && typeof message.height === "number" && Number.isFinite(message.height)) setHeight(Math.max(0, message.height))
      else if (message.type === "agent:expand" && typeof message.search === "string" && message.search.length <= 8192) {
        try { onThreadChange(new URLSearchParams(message.search).get("thread")) } catch { /* ignore malformed parent handoff */ }
        window.location.assign(`/agent/workspace?${message.search}`)
        onClose()
      }
    }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [onClose, onThreadChange, open])

  return <aside className={styles.panel} hidden={!open} aria-label="Agent 助手面板" style={height ? { flexBasis: height, height } : undefined}>
    {context.hasDraft && <div className={styles.context}>PM 中未保存的草稿不会自动发送或覆盖。</div>}
    {open && <iframe
      ref={frame}
      src={src}
      title="Agent 对话"
      sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
      style={{ width: "100%", height: "100%", border: 0, background: "transparent" }}
    />}
  </aside>
}
