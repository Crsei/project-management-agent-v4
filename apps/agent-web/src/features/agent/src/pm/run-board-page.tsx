import { useEffect, useId, useRef, useState } from "react"
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router-dom"
import { Activity, CircleAlert, CircleHelp, CircleMinus, CirclePause, Clock3, Columns3, FolderPlus, Keyboard, List, ListFilter, MessageSquare, MoreHorizontal, Plus, RefreshCw, Tags, Terminal } from "lucide-react"
import { readSessionClassification, type AgentWorkspace, type RemoteThread, type SessionClassification } from "@agent-workspace/contracts/chat"
import type { ProviderInstance } from "@agent-workspace/contracts/provider"
import { getProviderInstanceDisplayName, getProviderModelShortName } from "@agent-workspace/client-runtime"
import { Board } from "@/components/blocks/work-items-board-base"
import { FilterCard } from "@/components/blocks/filter-card"
import { FilterToolbar } from "@/components/blocks/filter-toolbar"
import { Button } from "@pm/ui/radix/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@pm/ui/radix/dialog"
import { Input } from "@pm/ui/radix/input"
import { Popover, PopoverContent, PopoverTrigger } from "@pm/ui/radix/popover"
import { RadixSelect } from "@pm/ui/radix/radix-select"
import { Segmented, SegmentedItem } from "@pm/ui/radix/segmented"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@pm/ui/radix/tooltip"
import type { FilterCondition, FilterField } from "@/lib/filter-model"
import type { GroupSnapshot } from "@/lib/grouped-items-model"
import { useI18n } from "@pm/ui/lib/i18n-provider"
import { AgentRunCard } from "@/views/agent-run-card"
import { PmPage } from "@/views/presentation-page"
import workItemStyles from "@/components/blocks/work-items.module.css"
import boardStyles from "@/views/boards-views.module.css"
import common from "@/views/agent-run-board.module.css"
import { useAgentText, type AgentText } from "../i18n"
import { Assistant } from "../assistant"
import { workspaceClient } from "../network"
import { ProviderGlyph } from "../settings/provider-card"
import { RunExecutionDock, useKeepRunCardVisible } from "./run-execution-dock"
import { TerminalDrawer } from "./terminal-drawer"
import { RunBoardTerminal } from "./run-board-terminal"
import { verifiedSessionTerminalTarget } from "./execution-terminal-selection"
import { OpenFolderDialog } from "./execution-workspace"
import { useRunBoard, useRunBoardAccessError, useRunBoardExecution, useRunBoardHistory } from "./run-board-data"
import { readRunBoardSelection, compactRunTimestamp, isRunBoardFolderScopeValid, matchesRunBoardFilters, nextRunBoardKeyboardTarget, readRunBoardFolderScope, runBoardActivity, runBoardFilterValues, runBoardGenerationFacts, runBoardTerminalWorkspace, updateRunBoardSelection, writeRunBoardFolderScope, type RunBoardActivity, type RunBoardSelection } from "./run-board-model"
import { runBoardChatHref, safeRunBoardReturn } from "./run-board-navigation"
import { useRunBoardConversationHost } from "./run-board-conversation"
import { RunBoardActionsDialog } from "./run-board-actions"
import styles from "./run-board-page.module.css"
import BusinessRunsPage from "../collaboration/runs-page"

type Row = {
  thread: RemoteThread
  activity: RunBoardActivity
  title: string
  folderId: string
  folder: string
  path: string | null
  branch: string | null
  providerId: string
  provider: string
  providerDriver: ProviderInstance["driver"] | null
  providerAccentColor: string | undefined
  providerRegistryIconUrl: string | undefined
  classification: SessionClassification
  model: string
}
type StopAction = { generationId: string; status: "pending" | "requested" | "uncertain"; snapshot: RemoteThread[]; recheck: boolean }
type ClassificationDraft = { creator: string; waitingFor: string; stage: string; tags: string; topics: string }
const emptyClassificationDraft: ClassificationDraft = { creator: "", waitingFor: "", stage: "", tags: "", topics: "" }
const columns = ["queued", "running", "waiting", "idle", "unknown"] as const
const runStatusIcons = { queued: Clock3, running: Activity, waiting: CirclePause, attention: CircleAlert, idle: CircleMinus, unknown: CircleHelp } as const

function columnLabel(column: RunBoardActivity["column"], t: AgentText): string {
  const labels = { queued: t("排队", "Queued"), running: t("运行中", "Running"), waiting: t("等待处理", "Needs input"), attention: t("等待处理", "Needs input"), idle: t("已完成", "Completed"), unknown: t("未知状态", "Unknown status") }
  return labels[column]
}

function emptyColumnLabel(column: RunBoardActivity["column"], t: AgentText): string {
  switch (column) {
    case "queued": return t("没有正在排队的任务", "No queued sessions")
    case "running": return t("没有正在运行中的任务", "No running sessions")
    case "waiting": return t("没有正在等待处理的任务", "No sessions waiting for input")
    case "attention": return t("没有正在等待处理的任务", "No sessions waiting for input")
    case "idle": return t("没有已完成的任务", "No completed sessions")
    default: return t("没有状态未知的任务", "No sessions with unknown status")
  }
}

function activityLabel(activity: RunBoardActivity, t: AgentText): string {
  switch (activity.status) {
    case "queued": return t("生成已排队", "Generation queued")
    case "running": return t("Agent 正在运行", "Agent is running")
    case "waiting_approval": return t("等待审批 · 请在 Chat 中处理", "Awaiting approval · respond in Chat")
    case "waiting_input": return t("等待回答 · 请在 Chat 中处理", "Awaiting input · respond in Chat")
    case "failed": return t("生成失败 · 请在 Chat 中核对", "Generation failed · review in Chat")
    case "cancelled": return t("生成已取消 · 不代表业务任务完成", "Generation cancelled · not task completion")
    case "interrupted": return t("生成已中断 · 请在 Chat 中核对", "Generation interrupted · review in Chat")
    case "idle": return activity.generationId
      ? t("最近一代生成已结束 · 非业务完成", "Recent generation ended · not task completion")
      : t("尚未开始生成", "No generation started")
    default: return t("状态不兼容 · 无法安全停止", "Incompatible status · stop unavailable")
  }
}

