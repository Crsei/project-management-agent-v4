import { createHash } from "node:crypto"
import { readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite"
import { openHandsProvenancePlugin } from "../../vendor/openhands-extensions/scripts/web-build.mjs"

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url))

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, workspaceRoot, ""), ...process.env }
  const port = Number(env.AGENT_CHAT_WEB_PORT ?? 4327)
  const webBase = "/agent/"
  let resolvedRoot = workspaceRoot
  // LightningCSS resolves imported KaTeX fonts to root-absolute `/assets/`.
  // Rewrite the extracted build and its provenance marker together.
  const rebaseCssAssetUrls: Plugin = {
    name: "agent-web-base-asset-urls",
    apply: "build",
    configResolved(config) { resolvedRoot = config.root },
    async closeBundle() {
      const dist = path.resolve(resolvedRoot, "dist")
      const markerPath = path.join(dist, "openhands-provenance.json")
      const markerText = await readFile(markerPath, "utf8").catch(() => undefined)
      const marker = markerText ? JSON.parse(markerText) as { files: { path: string; sha256: string; bytes: number }[] } : undefined
      let changed = false
      const assets = path.join(dist, "assets")
      for (const name of await readdir(assets).catch(() => [])) {
        if (!name.endsWith(".css")) continue
        const file = path.join(assets, name)
        const text = await readFile(file, "utf8")
        const next = text.replace(/url\((["']?)\/assets\//g, `url($1${webBase}assets/`)
        if (next === text) continue
        await writeFile(file, next)
        const entry = marker?.files.find(item => item.path === path.posix.join("assets", name))
        if (entry) {
          entry.sha256 = createHash("sha256").update(next).digest("hex")
          entry.bytes = Buffer.byteLength(next)
          changed = true
        }
      }
      if (marker && changed) await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`)
    },
  }
  const agentTarget = new URL(env.AGENT_WORKSPACE_API_URL ?? `http://127.0.0.1:${env.AGENT_WORKSPACE_API_PORT ?? 4325}`)
  if (!['http:', 'https:'].includes(agentTarget.protocol) || agentTarget.username || agentTarget.password) {
    throw new Error("AGENT_WORKSPACE_API_URL must be an HTTP(S) server URL without credentials.")
  }
  const pmTarget = new URL(env.PM_API_URL ?? "http://127.0.0.1:4194")
  if (!['http:', 'https:'].includes(pmTarget.protocol) || pmTarget.username || pmTarget.password) {
    throw new Error("PM_API_URL must be an HTTP(S) server URL without credentials.")
  }
  // The gateway routes `/agent/*` here; direct dev access uses the same base.
  // The Agent UI must never resolve `@` into apps/web; `@` is local to this app.
  const agentApi: ProxyOptions = {
    target: agentTarget.href,
    changeOrigin: false,
    rewriteWsOrigin: false,
    ws: true,
    xfwd: false,
    timeout: 0,
    proxyTimeout: 0,
    rewrite: path => path.replace(/^\/agent(?=\/api(?:\/|\?|$))/, ""),
  }
  const agentService: ProxyOptions = {
    target: agentTarget.href,
    changeOrigin: false,
    rewriteWsOrigin: false,
    ws: true,
    xfwd: false,
    timeout: 0,
    proxyTimeout: 0,
  }
  const pmProxy: ProxyOptions = {
    target: pmTarget.href,
    changeOrigin: false,
  }
  const hmrPort = env.VITE_HMR_CLIENT_PORT ? Number(env.VITE_HMR_CLIENT_PORT) : undefined
  return {
    base: "/agent/",
    envDir: mode === "test" ? false : workspaceRoot,
    plugins: [react(), tailwindcss(), openHandsProvenancePlugin(), rebaseCssAssetUrls],
    resolve: {
      alias: [
        { find: /^@pm\/ui$/, replacement: fileURLToPath(new URL("../../packages/ui/src/index.ts", import.meta.url)) },
        { find: /^@pm\/ui\/(.*)$/, replacement: fileURLToPath(new URL("../../packages/ui/src/$1", import.meta.url)) },
        { find: /^@pm\/views$/, replacement: fileURLToPath(new URL("../../packages/pm-views/index.tsx", import.meta.url)) },
        { find: /^@contracts$/, replacement: fileURLToPath(new URL("../../packages/contracts/src/client.ts", import.meta.url)) },
        { find: /^@contracts\/(.*)$/, replacement: fileURLToPath(new URL("../../packages/contracts/src/$1", import.meta.url)) },
        { find: /^@pm-schema$/, replacement: fileURLToPath(new URL("../../packages/pm-schema/index.ts", import.meta.url)) },
        { find: /^@pm-schema\/(.*)$/, replacement: fileURLToPath(new URL("../../packages/pm-schema/$1", import.meta.url)) },
        { find: /^@pm\/openhands-extensions$/, replacement: fileURLToPath(new URL("../../vendor/openhands-extensions/src/web/index.tsx", import.meta.url)) },
        { find: /^@pm\/openhands-source\/(.*)$/, replacement: fileURLToPath(new URL("../../vendor/openhands-extensions/src/$1", import.meta.url)) },
        { find: /^@pm\/cc-switch-source\/(.*)$/, replacement: fileURLToPath(new URL("../../vendor/cc-switch/src/$1", import.meta.url)) },
        { find: /^@openhands\/extensions\/integrations$/, replacement: fileURLToPath(new URL("../../vendor/openhands-extensions/extensions/integrations/index.js", import.meta.url)) },
        { find: "@agent", replacement: fileURLToPath(new URL("./src/features/agent", import.meta.url)) },
        { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      ],
      dedupe: ["react", "react-dom", "react-router", "react-router-dom", "@assistant-ui/react", "@tanstack/react-query", "i18next", "react-i18next", "@pm/ui"],
    },
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      proxy: {
        "^/agent/api(?:/|\\?|$)": agentApi,
        "/mcp": agentService,
        "/oauth": agentService,
        "/.well-known": agentService,
        "/api": pmProxy,
        "/health": pmProxy,
        "/openapi.json": pmProxy,
      },
      hmr: hmrPort ? { clientPort: hmrPort } : undefined,
      watch: { usePolling: env.CHOKIDAR_USEPOLLING === "true" },
    },
    preview: { host: "127.0.0.1", port, strictPort: true },
    build: { outDir: "dist", emptyOutDir: true },
  }
})
