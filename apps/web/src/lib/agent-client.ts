import { createWorkspaceClient } from "@agent-workspace/client-runtime";

/**
 * PM's same-origin Agent API client. PM mounts the Agent under `/pm-api/agent`
 * so PM keeps one origin while Agent Web owns `/agent`. Browser HttpOnly access
 * cookies stay in fetch/WebSocket; no token is persisted here.
 */
export const workspaceClient = createWorkspaceClient({
  baseUrl: typeof window === "undefined" ? undefined : window.location.origin,
  basePath: "/pm-api/agent",
});
