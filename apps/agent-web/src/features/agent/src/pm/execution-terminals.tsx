import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, SquareSplitHorizontal, SquareSplitVertical, TerminalSquare, Trash2, X } from "lucide-react";
import type { AgentWorkspace, ExecutionEnvironment } from "@agent-workspace/contracts/chat";
import type { TerminalDescriptor, TerminalServerMessage } from "@agent-workspace/contracts/inspector";
import { WorkspaceClientError } from "@agent-workspace/client-runtime";
import { TerminalPanel } from "../workspace/inspector/terminal-panel";
import { workspaceClient } from "../network";
import { sessionTerminalMatches, sessionTerminalTarget, terminalBelongsToSessionView, type SessionTerminalTarget } from "./execution-terminal-selection";
import { acceptTerminalDescriptor, terminalCreationReadback, type PendingTerminalCreation } from "./terminal-creation-state";
import { agentText } from "../i18n-text";
import { sanitizeTerminalCommand } from "../chat/output-detail-model";
import { reportTerminalRun, setTerminalRunAvailable, TERMINAL_RUN_EVENT, type TerminalRunDetail } from "../chat/terminal-run";

export type TerminalDock = "bottom" | "right";
export type FolderTerminalRequest = { relativePath: string; scope: "workspace" | "session" };
type TerminalCatalog = { serviceId: string; terminals: TerminalDescriptor[] };
const PENDING_CREATION_KEY = "pm-v4:terminal-creation:pending";
export type ExecutionTerminalController = {
  selectedId: string | null; selected: TerminalDescriptor | undefined;
  terminals: TerminalDescriptor[]; select: (id: string) => void; close: (id: string, replacementId?: string) => Promise<void>;
  enabled: boolean; create: (request: FolderTerminalRequest) => Promise<TerminalDescriptor | undefined>;
  openSession: (target: SessionTerminalTarget) => Promise<TerminalDescriptor | undefined>;
  busy: boolean; error?: string; retry: () => void;
  acceptExit: (id: string, exitCode: number, signal?: number) => void;
};

const TERMINAL_RUN_TIMEOUT_MS = 8000;
const RUNNER_CLIENT_KEY = "pm-v4:terminal-runner-client";
let fallbackRunnerClient: string | undefined;

/** One stable runner identity per browser tab; the server owns the accepted input sequence. */
function runnerClientId(): string {
  try {
    const existing = sessionStorage.getItem(RUNNER_CLIENT_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID();
    sessionStorage.setItem(RUNNER_CLIENT_KEY, created);
    return created;
  } catch {
    fallbackRunnerClient ??= crypto.randomUUID();
    return fallbackRunnerClient;
  }
}

/** Writes one already-sanitized command through its own short-lived attachment.
 * The visible terminal keeps its socket; the server broadcasts the resulting output to both. */
async function writeTerminalCommand(terminal: TerminalDescriptor, command: string): Promise<void> {
  const data = `${command}\r`;
  if (new TextEncoder().encode(data).byteLength > 65536) throw new Error(agentText("命令过长，终端单次输入上限为 64 KiB。", "The command is too long; one terminal input is limited to 64 KiB."));
  const query = new URLSearchParams({ terminalId: terminal.id, clientId: runnerClientId(), afterSeq: String(terminal.lastSeq) });
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const socket = new WebSocket(workspaceClient.webSocketUrl(`/api/inspector/terminal?${query}`));
    const timer: { id?: number } = {};
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer.id);
      socket.onopen = null; socket.onmessage = null; socket.onerror = null; socket.onclose = null;
      try { socket.close(); } catch { /* The attachment is already closing. */ }
      if (error) reject(error); else resolve();
    };
    timer.id = window.setTimeout(() => finish(new Error(agentText("终端未在限定时间内确认输入。", "The terminal did not acknowledge the input in time."))), TERMINAL_RUN_TIMEOUT_MS);
    socket.onerror = () => finish(new Error(agentText("无法连接会话终端。", "Could not connect to the session terminal.")));
    socket.onclose = () => finish(new Error(agentText("会话终端连接已关闭，命令未确认写入。", "The session terminal connection closed before the command was acknowledged.")));
    socket.onmessage = event => {
      let message: TerminalServerMessage;
      try { message = JSON.parse(String(event.data)) as TerminalServerMessage; } catch { finish(new Error(agentText("终端响应无效。", "Invalid terminal response."))); return; }
      switch (message.type) {
        case "ready":
          if (message.terminal.status !== "running") { finish(new Error(agentText("会话终端进程已结束，未写入命令。", "The session terminal has ended; the command was not written."))); return; }
          socket.send(JSON.stringify({ type: "input", seq: message.acceptedInputSeq + 1, data }));
          break;
        case "ack": finish(); break;
        case "error": finish(new Error(message.message)); break;
        case "exit": finish(new Error(agentText("会话终端进程已结束，未写入命令。", "The session terminal has ended; the command was not written."))); break;
        default: break;
      }
    };
  });
}

