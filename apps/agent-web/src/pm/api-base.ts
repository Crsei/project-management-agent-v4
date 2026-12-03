/**
 * Same-origin PM/Agent HTTP paths for the extracted Agent Web application.
 * The gateway owns `/agent/api` for the Agent service and `/api` for PM.
 * Only contract-level path helpers live here; no PM storage is read directly.
 */
export const PM_API_BASE = "/api";
export const AGENT_API_BASE = "/agent/api";

/** PM paths are already gateway-relative (`/api/v1/...`). */
export function pmApiUrl(path: string): string {
  if (!path.startsWith("/")) throw new TypeError("PM API paths must start with /");
  return path;
}

/** Agent service paths are already gateway-relative (`/api/...`). */
export function agentApiUrl(path: string): string {
  if (!path.startsWith("/")) throw new TypeError("Agent API paths must start with /");
  return `${AGENT_API_BASE}${path.slice("/api".length)}`;
}
