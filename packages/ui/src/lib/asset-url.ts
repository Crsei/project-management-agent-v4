/**
 * Resolve a public asset for the current Vite application. Source-first packages
 * are bundled by the consuming app, so `BASE_URL` follows that app's mount
 * (`/pm/` or `/agent/`) instead of a hard-coded PM path.
 */
export function assetUrl(path: string): string {
  const env = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env
  const base = (env?.BASE_URL ?? "/").replace(/\/?$/, "/")
  return `${base}${path.replace(/^\//, "")}`
}