function rowForThread(thread: RemoteThread, workspaces: AgentWorkspace[], providers: ProviderInstance[], t: AgentText): Row {
  const environment = thread.executionEnvironment
  const workspaceId = environment ? environment.agentWorkspaceId : thread.executionSelection?.agentWorkspaceId
  const workspace = workspaceId ? workspaces.find(item => item.id === workspaceId) : undefined
  const providerId = thread.settings?.providerInstanceId || ""
  const provider = providers.find(item => item.instanceId === providerId)
  const modelId = thread.settings?.model || ""
  const model = provider?.models.find(item => item.id === modelId || item.aliases?.includes(modelId))
  const classification = readSessionClassification(thread.custom)
  return {
    thread,
    activity: runBoardActivity(thread),
    title: thread.title?.trim() || t("未命名会话", "Untitled session"),
    folderId: workspaceId === null ? "chat-only" : workspaceId === undefined ? "unknown-folder" : `folder:${workspaceId}`,
    folder: environment?.agentWorkspaceName || workspace?.name || (workspaceId ? workspaceId : workspaceId === null ? t("仅对话", "Chat only") : t("文件夹信息未知", "Folder unknown")),
    path: environment?.sourcePath || workspace?.path || null,
    branch: environment?.worktree?.branch || null,
    providerId,
    provider: provider ? getProviderInstanceDisplayName(provider) : providerId || t("Provider 未设置", "Provider not set"),
    providerDriver: provider?.driver ?? null,
    providerAccentColor: provider?.accentColor,
    providerRegistryIconUrl: provider?.registryIconUrl,
    classification: { ...classification, creator: classification.creator ?? "Local operator" },
    model: model && provider ? getProviderModelShortName(provider.driver, model) || model.label : modelId || t("模型未设置", "Model not set"),
  }
}

export default function RunBoardPage() {
  const [params] = useSearchParams()
  const t = useAgentText()
  const accessError = useRunBoardAccessError()
  if (accessError) return (
    <main className="space-y-4 p-6">
      <p role="alert">{accessError}</p>
      <Button onClick={() => window.location.reload()}>{t("重新核验 Agent 访问", "Recheck Agent access")}</Button>
    </main>
  )
  return <Assistant runBoard={params.get("view") === "business" ? <BusinessRunsPage /> : <SessionRunBoardPage />} />
}

