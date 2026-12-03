/**
 * The PM public gateway is mounted at `/pm-api` so one browser origin can host
 * Paseo (`/`) and PM (`/pm/`, `/pm-api/`). The prefix is a path alias of PM's
 * gateway root, so client paths keep their `/api/v1/...` shape behind it:
 * `/pm-api/api/v1/auth/me`. PM's own gateway serves the same prefix for
 * standalone deployments; `VITE_PM_API_BASE` overrides it for legacy root mounts.
 */
const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
const configured = env?.VITE_PM_API_BASE?.trim();

export const PM_API_BASE = (configured ? configured : "/pm-api").replace(/\/+$/, "");

/** Absolute URL for a gateway path (`/api/...`, `/agent/...`, `/health/...`). */
export function pmApiUrl(path: string): string {
  if (!path.startsWith("/")) throw new TypeError("PM API paths must start with /");
  return `${PM_API_BASE}${path}`;
}

/** The gateway root as the `baseUrl` expected by `ProjectManagementClient`. */
export function pmApiBaseUrl(origin: string = window.location.origin): string {
  return new URL(`${PM_API_BASE}/`, origin).href;
}
