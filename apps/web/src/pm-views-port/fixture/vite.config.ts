import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

/** Standalone fixture: no v4 alias, proxy, provider or server is required. */
export default defineConfig({
  root: decodeURIComponent(new URL(".", import.meta.url).pathname),
  plugins: [react(), tailwindcss()],
  server: { host: "127.0.0.1", port: 4328, strictPort: true },
})