function SessionRunBoardPage() {
  const t = useAgentText()
  const { locale } = useI18n()
  const board = useRunBoard()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const { query: urlQuery, folder, provider, selectedId } = readRunBoardSelection(params)
  const [query, setQuery] = useState(urlQuery)
  const queryRef = useRef(urlQuery)
  const queryNavigationId = useId()
  const navigationType = useNavigationType()
  useEffect(() => {
    // A router transition must not replace urgent input with an older own URL.
    if (navigationType !== "POP" && location.state?.sessionRunsQueryId === queryNavigationId) return
    queryRef.current = urlQuery
    setQuery(urlQuery)
  }, [location.key, location.state, navigationType, queryNavigationId, urlQuery])
  const updateSelection = (patch: Partial<RunBoardSelection>, replace = false) => {
    const nextQuery = patch.query ?? queryRef.current
    if (patch.query !== undefined) {
      queryRef.current = nextQuery
      setQuery(nextQuery)
    }
    setParams(previous => updateRunBoardSelection(previous, { ...patch, query: nextQuery }), {
      replace,
      state: { ...(location.state && typeof location.state === "object" ? location.state : {}), sessionRunsQueryId: queryNavigationId },
    })
  }
  const updateSelectionRef = useRef(updateSelection)
  updateSelectionRef.current = updateSelection
  const rememberedScope = useRef(readRunBoardFolderScope())
  const initialScopePending = useRef(!params.has("folder") && rememberedScope.current !== "")
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<number | undefined>(undefined)
  const showNotice = (value: string) => {
    setNotice(value)
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2_600)
  }
  useEffect(() => () => { if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current) }, [])
  useEffect(() => {
    if (!initialScopePending.current) return
    initialScopePending.current = false
    updateSelectionRef.current({ folder: rememberedScope.current }, true)
  }, [])
  const returnLocation = query === urlQuery ? `${location.pathname}${location.search}`
    : `${location.pathname}?${updateRunBoardSelection(params, { query })}`
  const returnTo = safeRunBoardReturn(returnLocation)
    || safeRunBoardReturn(`/agent/runs?${updateRunBoardSelection(new URLSearchParams(), { query, folder, provider, selectedId })}`)
    || "/agent/runs?view=sessions"
  const [newSessionOpen, setNewSessionOpen] = useState(false)
  const [newFolder, setNewFolder] = useState("")
  const [openedWorkspace, setOpenedWorkspace] = useState<AgentWorkspace | null>(null)
  const [openingFolder, setOpeningFolder] = useState(false)
  const [actionsFor, setActionsFor] = useState<string | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [classificationFilters, setClassificationFilters] = useState<FilterCondition[]>([])
  const [classificationOpen, setClassificationOpen] = useState(false)
  const [classificationDraft, setClassificationDraft] = useState<ClassificationDraft>(emptyClassificationDraft)
  const [classificationSaving, setClassificationSaving] = useState(false)
  const [classificationError, setClassificationError] = useState<string | null>(null)
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [layout, setLayout] = useState<"board" | "list">(() => {
    try {
      const stored = localStorage.getItem("pm-v4:run-board-layout")
      if (stored === "board" || stored === "list") return stored
    } catch { /* Layout memory is optional. */ }
    return typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches ? "list" : "board"
  })
  const [terminalHeight, setTerminalHeight] = useState(() => {
    try {
      const value = Number(localStorage.getItem("pm-v4:run-board-terminal-height"))
      return Number.isFinite(value) && value >= 300 ? Math.min(720, value) : 340
    } catch { return 340 }
  })
  const [stopActions, setStopActions] = useState<Record<string, StopAction>>({})
  const opener = useRef<HTMLButtonElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  const boardElement = useRef<HTMLDivElement | null>(null)
  const rows = board.threads.filter(thread => thread.status === "regular").map(thread => rowForThread(thread, board.workspaces, board.providers, t))
  const selected = rows.find(row => row.thread.remoteId === selectedId)
  const setConversationHost = useRunBoardConversationHost()
  const history = useRunBoardHistory(selected?.thread.remoteId ?? null)
  const execution = useRunBoardExecution(selected?.thread.executionSelection?.agentWorkspaceId ? selected.thread.remoteId : null, selected?.thread.revision)
  const openClassification = () => {
    if (!selected) return
    const classification = selected.classification
    setClassificationDraft({
      creator: classification.creator ?? "",
      waitingFor: classification.waitingFor ?? "",
      stage: classification.stage ?? "",
      tags: (classification.tags ?? []).join(", "),
      topics: (classification.topics ?? []).join(", "),
    })
    setClassificationError(null)
    setClassificationOpen(true)
  }
  const saveClassification = async () => {
    if (!selected) return
    setClassificationSaving(true)
    setClassificationError(null)
    const text = (value: string) => value.trim() || null
    const list = (value: string) => {
      const items = [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))]
      return items.length ? items : null
    }
    try {
      await workspaceClient.json<{ thread: RemoteThread }>(`/api/chat/threads/${encodeURIComponent(selected.thread.remoteId)}/classification`, {
        method: "PUT",
        body: JSON.stringify({
          revision: selected.thread.revision,
          creator: text(classificationDraft.creator),
          waitingFor: text(classificationDraft.waitingFor),
          stage: text(classificationDraft.stage),
          tags: list(classificationDraft.tags),
          topics: list(classificationDraft.topics),
        }),
      })
      await board.refresh()
      setClassificationOpen(false)
    } catch (cause) {
      setClassificationError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setClassificationSaving(false)
    }
  }
  useEffect(() => { void board.refresh() }, [selectedId, board.refresh])
  const previousGeneration = useRef<string | null>(null)
  const observedGeneration = selected?.activity.generationId ?? null
  useEffect(() => {
    const identity = selected ? JSON.stringify([selected.thread.remoteId, observedGeneration]) : null
    if (identity !== previousGeneration.current) {
      previousGeneration.current = identity
      if (selected) void history.refresh()
    }
  }, [selected?.thread.remoteId, observedGeneration, history.refresh])
  const stale = !!board.error && !!board.loadedAt
  const search = query.trim().toLocaleLowerCase()
  const scoped = rows
  const activeClassificationFilters = classificationFilters.filter(condition => condition.values.length > 0)
  const scopeLabels = new Map<string, string>([["chat-only", t("仅对话", "Chat only")]])
  for (const workspace of board.workspaces) if (!workspace.archivedAt) scopeLabels.set(`folder:${workspace.id}`, workspace.name)
  for (const row of rows) if (!scopeLabels.has(row.folderId)) scopeLabels.set(row.folderId, row.folder)
  const projectEntries = [...scopeLabels.entries()].sort((a, b) => a[1].localeCompare(b[1], locale))
  const projectNumbers = new Map(projectEntries.map(([id], index) => [id, index + 1]))
  const filterOptions = (field: string) => [...new Set(scoped.flatMap(row => runBoardFilterValues(row, field)))]
    .sort((a, b) => a.localeCompare(b, locale))
    .map(value => ({ value, label: value }))
  const filterFields: FilterField[] = [
    { id: "creator", label: t("创建者", "Creator"), options: filterOptions("creator") },
    { id: "waitingFor", label: t("等谁确认", "Waiting on"), options: filterOptions("waitingFor") },
    { id: "stage", label: t("阶段", "Stage"), options: filterOptions("stage") },
    { id: "project", label: t("项目", "Project"), options: projectEntries.map(([value, label]) => ({ value, label: `#${projectNumbers.get(value)} · ${label}` })) },
    { id: "agent", label: t("Agent", "Agent"), options: [...new Map(scoped.map(row => [row.providerId, row.provider])).entries()].filter(([id]) => !!id).sort((a, b) => a[1].localeCompare(b[1], locale)).map(([value, label]) => ({ value, label })) },
    { id: "tags", label: t("标签", "Tags"), options: filterOptions("tags") },
    { id: "topics", label: t("话题", "Topic"), options: filterOptions("topics") },
  ]
  const filtered = scoped.filter(row => matchesRunBoardFilters(row, activeClassificationFilters)).filter(row => !search || [row.thread.remoteId, row.title, row.folder, row.path || "", row.branch || "", row.provider, row.providerId, row.model, row.classification.creator ?? "", row.classification.waitingFor ?? "", row.classification.stage ?? "", ...(row.classification.tags ?? []), ...(row.classification.topics ?? [])].some(value => value.toLocaleLowerCase().includes(search)))
  useKeepRunCardVisible(boardElement, selected && filtered.includes(selected) ? selected.thread.remoteId : null)
  const unknownCount = scoped.filter(row => row.activity.column === "unknown").length
  const visibleColumns = columns.filter(column => column !== "unknown" || unknownCount > 0)
  const groups: GroupSnapshot[] = visibleColumns.map(column => {
    const itemIds = filtered.filter(row => row.activity.column === column || (column === "waiting" && row.activity.column === "attention")).map(row => row.thread.remoteId)
    return { key: column, label: columnLabel(column, t), itemIds, loadedCount: itemIds.length, totalCount: itemIds.length, dataState: "success", queryKey: "agent-live-runs" }
  })
  const keyboardRows = groups.flatMap(group => group.itemIds.map(id => ({ id, column: group.key as RunBoardActivity["column"] })))
  const keyboardColumns = visibleColumns.filter(column => groups.some(group => group.key === column && group.itemIds.length > 0))
  useEffect(() => {
    if (!folder || !board.metadataLoadedAt || board.metadataError) return
    if (isRunBoardFolderScopeValid(folder, board.workspaces)) return
    updateSelectionRef.current({ folder: "" }, true)
    writeRunBoardFolderScope("")
  }, [folder, board.metadataLoadedAt, board.metadataError, board.workspaces])
  const hasFilters = !!query || activeClassificationFilters.length > 0
  const dateFormatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
  const cardDateFormatter = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
  const formatDate = (value: string | null | undefined, short = false) => {
    if (!value || !Number.isFinite(Date.parse(value))) return t("时间未知", "Time unknown")
    return (short ? cardDateFormatter : dateFormatter).format(new Date(value))
  }
  const { generation, consistent } = runBoardGenerationFacts(selected?.thread ?? null, history.error ? null : history.data)
  const action = selectedId ? stopActions[selectedId] : undefined
  const pending = action?.status === "pending"
  const target = selected?.activity.active && selected.activity.status !== "unknown" && observedGeneration && consistent
    && generation?.id === observedGeneration && (generation.status === "queued" || generation.status === "running") ? observedGeneration : null
  const stopDisabled = !target || !!board.error || history.loading || !!action && action.generationId === target
  const expectedWorkspaceId = selected?.thread.executionEnvironment
    ? selected.thread.executionEnvironment.agentWorkspaceId : selected?.thread.executionSelection?.agentWorkspaceId
  const sessionHref = selected ? runBoardChatHref({
    threadId: selected.thread.remoteId, returnTo,
    ...(expectedWorkspaceId !== undefined ? { agentWorkspaceId: expectedWorkspaceId } : {}),
  }) : null
  const terminalWorkspace = selected && !board.error && !board.metadataError && !execution.error
    ? runBoardTerminalWorkspace(selected.thread, board.workspaces, execution.environment) : null
  const terminalHref = selected && terminalWorkspace
    ? runBoardChatHref({ threadId: selected.thread.remoteId, agentWorkspaceId: terminalWorkspace.id, terminal: true, returnTo }) : null
  const terminalTarget = selected && expectedWorkspaceId !== null && terminalWorkspace && execution.environment
    ? verifiedSessionTerminalTarget(selected.thread.remoteId, selected.thread.executionSelection, execution.environment, terminalWorkspace, expectedWorkspaceId) : null
  const terminalAvailable = !!terminalTarget
  useEffect(() => { setTerminalOpen(false) }, [selectedId])
  useEffect(() => { setClassificationOpen(false) }, [selectedId])
  useEffect(() => {
    if (!terminalAvailable) setTerminalOpen(false)
  }, [terminalAvailable])
  useEffect(() => {
    try { localStorage.setItem("pm-v4:run-board-terminal-height", String(Math.round(terminalHeight))) } catch { /* The drawer still works without persistence. */ }
  }, [terminalHeight])
  useEffect(() => {
    try { localStorage.setItem("pm-v4:run-board-layout", layout) } catch { /* Layout memory is optional. */ }
  }, [layout])
  const selectedNewSessionHref = selected && expectedWorkspaceId !== undefined
    ? runBoardChatHref({ agentWorkspaceId: expectedWorkspaceId, returnTo }) : null
  const newWorkspaceOptions = [...board.workspaces, ...(openedWorkspace && !board.workspaces.some(workspace => workspace.id === openedWorkspace.id) ? [openedWorkspace] : [])]
  const newWorkspace = newWorkspaceOptions.find(workspace => `folder:${workspace.id}` === newFolder)
  const newChatOnly = newFolder === "chat-only"
  const newSelectionReady = newChatOnly || !!newWorkspace && newWorkspace.status === "available"
    && !newWorkspace.archivedAt && (openedWorkspace?.id === newWorkspace.id || !board.error && !board.metadataError && !board.loading)
  const newChatHref = newSelectionReady ? runBoardChatHref({ agentWorkspaceId: newChatOnly ? null : newWorkspace!.id, returnTo }) : null
  const newTerminalHref = newSelectionReady && newWorkspace && !newChatOnly
    ? runBoardChatHref({ agentWorkspaceId: newWorkspace.id, terminal: true, returnTo }) : null
  useEffect(() => {
    if (newSessionOpen) void board.refreshMetadata()
  }, [newSessionOpen])

  const refresh = async () => {
    setStopActions(previous => Object.fromEntries(Object.entries(previous).map(([id, action]) => [id, action.status === "uncertain" ? { ...action, snapshot: board.threads, recheck: true } : action])))
    await Promise.all([board.refreshAll(), history.refresh(), execution.refresh()])
  }
  useEffect(() => {
    if (board.error && !board.loadedAt) {
      setStopActions(previous => Object.keys(previous).length ? {} : previous)
      return
    }
    if (board.error || history.error) return
    setStopActions(previous => {
      let changed = false
      const next = { ...previous }
      for (const [threadId, action] of Object.entries(previous)) {
        if (action.status !== "uncertain" || !action.recheck || action.snapshot === board.threads) continue
        delete next[threadId]
        changed = true
      }
      return changed ? next : previous
    })
  }, [board.threads, board.loadedAt, board.error, history.error, stopActions])

  const stop = async () => {
    if (!selected || !target || stopDisabled) return
    const threadId = selected.thread.remoteId
    const generationId = target
    if (!window.confirm(t(`停止「${selected.title}」的这一代生成？\nGeneration: ${generationId}\n不会自动重试，也不会把业务任务标记为完成。`, `Stop this generation of “${selected.title}”?\nGeneration: ${generationId}\nNo automatic retry; the business task will not be marked complete.`))) return
    setStopActions(previous => ({ ...previous, [threadId]: { generationId, status: "pending", snapshot: board.threads, recheck: false } }))
    try {
      await board.stop(threadId, generationId)
      await history.refresh()
      setStopActions(previous => ({ ...previous, [threadId]: { generationId, status: "requested", snapshot: board.threads, recheck: false } }))
    } catch {
      // A failed response does not establish whether the explicit cancellation landed.
      setStopActions(previous => ({ ...previous, [threadId]: { generationId, status: "uncertain", snapshot: board.threads, recheck: false } }))
    }
  }
  const close = () => {
    const currentCard = selectedId ? boardElement.current?.querySelector<HTMLButtonElement>(`[data-agent-run="${CSS.escape(selectedId)}"]`) : null
    opener.current = currentCard || refreshButton.current
    updateSelection({ selectedId: null })
    requestAnimationFrame(() => opener.current?.focus())
  }
  const selectCard = (id: string) => {
    updateSelection({ selectedId: id })
    requestAnimationFrame(() => boardElement.current?.querySelector<HTMLButtonElement>(`[data-agent-run="${CSS.escape(id)}"]`)?.focus())
  }
  const openActionsFor = (id: string | null) => {
    if (!id) { showNotice(t("先选择一个会话。", "Select a session first.")); return }
    setActionsFor(id)
    if (id !== selectedId) updateSelection({ selectedId: id })
  }
  const closeActions = () => {
    const id = actionsFor
    setActionsFor(null)
    if (id) requestAnimationFrame(() => boardElement.current?.querySelector<HTMLButtonElement>(`[data-agent-run="${CSS.escape(id)}"]`)?.focus())
  }
  const quickStart = () => {
    const remembered = readRunBoardFolderScope()
    const candidate = folder && isRunBoardFolderScopeValid(folder, board.workspaces) ? folder : remembered
    setOpenedWorkspace(null)
    setNewFolder(candidate && isRunBoardFolderScopeValid(candidate, board.workspaces) ? candidate : "")
    setNewSessionOpen(true)
    void board.refreshMetadata()
  }
  const copySelectedId = () => {
    if (!selected) return
    void navigator.clipboard.writeText(selected.thread.remoteId)
      .then(() => showNotice(t("已复制会话 ID。", "Session ID copied.")))
      .catch(() => showNotice(t("无法复制会话 ID。", "Could not copy the Session ID.")))
  }
  const handleBoardKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='combobox'], [role='listbox'], [role='menu'], [role='option'], [data-terminal-surface], .xterm")) return
    if (document.querySelector('[role="dialog"]')) return
    if (event.key === "j" || event.key === "k" || event.key === "h" || event.key === "l") {
      const next = nextRunBoardKeyboardTarget(keyboardRows, keyboardColumns, selectedId, event.key)
      if (!next) return
      event.preventDefault()
      selectCard(next)
      return
    }
    switch (event.key) {
      case "Enter": {
        const next = selectedId ?? nextRunBoardKeyboardTarget(keyboardRows, keyboardColumns, null, "j")
        if (!next) return
        event.preventDefault()
        selectCard(next)
        return
      }
      case "Escape":
        if (!selectedId) return
        event.preventDefault()
        close()
        return
      case "m": event.preventDefault(); openActionsFor(selectedId); return
      case "c": event.preventDefault(); quickStart(); return
      case "y": event.preventDefault(); copySelectedId(); return
      case "r": event.preventDefault(); void refresh(); return
      case "/": event.preventDefault(); searchInput.current?.focus(); return
      case "?": event.preventDefault(); setShortcutsOpen(true); return
    }
  }
  const handleBoardKeyRef = useRef(handleBoardKey)
  handleBoardKeyRef.current = handleBoardKey
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleBoardKeyRef.current(event)
    window.addEventListener("keydown", listener)
    return () => window.removeEventListener("keydown", listener)
  }, [])

  const renderRunCard = (row: Row) => {
    const timestamp = row.thread.lastMessageAt || row.thread.createdAt
    const label = row.thread.lastMessageAt ? t("消息", "Message") : t("创建", "Created")
    const compactTime = compactRunTimestamp(timestamp, locale) ?? formatDate(timestamp, true)
    return <div className={styles.cardSlot} data-selected={selectedId === row.thread.remoteId || undefined}>
      <AgentRunCard id={row.thread.remoteId} title={row.title} agent={row.providerDriver ? row.provider : undefined} agentLogo={row.providerDriver ? <ProviderGlyph driver={row.providerDriver} accentColor={row.providerAccentColor} iconUrl={row.providerRegistryIconUrl} displayName={row.provider} /> : undefined} provider={row.provider} model={row.model} folder={row.folder} projectLabel={row.path ? `${row.folder} · ${row.path}` : row.folder} projectNumber={projectNumbers.get(row.folderId)} branch={row.branch || undefined} metadata={compactTime} metadataLabel={`${label}: ${formatDate(timestamp)}`} metadataDateTime={Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined} step={row.branch ? `${activityLabel(row.activity, t)} · ${row.branch}` : activityLabel(row.activity, t)} previewLabel={`${t("查看会话运行", "View session run")}: ${row.title}${stale ? t("（过期快照）", " (stale snapshot)") : ""}`} onOpen={trigger => { opener.current = trigger; updateSelection({ selectedId: row.thread.remoteId }) }} />
    </div>
  }
  const renderRunListRow = (row: Row, statusLabel: string) => {
    const id = row.thread.remoteId
    const timestamp = row.thread.lastMessageAt || row.thread.createdAt
    const timestampMs = Date.parse(timestamp)
    const timestampLabel = row.thread.lastMessageAt ? t("消息", "Message") : t("创建", "Created")
    const statusTitle = activityLabel(row.activity, t)
    const StatusIcon = runStatusIcons[row.activity.column]
    return <li key={id} className={styles.listRow} data-selected={selectedId === id || undefined}>
      <Tooltip><TooltipTrigger asChild><button type="button" className={styles.listTitle} data-agent-run={id} aria-label={`${t("查看会话运行", "View session run")}: ${row.title}`} onClick={event => { opener.current = event.currentTarget; updateSelection({ selectedId: id }) }}>
        <StatusIcon className={styles.listStatusIcon} data-status={row.activity.column} size={14} aria-hidden="true" />
        <span className={styles.listIdentity}><span className={styles.listId} title={id}>{id.slice(0, 8)}</span><strong>{row.title}</strong></span>
      </button></TooltipTrigger><TooltipContent side="top" align="start" className="max-w-sm whitespace-normal">{row.title}</TooltipContent></Tooltip>
      <span className={styles.listCellStatus} title={statusTitle}><span className="sr-only">{t("状态", "Status")}: </span>{statusLabel}</span>
      <span className={styles.listCellProvider} title={row.provider}><span className="sr-only">{t("Provider", "Provider")}: </span>{row.provider}</span>
      <span className={styles.listCellModel} title={row.model}><span className="sr-only">{t("模型", "Model")}: </span>{row.model}</span>
      <span className={styles.listCellFolder} title={row.path || row.folder}><span className="sr-only">{t("文件夹", "Folder")}: </span><span className={styles.listTruncate}>{row.folder}</span>{row.branch && <small className={styles.listTruncate}>{row.branch}</small>}</span>
      <time className={styles.listCellTime} dateTime={Number.isFinite(timestampMs) ? timestamp : undefined} title={`${timestampLabel}: ${formatDate(timestamp)}`}><span className="sr-only">{timestampLabel}: </span>{formatDate(timestamp, true)}</time>
      <div className={styles.listActions}>
        <button type="button" className={styles.listAction} aria-label={`${t("会话操作", "Session actions")}: ${row.title}`} title={t("会话操作 (m)", "Session actions (m)")} onClick={event => { event.stopPropagation(); openActionsFor(id) }}><MoreHorizontal size={16} aria-hidden="true" /></button>
      </div>
      <div className={styles.listMobileMeta}>
        <span className={styles.listMobileStatus} data-status={row.activity.column} title={statusTitle}>{statusLabel}</span>
        <span>{row.provider} · {row.model}</span>
        <span className={styles.listTruncate} title={row.path || row.folder}>{row.folder}{row.branch ? ` · ${row.branch}` : ""}</span>
        <time dateTime={Number.isFinite(timestampMs) ? timestamp : undefined} title={`${timestampLabel}: ${formatDate(timestamp)}`}><Clock3 size={11} aria-hidden="true" />{formatDate(timestamp, true)}</time>
      </div>
    </li>
  }
  const rowById = new Map(filtered.map(row => [row.thread.remoteId, row]))
  const listGroups = groups.filter(group => group.itemIds.length > 0)

  return <div className={styles.workspace}>
    <div className={styles.boardColumn}>
    <div className={`${common.root} ${styles.page}`} data-testid="agent-run-board">
    <PmPage pageId="agent-run-board" className={boardStyles.root} contentClassName={common.content} title={t("运行面板", "Run board")}
      actions={<div className={styles.pageActions}><Button size="sm" variant="ghost" className={styles.viewLink} render={<Link to="/agent/runs?view=business" />}>{t("业务执行（PM）", "Business Runs (PM)")}</Button><Button size="icon-sm" variant="ghost" aria-label={t("快捷键", "Keyboard shortcuts")} title={t("快捷键 (?)", "Keyboard shortcuts (?)")} onClick={() => setShortcutsOpen(true)}><Keyboard aria-hidden="true" /></Button><Button ref={refreshButton} size="sm" variant="outline" disabled={board.loading || board.refreshing} onClick={() => void refresh()}><RefreshCw className={board.refreshing ? styles.refreshing : undefined} aria-hidden="true" />{board.refreshing ? t("刷新中…", "Refreshing…") : t("刷新", "Refresh")}</Button><Button size="sm" onClick={() => { setNewFolder(""); setOpenedWorkspace(null); setNewSessionOpen(true); void board.refreshMetadata() }}><Plus aria-hidden="true" />{t("新建会话", "New session")}</Button></div>}
      toolbar={<FilterToolbar className={workItemStyles.toolbar} label={t("筛选会话运行", "Filter session runs")}
        search={<><Segmented value={layout} onValueChange={value => { if (value === "board" || value === "list") setLayout(value) }} aria-label={t("运行展示方式", "Run layout")}><SegmentedItem value="board" className={common.layoutLabel}><Columns3 size={14} aria-hidden="true" />{t("看板", "Board")}</SegmentedItem><SegmentedItem value="list" className={common.layoutLabel}><List size={14} aria-hidden="true" />{t("列表", "List")}</SegmentedItem></Segmented><Input ref={searchInput} className={common.search} type="search" aria-label={t("搜索会话、文件夹或分支", "Search sessions, folders or branches")} placeholder={t("搜索会话、文件夹、分支…", "Search sessions, folders, branches…")} value={query} onChange={event => updateSelection({ query: event.target.value }, true)} /></>}
        filters={<Popover open={filtersOpen} onOpenChange={setFiltersOpen}><PopoverTrigger render={<Button size="sm" variant="outline" aria-label={t("筛选会话", "Filter sessions")} />}><ListFilter size={14} aria-hidden="true" />{t("筛选", "Filter")}{activeClassificationFilters.length > 0 && <span className={styles.filterCount}>{activeClassificationFilters.length}</span>}</PopoverTrigger><PopoverContent align="end" className={styles.filterPopover} aria-label={t("会话筛选", "Session filters")}><FilterCard title={t("会话筛选", "Session filters")} fields={filterFields} conditions={classificationFilters} onChange={setClassificationFilters} emptyHint={t("尚未添加筛选条件；显示全部会话。", "No filter conditions yet; every Session is shown.")} addLabel={t("添加条件", "Add filter")} clearLabel={t("清除", "Clear")} whereLabel={t("条件", "Where")} andLabel={t("且", "and")} anyLabel={t("任一", "Any")} removeLabel={t("移除条件", "Remove filter")} /></PopoverContent></Popover>}
        actions={hasFilters ? <Button variant="ghost" onClick={() => { updateSelection({ query: "", folder: "", provider: "" }, true); writeRunBoardFolderScope(""); setClassificationFilters([]) }}>{t("清除筛选", "Clear filters")}</Button> : undefined} />}
    >
      <div className={styles.notices}>
        {notice && <p role="status">{notice}</p>}
        {board.loading && <p role="status">{t("正在读取会话运行…", "Loading session runs…")}</p>}
        {board.error && <p className={styles.warning} role="alert">{stale ? t("刷新失败；保留卡片为过期快照，停止操作已禁用。", "Refresh failed; retained cards are a stale snapshot and stop actions are disabled.") : t("无法读取会话或访问权限已失效。未显示缓存内容，请刷新或重新登录 Agent。", "Sessions cannot be read or access has expired. No cached content is shown; refresh or sign in to Agent again.")}</p>}
        {board.metadataError && <p className={styles.warning} role="status">{t("文件夹或 Provider 元数据未能刷新；会话列表单独显示，缺失项保留真实标识，不推断归属。", "Folder or provider metadata could not refresh. Sessions are shown separately; missing metadata keeps its real identifier without inferring ownership.")}</p>}
        {unknownCount > 0 && <p className={styles.warning} role="alert">{t(`${unknownCount} 个会话缺少可识别的活动状态。请核对服务端与客户端兼容性；未知状态绝不视为空闲，且不能停止。`, `${unknownCount} sessions have an unrecognized activity status. Check server/client compatibility; unknown never means idle and cannot be stopped.`)}</p>}
        {!board.loading && !board.error && !rows.length && <p role="status">{t("没有未归档会话。可前往 Chat 新建会话。", "No unarchived sessions. Go to Chat to create one.")}</p>}
        {!board.loading && rows.length > 0 && !filtered.length && <p role="status">{t("没有匹配的会话，请调整或清除筛选。", "No matching sessions. Adjust or clear the filters.")}</p>}
      </div>
      <div ref={boardElement} className={boardStyles.workArea} data-stale={stale || undefined} aria-busy={board.loading || board.refreshing}>
        {layout === "board" ? <div className={`${boardStyles.viewport} ${common.viewport}`} role="region" aria-label={t("运行看板，可横向滚动", "Run board, horizontally scrollable")} tabIndex={0}>
          <Board<Row> className={`${boardStyles.board} ${common.board} ${styles.board}`} groups={groups} items={filtered} queryKey="agent-live-runs" manualOrder={false} getItemId={row => row.thread.remoteId} getItemLabel={row => row.title} getGroupIcon={status => <span className={common.statusDot} data-status={status} aria-hidden="true" />} renderItem={row => renderRunCard(row)} renderEmptyGroup={group => <div className={styles.boardEmpty}>{emptyColumnLabel(group.key as RunBoardActivity["column"], t)}</div>} />
        </div> : <ul className={styles.list} aria-label={t("会话运行列表", "Session run list")}>
          {listGroups.map(group => <li key={group.key} className={styles.listGroup}>
            <section className={styles.listTable} aria-label={`${group.label} · ${group.itemIds.length}`}>
              <div className={styles.listGroupHeading}>
                <h2><span className={common.statusDot} data-status={group.key} aria-hidden="true" />{group.label}<span className={styles.listGroupCount}>{group.itemIds.length}</span></h2>
              </div>
              <div className={styles.listColumns} aria-hidden="true">
                <span>{t("会话", "Session")}</span>
                <span>{t("状态", "Status")}</span>
                <span>{t("Provider", "Provider")}</span>
                <span>{t("模型", "Model")}</span>
                <span>{t("文件夹", "Folder")}</span>
                <span>{t("最近消息", "Last message")}</span>
                <span />
              </div>
              <TooltipProvider delayDuration={300}><ul className={styles.listRows}>{group.itemIds.map(id => { const row = rowById.get(id); return row ? renderRunListRow(row, group.label) : null })}</ul></TooltipProvider>
            </section>
          </li>)}
        </ul>}
      </div>
    </PmPage>
    </div>
    {terminalOpen && selected && terminalWorkspace && execution.environment && terminalTarget && <TerminalDrawer height={terminalHeight} onHeightChange={setTerminalHeight}><RunBoardTerminal key={selected.thread.remoteId} workspace={terminalWorkspace} threadId={selected.thread.remoteId} environment={execution.environment} onClose={() => setTerminalOpen(false)} /></TerminalDrawer>}
    </div>
    {selectedId !== null && <RunExecutionDock chat title={selected?.title || (board.loading ? t("正在读取会话", "Loading session") : t("会话不可用", "Session unavailable"))} onClose={close} headerActions={selected && <><Button size="sm" variant="ghost" className={styles.classifyAction} aria-label={t("编辑会话分类", "Edit Session classification")} title={t("分类、标签与话题", "Classification, tags and topics")} onClick={openClassification}><Tags size={14} aria-hidden="true" />{t("分类", "Classify")}</Button><Button size="sm" variant="ghost" aria-label={t("会话操作", "Session actions")} title={t("会话操作", "Session actions")} onClick={() => openActionsFor(selected.thread.remoteId)}><MoreHorizontal size={16} aria-hidden="true" /></Button></>}>
      {!selected ? <div className={styles.detail}>
        <p role={board.loading ? "status" : "alert"}>{board.loading ? t("正在按此地址核对授权会话，请稍候。", "Checking the exact session in this address against the authorized list.") : board.error ? t("会话列表读取失败或访问已失效，无法确认此会话。没有改选其他会话；请刷新或关闭面板。", "The session list failed or access expired, so this session cannot be verified. No other session was selected; refresh or close the panel.") : t("此会话不在当前授权的未归档列表中，可能已归档、删除或当前不可访问。没有改选其他会话；关闭面板会保留原筛选。", "This session is absent from the authorized unarchived list; it may be archived, deleted or inaccessible. No other session was selected; closing preserves the filters.")}</p>
        <Button size="sm" variant="outline" disabled={board.loading || board.refreshing} onClick={() => void refresh()}>{t("刷新核对", "Refresh to reconcile")}</Button>
      </div> : <div className={styles.chatDock}>
        {stale && <p className={styles.warning} role="alert">{t("当前为过期列表快照；停止已禁用，请刷新核对。", "The list is a stale snapshot. Stop is disabled; refresh to reconcile.")}</p>}
        {selected.activity.status === "unknown" && <p className={styles.warning} role="alert">{t("服务端状态未知或不兼容，不能停止此会话。", "The server status is unknown or incompatible; this session cannot be stopped.")}</p>}
        {action && <p className={action.status === "uncertain" ? styles.warning : common.detailNote} role={action.status === "uncertain" ? "alert" : "status"}>{action.status === "pending" ? t("正在对已核验的生成提交一次停止请求并重新读取状态。", "Submitting one stop request for the verified generation and rereading its state.") : action.status === "uncertain" ? t("停止结果未确认，未自动重发。请刷新，核对原生成后再操作。", "Stop outcome is unconfirmed and was not resent. Refresh and reconcile the original generation before another action.") : t("已重新读取并确认这一代生成不再活动；不代表业务任务完成。", "A fresh read confirmed this generation is no longer active; this is not business task completion.")}</p>}
        <div ref={setConversationHost} className={styles.chatDockConversation} />
      </div>}
    </RunExecutionDock>}
    <Dialog open={classificationOpen} onOpenChange={open => { if (!classificationSaving) setClassificationOpen(open) }}>
      <DialogContent className={styles.classificationDialog}>
        <DialogHeader><DialogTitle>{t("会话分类", "Session classification")}</DialogTitle><DialogDescription>{t("创建者由系统预填；阶段、标签和话题由 Agent 或操作者补充。仅用于运行面板显示和筛选，不是 PM 权限、审批或完成确认；清空字段会移除对应分类。", "Creator is prefilled by the system; stage, tags and topics are supplied by the Agent or operator. Used only for run-board display and filtering. This is not PM authority, approval or completion; clearing a field removes that classification.")}</DialogDescription></DialogHeader>
        <div className={styles.classificationFields}>
          <label>{t("创建者", "Creator")}<Input value={classificationDraft.creator} onChange={event => setClassificationDraft(previous => ({ ...previous, creator: event.target.value }))} placeholder={t("例如 Alice", "For example, Alice")} /></label>
          <label>{t("等谁确认", "Waiting on")}<Input value={classificationDraft.waitingFor} onChange={event => setClassificationDraft(previous => ({ ...previous, waitingFor: event.target.value }))} placeholder={t("例如 Reviewer", "For example, Reviewer")} /></label>
          <label>{t("阶段", "Stage")}<Input value={classificationDraft.stage} onChange={event => setClassificationDraft(previous => ({ ...previous, stage: event.target.value }))} placeholder={t("例如 verification", "For example, verification")} /></label>
          <label>{t("标签（逗号分隔）", "Tags (comma-separated)")}<Input value={classificationDraft.tags} onChange={event => setClassificationDraft(previous => ({ ...previous, tags: event.target.value }))} placeholder={t("例如 run-board, filter", "For example, run-board, filter")} /></label>
          <label>{t("话题（逗号分隔）", "Topics (comma-separated)")}<Input value={classificationDraft.topics} onChange={event => setClassificationDraft(previous => ({ ...previous, topics: event.target.value }))} placeholder={t("例如 session-classification", "For example, session-classification")} /></label>
        </div>
        {classificationError && <p className={styles.warning} role="alert">{classificationError}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={classificationSaving} onClick={() => setClassificationOpen(false)}>{t("取消", "Cancel")}</Button>
          <Button disabled={classificationSaving} onClick={() => void saveClassification()}>{classificationSaving ? t("保存中…", "Saving…") : t("保存分类", "Save classification")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={newSessionOpen} onOpenChange={setNewSessionOpen}>
      <DialogContent className={styles.newSession}>
        <DialogHeader><DialogTitle>{t("新建会话", "New session")}</DialogTitle><DialogDescription>{t("明确选择已登记的 Agent 文件夹、打开服务器文件夹，或仅对话。只打开新会话，不发送模型消息；终端仅在显式选择后打开，不执行命令。", "Explicitly choose a registered Agent folder, open a server folder, or chat only. Opening a new session does not send a model message; terminal opens only by explicit choice and no commands are sent.")}</DialogDescription></DialogHeader>
        {(board.loading || board.metadataLoading) && <p className={common.detailNote} role="status">{t("正在读取已登记文件夹…", "Reading registered folders…")}</p>}
        <div className={styles.newFolderActions}><label className={styles.newFolderLabel}>{t("会话文件夹", "Session folder")}<RadixSelect aria-label={t("新会话的 Agent 文件夹", "Agent folder for the new session")} value={newFolder} onChange={event => setNewFolder(event.target.value)}><option value="">{t("请选择文件夹或仅对话", "Choose a folder or chat only")}</option><option value="chat-only">{t("仅对话 · 不使用代码目录", "Chat only · no code folder")}</option>{newWorkspaceOptions.filter(workspace => !workspace.archivedAt).map(workspace => <option key={workspace.id} value={`folder:${workspace.id}`} disabled={workspace.status !== "available"}>{workspace.name} · {workspace.path}{workspace.status !== "available" ? ` · ${workspace.reason || t("不可用", "Unavailable")}` : ""}</option>)}</RadixSelect></label><Button type="button" variant="outline" disabled={openingFolder} onClick={() => { setNewSessionOpen(false); setOpeningFolder(true) }}><FolderPlus aria-hidden="true" />{t("打开其他文件夹", "Open another folder")}</Button></div>
        {newWorkspace && <p className={styles.newFolderPath}>{newWorkspace.path}</p>}
        {!newChatOnly && (board.metadataError || board.error) && <p className={styles.warning} role="alert">{t("文件夹列表尚未取得最新可用状态，请刷新后重新核对；也可明确选择仅对话或打开服务器文件夹。", "The folder list has not been verified as current. Refresh and review it, or explicitly select chat only / open a server folder.")}</p>}
        {newChatOnly && <p className={common.detailNote}>{t("仅对话不提供代码终端。", "Chat-only sessions do not provide a code terminal.")}</p>}
        {!board.loading && !newWorkspaceOptions.some(workspace => !workspace.archivedAt && workspace.status === "available") && <p className={common.detailNote}>{t("没有可用的已登记文件夹。可在此打开服务器文件夹，或先选择仅对话。", "No registered folder is available. Open a server folder here, or start chat only.")}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setNewSessionOpen(false)}>{t("取消", "Cancel")}</Button>
          {newChatHref ? <Button render={<Link to={newChatHref} />}><MessageSquare aria-hidden="true" />{t("在 Chat 开始", "Start in Chat")}</Button> : <Button disabled><MessageSquare aria-hidden="true" />{t("在 Chat 开始", "Start in Chat")}</Button>}
          {newTerminalHref ? <Button variant="outline" render={<Link to={newTerminalHref} />}><Terminal aria-hidden="true" />{t("在终端开始", "Start in terminal")}</Button> : <Button variant="outline" disabled><Terminal aria-hidden="true" />{t("在终端开始", "Start in terminal")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {openingFolder && <OpenFolderDialog onClose={() => { setOpeningFolder(false); setNewSessionOpen(true) }} onOpened={workspace => {
      setOpenedWorkspace(workspace)
      setNewFolder(`folder:${workspace.id}`)
      setOpeningFolder(false)
      setNewSessionOpen(true)
      void board.refreshAll()
    }} />}
    {actionsFor && selected && selected.thread.remoteId === actionsFor && sessionHref && <RunBoardActionsDialog title={selected.title} sessionHref={sessionHref} terminalHref={terminalHref} panelTerminal={!!terminalTarget} newSessionHref={selectedNewSessionHref} newSessionChatOnly={expectedWorkspaceId === null} attention={selected.activity.column === "waiting" || selected.activity.column === "attention"} canStop={!!target && !stopDisabled} pending={pending} onStop={() => void stop()} onPanelTerminal={() => { setActionsFor(null); setTerminalOpen(true) }} onCopy={copySelectedId} onRefresh={() => void refresh()} onClose={closeActions} />}
    <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
      <DialogContent className={styles.shortcuts}>
        <DialogHeader><DialogTitle>{t("运行面板快捷键", "Run board shortcuts")}</DialogTitle><DialogDescription>{t("输入框、弹窗或终端聚焦时不触发；卡片按钮仍可用 Tab 访问。", "Shortcuts are ignored while an input, dialog or terminal is focused; cards remain reachable with Tab.")}</DialogDescription></DialogHeader>
        <dl className={styles.shortcutList}>{([
          ["j / k", t("上 / 下一个会话", "Previous / next session")],
          ["h / l", t("上一 / 下一列", "Previous / next column")],
          ["Enter", t("选中当前会话", "Select the current session")],
          ["Esc", t("关闭会话详情", "Close the session detail")],
          ["m", t("会话操作", "Session actions")],
          ["c", t("快速新建会话", "Quick new session")],
          ["y", t("复制会话 ID", "Copy Session ID")],
          ["r", t("刷新", "Refresh")],
          ["/", t("聚焦搜索", "Focus search")],
          ["?", t("快捷键", "Shortcuts")],
        ] as const).map(([key, label]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>)}</dl>
        <DialogFooter><Button variant="outline" onClick={() => setShortcutsOpen(false)}>{t("关闭", "Close")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
