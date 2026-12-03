export type AgentContext = {
  workspaceId?: string | null;
  projectId?: string | null;
  entityId?: string | null;
  taskId?: string | null;
  threadId?: string | null;
  runId?: string | null;
  returnTo?: string | null;
  view?: string | null;
  hash?: string | null;
} & Record<string, string | null | undefined>;

/**
 * PM's only builder for same-origin Agent Web links. Callers supply the target
 * route and explicit context; no PM URL is accepted as an Agent scope.
 */
export function agentUrl(path: string, context: AgentContext = {}): string {
  const normalized = path.startsWith("/agent") ? path : `/agent/${path.replace(/^\/+/, "")}`;
  const url = new URL(normalized, "https://agent.invalid");
  const { hash, ...params } = context;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, value);
  }
  if (hash) url.hash = hash;
  return `${url.pathname}${url.search}${url.hash}`;
}
