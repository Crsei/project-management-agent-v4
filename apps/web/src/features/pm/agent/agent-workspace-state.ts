import { useSyncExternalStore } from "react";
import type { AgentWorkspace, ExecutionSelection } from "@agent-workspace/contracts/chat";
import { workspaceClient } from "@/lib/agent-client";

export const CHAT_ONLY_SELECTION: ExecutionSelection = { version: 2, agentWorkspaceId: null, agentWorkspaceRevision: null };
export function workspaceExecutionSelection(workspace: AgentWorkspace): ExecutionSelection {
  return { version: 2, agentWorkspaceId: workspace.id, agentWorkspaceRevision: workspace.revision };
}

type State = { workspaces: AgentWorkspace[]; loading: boolean; error?: string };
let state: State = { workspaces: [], loading: true };
const listeners = new Set<() => void>();
let refreshSequence = 0;

function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function usePmChatState() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => state,
    () => state,
  );
}

export function acceptAgentWorkspace(workspace: AgentWorkspace) {
  refreshSequence++;
  update({ workspaces: [...state.workspaces.filter(item => item.id !== workspace.id), workspace], loading: false, error: undefined });
}

export async function refreshAgentWorkspaces(): Promise<void> {
  const sequence = ++refreshSequence;
  update({ loading: true });
  try {
    const response = await workspaceClient.json<{ workspaces: AgentWorkspace[] }>("/api/agent-workspaces");
    if (sequence === refreshSequence) update({ workspaces: response.workspaces, loading: false, error: undefined });
  } catch (cause) {
    if (sequence === refreshSequence) update({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
  }
}