export function useExecutionTerminals({ workspace, threadId, environment, onShow, enabled = true }: {
  workspace?: AgentWorkspace; threadId?: string; environment?: ExecutionEnvironment; onShow: () => void; enabled?: boolean;
}): ExecutionTerminalController {
  const [terminals, setTerminals] = useState<TerminalDescriptor[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() => { if (!enabled) return null; try { return sessionStorage.getItem("pm-v4:terminal-selected"); } catch { return null; } });
  const [pendingCreation, setPendingCreation] = useState<PendingTerminalCreation | undefined>(() => {
    if (!enabled) return undefined;
    try {
      const saved = JSON.parse(sessionStorage.getItem(PENDING_CREATION_KEY) ?? "null") as PendingTerminalCreation | null;
      if (saved && typeof saved.requestId === "string" && typeof saved.expectedServiceId === "string" && typeof saved.agentWorkspaceId === "string" && Number.isInteger(saved.agentWorkspaceRevision) && ["session", "workspace"].includes(saved.scope)) return saved;
    } catch { /* No request is dispatched from invalid browser recovery data. */ }
    return undefined;
  });
  const [serviceId, setServiceId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [readCompleted, setReadCompleted] = useState(false);
  const creating = useRef(false);
  const openingSession = useRef(false);
  const [error, setError] = useState<string>();
  const [sessionTarget, setSessionTarget] = useState<SessionTerminalTarget>();
  const pendingRef = useRef(pendingCreation);
  const activeThread = useRef(threadId);
  activeThread.current = threadId;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const assertEnabled = () => {
    if (!enabledRef.current) throw new Error(agentText("此视图未启用终端。请明确打开会话终端。", "Terminals are not enabled in this view. Explicitly open the Session terminal."));
  };
  const activeEnvironment = useRef<SessionTerminalTarget | null>(null);
  activeEnvironment.current = environment && threadId ? sessionTerminalTarget(threadId, environment) : null;
  const readSequence = useRef(0);
  const belongsToView = (terminal: TerminalDescriptor) => terminalBelongsToSessionView(terminal, activeEnvironment.current, sessionTarget);
  useEffect(() => {
    const actual = activeEnvironment.current;
    if (sessionTarget && (!actual || actual.threadId !== sessionTarget.threadId || actual.agentWorkspaceId !== sessionTarget.agentWorkspaceId || actual.agentWorkspaceRevision !== sessionTarget.agentWorkspaceRevision))
      setSessionTarget(undefined);
  }, [threadId, environment?.agentWorkspaceId, environment?.agentWorkspaceRevision, environment?.executionPath, sessionTarget]);
  const visibleTerminals = enabled ? terminals.filter(belongsToView) : [];
  // Filter during render: an old Session PTY detaches before switch effects run.
  const selected = visibleTerminals.find(terminal => terminal.id === selectedId);
  // Without a terminal toolbar, always resolve to a visible PTY once the service read completes.
  useEffect(() => {
    if (!enabled) return;
    const current = visibleTerminals.find(terminal => terminal.id === selectedId && terminal.status === "running");
    if (current?.scope === "workspace") return;
    if (current?.scope === "session" && current.threadId === threadId) {
      try { sessionStorage.setItem(`pm-v4:terminal-session:${threadId}`, current.id); } catch { /* The process remains service-owned. */ }
      return;
    }
    if (!readCompleted && !current) return;
    const visible = visibleTerminals.filter(terminal => terminal.status === "running");
    let remembered: string | null = null;
    try { remembered = threadId ? sessionStorage.getItem(`pm-v4:terminal-session:${threadId}`) : null; } catch { /* Leave this Session detached. */ }
    const known = terminals.find(terminal => terminal.id === remembered && terminal.status === "running");
    const rememberedVisible = known && belongsToView(known) ? known.id : null;
    const preferred = visible.find(terminal => terminal.scope === "session") ?? visible[0];
    setSelectedId(rememberedVisible ?? preferred?.id ?? null);
  }, [enabled, threadId, selectedId, terminals, readCompleted, sessionTarget, environment?.agentWorkspaceId, environment?.agentWorkspaceRevision, environment?.executionPath]);

  const refresh = useCallback(async () => {
    if (!enabledRef.current) return;
    const request = ++readSequence.current;
    const bindings = [
      workspace ? { agentWorkspaceId: workspace.id, agentWorkspaceRevision: workspace.revision } : undefined,
      environment?.agentWorkspaceId && environment.agentWorkspaceRevision !== null ? { agentWorkspaceId: environment.agentWorkspaceId, agentWorkspaceRevision: environment.agentWorkspaceRevision } : undefined,
      pendingCreation ? { agentWorkspaceId: pendingCreation.agentWorkspaceId, agentWorkspaceRevision: pendingCreation.agentWorkspaceRevision } : undefined,
    ].filter((item): item is { agentWorkspaceId: string; agentWorkspaceRevision: number } => !!item);
    const unique = [...new Map(bindings.map(item => [item.agentWorkspaceId, item])).values()];
    const reads: Promise<TerminalCatalog>[] = unique.map(item => workspaceClient.json<TerminalCatalog>(`/api/inspector/terminals?${new URLSearchParams({ agentWorkspaceId: item.agentWorkspaceId, agentWorkspaceRevision: String(item.agentWorkspaceRevision) })}`));
    // A selected Workspace PTY can outlive the selected Session and its filter.
    if (selectedId) reads.push(workspaceClient.json<{ terminal: TerminalDescriptor }>(`/api/inspector/terminals/${encodeURIComponent(selectedId)}`).then(result => ({ serviceId: result.terminal.serviceId, terminals: [result.terminal] })));
    const results = await Promise.allSettled(reads);
    if (!enabledRef.current || readSequence.current !== request) return;
    setReadCompleted(true);
    const actual = results.flatMap(result => result.status === "fulfilled" ? result.value.terminals : []);
    // Only authoritative binding reads may decide the current service; a stale selected
    // terminal from an earlier service lifetime must not poison creation.
    const services = new Set(results.slice(0, unique.length).flatMap(result => result.status === "fulfilled" ? [result.value.serviceId] : []));
    setServiceId(services.size === 1 ? [...services][0] : undefined);
    const selectedRead = selectedId ? results.at(-1) : undefined;
    const selectedFailure = selectedRead?.status === "rejected" ? selectedRead.reason : undefined;
    const selectedDenied = selectedFailure instanceof WorkspaceClientError && selectedFailure.kind === "http" && [400, 401, 403, 404, 409, 410, 412].includes(selectedFailure.status);
    setTerminals(current => {
      const visible = selectedDenied ? actual.filter(terminal => terminal.id !== selectedId) : actual;
      const previous = selectedRead?.status === "rejected" && !selectedDenied ? current.find(terminal => terminal.id === selectedId) : undefined;
      return [...new Map([...visible, ...(previous && !visible.some(terminal => terminal.id === previous.id) ? [previous] : [])].map(terminal => [terminal.id, terminal])).values()].map(terminal => acceptTerminalDescriptor(current.find(item => item.id === terminal.id), terminal));
    });
  }, [enabled, workspace?.id, workspace?.revision, environment?.agentWorkspaceId, environment?.agentWorkspaceRevision, selectedId, threadId, pendingCreation]);
  useEffect(() => { if (enabled) void refresh(); return () => { readSequence.current++; }; }, [enabled, refresh]);
  useEffect(() => { if (!enabled) return; const online = () => void refresh(); window.addEventListener("online", online); return () => window.removeEventListener("online", online); }, [enabled, refresh]);
  useEffect(() => { if (!enabled) return; try { if (selectedId) sessionStorage.setItem("pm-v4:terminal-selected", selectedId); else sessionStorage.removeItem("pm-v4:terminal-selected"); } catch { /* Service terminal identity remains authoritative. */ } }, [enabled, selectedId]);

  const clearPendingCreation = () => {
    pendingRef.current = undefined; setPendingCreation(undefined);
    try { sessionStorage.removeItem(PENDING_CREATION_KEY); } catch { /* A retained original ID can only reconcile to the same process. */ }
  };
  const acceptCreation = (terminal: TerminalDescriptor, reveal = true) => {
    assertEnabled();
    setTerminals(current => [...current.filter(item => item.id !== terminal.id), acceptTerminalDescriptor(current.find(item => item.id === terminal.id), terminal)]);
    const actual = activeEnvironment.current;
    const stillCurrent = terminal.scope === "workspace" || !!actual && terminal.threadId === activeThread.current && sessionTerminalMatches(terminal, actual);
    if (stillCurrent) {
      if (terminal.scope === "session" && actual) setSessionTarget(actual);
      setSelectedId(terminal.id);
    }
    clearPendingCreation(); if (reveal && stillCurrent) onShow();
  };
  const sendCreation = async (request: PendingTerminalCreation, reveal = true) => {
    assertEnabled();
    if (creating.current) throw new Error(agentText("终端请求尚未完成，请先核对原请求。", "A terminal request is still pending. Reconcile the original request first."));
    creating.current = true; setBusy(true); setError(undefined);
    try {
      // Save the exact request before any PTY side effect; never mint a retry ID.
      sessionStorage.setItem(PENDING_CREATION_KEY, JSON.stringify(request));
    } catch {
      creating.current = false; setBusy(false);
      throw new Error(agentText("无法保存原终端请求；未创建终端。请允许此标签页存储后重试。", "The original terminal request could not be saved. No terminal was created; enable tab storage and retry."));
    }
    pendingRef.current = request; setPendingCreation(request);
    try {
      const { terminal } = await workspaceClient.json<{ terminal: TerminalDescriptor }>("/api/inspector/terminals", { method: "POST", body: JSON.stringify(request) });
      acceptCreation(terminal, reveal);
      return terminal;
    } catch (cause) {
      console.error("Terminal creation failed:", cause);
      if (cause instanceof WorkspaceClientError && cause.kind === "http") {
        if (cause.code === "terminal_service_changed" || cause.status >= 400 && cause.status < 500 && ![408, 429].includes(cause.status)) clearPendingCreation();
      }
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      if (reveal && (!request.threadId || request.threadId === activeThread.current)) onShow();
      throw cause;
    } finally { creating.current = false; setBusy(false); }
  };
  const close = async (id: string, replacementId?: string) => {
    assertEnabled();
    try {
      const response = await workspaceClient.fetch(`/api/inspector/terminals/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(agentText("终端未能关闭，请核对原终端。", "The terminal could not be closed; reconcile the original terminal."));
      if (selectedId === id) {
        const remaining = terminals.filter(terminal => terminal.id !== id && terminal.status === "running");
        const preferred = replacementId && remaining.some(terminal => terminal.id === replacementId)
          ? replacementId
          : remaining[0]?.id;
        setSelectedId(preferred ?? null);
      }
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  };
  const create = async (folder: FolderTerminalRequest): Promise<TerminalDescriptor | undefined> => {
    assertEnabled();
    try {
      if (openingSession.current) throw new Error(agentText("正在核对会话终端，请等待原操作结束。", "The Session terminal is being resolved. Wait for the original operation to finish."));
      if (creating.current) { onShow(); return undefined; }
      if (pendingRef.current) { await reconcileCreation(true); onShow(); return undefined; }
      if (!serviceId) throw new Error(agentText("终端服务尚未就绪，请重新读取后重试。", "The terminal service is not ready. Reload and retry."));
      const target = folder.scope === "session" ? activeEnvironment.current : null;
      const agentWorkspaceId = folder.scope === "session" ? target?.agentWorkspaceId : workspace?.id;
      const agentWorkspaceRevision = folder.scope === "session" ? target?.agentWorkspaceRevision : workspace?.revision;
      if (!agentWorkspaceId || agentWorkspaceRevision == null || folder.scope === "session" && !target) throw new Error(agentText("会话执行目录未核验，未创建终端。", "The Session execution folder has not been verified. No terminal was created."));
      setSessionTarget(target ?? undefined);
      return await sendCreation({ requestId: crypto.randomUUID(), expectedServiceId: serviceId, scope: folder.scope, agentWorkspaceId, agentWorkspaceRevision, relativePath: folder.relativePath, ...(target ? { threadId: target.threadId } : {}) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); onShow(); return undefined; }
  };
  const reconcileCreation = async (reveal = false) => {
    assertEnabled();
    const request = pendingRef.current;
    if (!request) return;
    if (creating.current) throw new Error(agentText("终端请求尚未完成，请稍后核对。", "A terminal request is still pending. Reconcile it when it finishes."));
    setBusy(true);
    try {
      const query = new URLSearchParams({ agentWorkspaceId: request.agentWorkspaceId, agentWorkspaceRevision: String(request.agentWorkspaceRevision), requestId: request.requestId, ...(request.threadId ? { threadId: request.threadId } : {}) });
      const result = await workspaceClient.json<TerminalCatalog>(`/api/inspector/terminals?${query}`);
      assertEnabled();
      setServiceId(result.serviceId);
      const outcome = terminalCreationReadback(request, result);
      if (outcome.status === "found") { acceptCreation(outcome.terminal, reveal); return outcome.terminal; }
      if (outcome.status === "service-changed") {
        clearPendingCreation();
        throw new Error(agentText("终端服务已重启；原请求不会重放。请明确重新打开终端。", "The terminal service restarted. The original request will not be replayed; explicitly open a new terminal."));
      }
      return await sendCreation(request, reveal);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    finally { setBusy(false); }
  };
  const recoveryAttempted = useRef<string | null>(null);
  useEffect(() => {
    const request = pendingCreation;
    if (!enabled || !request || busy || recoveryAttempted.current === request.requestId) return;
    recoveryAttempted.current = request.requestId;
    void reconcileCreation(false).catch(() => {});
  }, [enabled, pendingCreation, busy, reconcileCreation]);
  const openSession = async (target: SessionTerminalTarget) => {
    assertEnabled();
    const actual = activeEnvironment.current;
    if (!actual || actual.threadId !== target.threadId || actual.agentWorkspaceId !== target.agentWorkspaceId || actual.agentWorkspaceRevision !== target.agentWorkspaceRevision || activeThread.current !== target.threadId)
      throw new Error(agentText("会话或执行目录已变化，请重新打开原会话终端。", "The Session or execution folder changed. Reopen the original Session terminal."));
    if (openingSession.current) throw new Error(agentText("正在核对原会话终端，请稍后重试。", "The original Session terminal is being resolved. Retry when it finishes."));
    openingSession.current = true;
    setSessionTarget(target); setSelectedId(null); setError(undefined); setBusy(true);
    const assertCurrent = () => {
      assertEnabled();
      const current = activeEnvironment.current;
      if (!current || activeThread.current !== target.threadId || current.agentWorkspaceId !== target.agentWorkspaceId || current.agentWorkspaceRevision !== target.agentWorkspaceRevision)
        throw new Error(agentText("会话或目录已切换，未打开其他目标的终端。", "The Session or folder changed. No terminal for another target was opened."));
    };
    try {
      const pending = pendingRef.current;
      if (pending) {
        if (pending.scope !== "session" || pending.threadId !== target.threadId || pending.agentWorkspaceId !== target.agentWorkspaceId || pending.agentWorkspaceRevision !== target.agentWorkspaceRevision)
          throw new Error(agentText("另一目录的终端创建结果未决，请先返回原目录核对请求。", "A terminal creation in another folder is unresolved. Return to that folder and reconcile the original request first."));
        assertCurrent();
        const reconciled = await reconcileCreation(true);
        assertCurrent();
        return reconciled;
      }
      const query = new URLSearchParams({ threadId: target.threadId, agentWorkspaceId: target.agentWorkspaceId, agentWorkspaceRevision: String(target.agentWorkspaceRevision) });
      const catalog = await workspaceClient.json<TerminalCatalog>(`/api/inspector/terminals?${query}`);
      assertCurrent();
      const candidates = catalog.terminals.filter(terminal => terminal.serviceId === catalog.serviceId && terminal.status === "running" && sessionTerminalMatches(terminal, target));
      let remembered: string | null = null;
      try { remembered = sessionStorage.getItem(`pm-v4:terminal-session:${target.threadId}`); } catch { /* Only the authoritative catalog is used. */ }
      const existing = candidates.find(terminal => terminal.id === remembered) ?? candidates[0];
      if (existing) {
        setTerminals(current => [...current.filter(item => item.id !== existing.id), acceptTerminalDescriptor(current.find(item => item.id === existing.id), existing)]);
        setSelectedId(existing.id); onShow();
        return existing;
      }
      const created = await sendCreation({ requestId: crypto.randomUUID(), expectedServiceId: catalog.serviceId, scope: "session", ...target, relativePath: "" });
      assertCurrent();
      return created;
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    finally { openingSession.current = false; setBusy(false); }
  };
  const acceptExit = (id: string, exitCode: number, signal?: number) => {
    assertEnabled();
    setTerminals(current => current.map(terminal => terminal.id === id ? { ...terminal, status: "exited", exitCode, signal: signal ?? null } : terminal));
  };
  // "Run in terminal" is a request from the chat timeline; this surface owns the real PTY.
  const visibleRef = useRef(visibleTerminals);
  visibleRef.current = visibleTerminals;
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  const runningCommand = useRef(false);
  const canRunCommand = enabled && !!environment?.agentWorkspaceId && !!threadId;
  useEffect(() => {
    setTerminalRunAvailable(canRunCommand);
    if (!canRunCommand) return () => setTerminalRunAvailable(false);
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<TerminalRunDetail>).detail;
      if (!detail || typeof detail.requestId !== "string" || typeof detail.command !== "string") return;
      event.preventDefault();
      const fail = (message: string) => { setError(message); reportTerminalRun({ requestId: detail.requestId, ok: false, message }); };
      if (runningCommand.current) { fail(agentText("上一条命令仍在写入终端，请稍后重试。", "The previous command is still being written. Retry shortly.")); return; }
      const target = activeEnvironment.current;
      if (!target) { fail(agentText("当前会话没有可运行命令的执行目录。", "This session has no verified execution folder for a command.")); return; }
      const command = sanitizeTerminalCommand(detail.command);
      if (!command) { fail(agentText("命令为空或只包含控制字符，未写入终端。", "The command is empty or contains only control characters; nothing was written.")); return; }
      runningCommand.current = true;
      void (async () => {
        try {
          const existing = visibleRef.current.find(terminal => terminal.scope === "session" && terminal.threadId === target.threadId && terminal.status === "running");
          const terminal = existing ?? await openSessionRef.current(target);
          if (!terminal) throw new Error(agentText("未找到可写入的会话终端。", "No session terminal was available to receive the command."));
          onShow();
          await writeTerminalCommand(terminal, command);
          setError(undefined);
          reportTerminalRun({ requestId: detail.requestId, ok: true });
        } catch (cause) {
          fail(cause instanceof Error ? cause.message : String(cause));
          onShow();
        } finally { runningCommand.current = false; }
      })();
    };
    window.addEventListener(TERMINAL_RUN_EVENT, handle);
    return () => { window.removeEventListener(TERMINAL_RUN_EVENT, handle); setTerminalRunAvailable(false); };
  }, [canRunCommand, onShow, threadId]);
  return {
    selectedId: selected?.id ?? null, selected, terminals: visibleTerminals, select: setSelectedId, close, enabled: enabled && (!!workspace || !!environment?.agentWorkspaceId || !!pendingCreation),
    create, openSession, busy, error, retry: () => { assertEnabled(); setError(undefined); void (pendingRef.current ? reconcileCreation(true) : refresh()).catch(cause => setError(cause instanceof Error ? cause.message : String(cause))); }, acceptExit,
  };
}

const MAX_TERMINALS_PER_GROUP = 4;
type TerminalPanePlacement = "split-horizontal" | "split-vertical" | "new";
type IndexedTerminal = { terminal: TerminalDescriptor };

export function ExecutionTerminals({ controller: c }: { controller: ExecutionTerminalController }) {
  const [paneIds, setPaneIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [direction, setDirection] = useState<"horizontal" | "vertical">("horizontal");
  const [actionBusy, setActionBusy] = useState(false);
  const selectedId = c.selectedId;
  const terminalKey = c.terminals.map(terminal => terminal.id).join("|");

  useEffect(() => {
    if (!selectedId) return;
    setPaneIds(current => current.includes(selectedId) ? current : [selectedId]);
    setActiveId(selectedId);
  }, [selectedId]);

  useEffect(() => {
    const available = new Set(terminalKey.split("|").filter(Boolean));
    setPaneIds(current => {
      const next = current.filter(id => available.has(id));
      if (next.length > 0) return next;
      return selectedId && available.has(selectedId) ? [selectedId] : [];
    });
    setActiveId(current => current && available.has(current) ? current : selectedId ?? null);
  }, [terminalKey, selectedId]);

  const indexed: IndexedTerminal[] = c.terminals.map(terminal => ({ terminal }));
  const itemById = new Map(indexed.map(item => [item.terminal.id, item]));
  const displayedIds = paneIds.filter(id => itemById.has(id));
  const resolvedIds = displayedIds.length > 0
    ? displayedIds
    : selectedId && itemById.has(selectedId) ? [selectedId] : [];
  const displayed = resolvedIds.map(id => itemById.get(id)!);
  const activeTerminalId =
    activeId && itemById.has(activeId) ? activeId : resolvedIds.at(-1) ?? null;
  const sidebarItems = indexed.filter(item =>
    item.terminal.status === "running" || resolvedIds.includes(item.terminal.id) || item.terminal.id === selectedId);
  const hasSidebar = sidebarItems.length > 1 || resolvedIds.length > 1;
  const disabled = !c.enabled || c.busy || actionBusy;
  const splitDisabled = disabled || resolvedIds.length >= MAX_TERMINALS_PER_GROUP;

  const selectTerminal = (id: string) => {
    c.select(id);
    setActiveId(id);
    setPaneIds(current => current.includes(id) ? current : [id]);
  };

  const createPane = async (placement: TerminalPanePlacement) => {
    if (disabled || placement !== "new" && resolvedIds.length >= MAX_TERMINALS_PER_GROUP) return;
    setActionBusy(true);
    const previous = resolvedIds;
    try {
      const created = await c.create({ scope: "session", relativePath: "" });
      if (!created) return;
      if (placement === "new") {
        setDirection("horizontal");
        setPaneIds([created.id]);
      } else {
        setDirection(placement === "split-vertical" ? "vertical" : "horizontal");
        setPaneIds([...previous, created.id].slice(0, MAX_TERMINALS_PER_GROUP));
      }
      setActiveId(created.id);
    } finally {
      setActionBusy(false);
    }
  };

  const closePane = async (id: string) => {
    if (disabled) return;
    const nextPanes = resolvedIds.filter(item => item !== id);
    setActionBusy(true);
    try {
      await c.close(id, nextPanes[0]);
      setPaneIds(nextPanes);
      setActiveId(current => current === id ? nextPanes[0] ?? null : current);
    } catch {
      // The controller keeps the original terminal and exposes the error.
    } finally {
      setActionBusy(false);
    }
  };

  const actions = <div className="pm-execution-terminal-actions" role="group" aria-label={agentText("终端操作", "Terminal actions")}>
    <button type="button" disabled={splitDisabled} title={agentText("水平分屏（新建终端）", "Split horizontally (new terminal)")} aria-label={agentText("水平分屏", "Split horizontally")} onClick={() => void createPane("split-horizontal")}><SquareSplitHorizontal aria-hidden="true" /></button>
    <button type="button" disabled={splitDisabled} title={agentText("垂直分屏（新建终端）", "Split vertically (new terminal)")} aria-label={agentText("垂直分屏", "Split vertically")} onClick={() => void createPane("split-vertical")}><SquareSplitVertical aria-hidden="true" /></button>
    <button type="button" disabled={disabled} title={agentText("新建终端", "New terminal")} aria-label={agentText("新建终端", "New terminal")} onClick={() => void createPane("new")}><Plus aria-hidden="true" /></button>
    <button type="button" disabled={disabled || !activeTerminalId} title={agentText("删除当前终端", "Close active terminal")} aria-label={agentText("删除当前终端", "Close active terminal")} onClick={() => { if (activeTerminalId) void closePane(activeTerminalId); }}><Trash2 aria-hidden="true" /></button>
  </div>;

  const paneItems = displayed;
  const otherItems = sidebarItems.filter(item => !resolvedIds.includes(item.terminal.id));
  const rowItems = paneItems.length > 1 ? [...paneItems, ...otherItems] : sidebarItems;
  const labelNumberById = new Map(rowItems.map((item, index) => [item.terminal.id, index + 1]));

  const terminalRow = (item: IndexedTerminal) => {
    const active = item.terminal.id === activeTerminalId;
    const number = labelNumberById.get(item.terminal.id) ?? 1;
    const label = item.terminal.scope === "session"
      ? agentText(`终端 ${number}`, `Terminal ${number}`)
      : agentText(`文件夹终端 ${number}`, `Folder terminal ${number}`);
    return <div key={item.terminal.id} className="pm-execution-terminal-row" data-active={active || undefined} data-status={item.terminal.status}>
      <TerminalSquare className="pm-execution-terminal-row-icon" aria-hidden="true" />
      <button type="button" className="pm-execution-terminal-row-main" title={item.terminal.startCwd} onClick={() => selectTerminal(item.terminal.id)}>
        <span className="pm-execution-terminal-status" data-status={item.terminal.status} aria-hidden="true" />
        <span>{label}</span>
      </button>
      <button type="button" className="pm-execution-terminal-row-close" disabled={disabled} title={agentText("结束此终端", "Close this terminal")} aria-label={agentText(`结束${label}`, `Close ${label}`)} onClick={() => void closePane(item.terminal.id)}><X aria-hidden="true" /></button>
    </div>;
  };

  const GroupIcon = direction === "vertical" ? SquareSplitVertical : SquareSplitHorizontal;

  return <div className="pm-execution-terminals">
    {c.busy && !c.selected && <p role="status">{agentText("正在核对会话终端…", "Resolving the Session terminal…")}</p>}
    {c.error && <p role="alert">{c.error} <button type="button" disabled={c.busy} onClick={c.retry}>{agentText("核对原请求", "Reconcile original request")}</button></p>}
    <div className="pm-execution-terminal-shell">
      {displayed.length === 0 ? <>
        <div className="pm-execution-terminal-empty">
          {!c.busy && !c.error && <>
            <p role="status">{agentText("此会话还没有终端。", "This session has no terminal yet.")}</p>
            <button type="button" className="pm-execution-terminal-empty-action" disabled={disabled} onClick={() => void createPane("new")}>{agentText("在当前会话文件夹打开终端", "Open a terminal in this session folder")}</button>
          </>}
        </div>
        {actions}
      </> : <>
        {!hasSidebar && actions}
        <div className="pm-execution-terminal-panes" data-direction={direction} aria-label={agentText("终端分屏", "Terminal panes")}>
          {paneItems.map(item => <div key={item.terminal.id} className="pm-execution-terminal-pane" data-active={item.terminal.id === activeTerminalId || undefined}
            onPointerDown={() => { setActiveId(item.terminal.id); c.select(item.terminal.id); }}>
            <TerminalPanel terminal={item.terminal} active={item.terminal.id === activeTerminalId}
              onExit={(exitCode, signal) => c.acceptExit(item.terminal.id, exitCode, signal)} />
          </div>)}
        </div>
        {hasSidebar && <aside className="pm-execution-terminal-sidebar" aria-label={agentText("终端列表", "Terminal list")}>
          {actions}
          <div className="pm-execution-terminal-sidebar-list">
            {paneItems.length > 1 ? <>
              <div className="pm-execution-terminal-group-header">
                <GroupIcon aria-hidden="true" />
                <span>{direction === "vertical" ? agentText("上下分屏", "Stacked") : agentText("并排分屏", "Side by side")}</span>
                <span className="pm-execution-terminal-group-count">{paneItems.length}</span>
              </div>
              {paneItems.map(terminalRow)}
              {otherItems.length > 0 && <div className="pm-execution-terminal-sidebar-separator" role="separator" />}
              {otherItems.map(terminalRow)}
            </> : sidebarItems.map(terminalRow)}
          </div>
        </aside>}
      </>}
    </div>
  </div>;
}
