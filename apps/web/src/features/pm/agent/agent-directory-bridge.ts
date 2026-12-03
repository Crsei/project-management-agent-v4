export type DesktopDirectoryBridge = { choose: () => Promise<string | null> }

type DesktopWorkspaceWindow = Window & {
  desktopWorkspace?: { directories?: DesktopDirectoryBridge }
}

/** Optional Electron preload bridge; the browser keeps the server-side picker. */
export function desktopDirectoryBridge(): DesktopDirectoryBridge | null {
  if (typeof window === "undefined") return null
  return (window as DesktopWorkspaceWindow).desktopWorkspace?.directories ?? null
}
