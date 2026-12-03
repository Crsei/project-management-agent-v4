#!/usr/bin/env node
/**
 * Guard for the portable PM view export.
 *
 * The export must stay copyable into another repository: no v4 path aliases,
 * workspace packages, host service modules or relative escapes. MANIFEST.md
 * carries the machine-checked file list so drift is visible in review.
 */
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "apps/web/src/pm-views-port",
)

const forbidden = [
  [/from\s+["']@\//, "v4 `@/` alias import"],
  [/from\s+["']@pm\//, "workspace `@pm/*` import"],
  [/from\s+["']@agent\//, "Agent workspace import"],
  [/from\s+["']react-router/, "react-router import"],
  [/\buseQuery\b/, "React Query usage"],
  [/\bProjectManagementClient\b/, "host service client"],
  [/\bfetch\s*\(/, "direct fetch"],
  [/\bnew\s+WebSocket\b/, "WebSocket usage"],
]

const sourceExtensions = new Set([".ts", ".tsx", ".css", ".html", ".json", ".d.ts"])
const importPattern = /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']|@import\s+["']([^"']+)["']/g

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (entry.name === "node_modules") continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await walk(full)))
    else files.push(full)
  }
  return files
}

const files = await walk(root)
const problems = []
const actual = new Set()

for (const file of files) {
  const relative = path.relative(root, file).split(path.sep).join("/")
  if (relative.endsWith(".md")) continue
  actual.add(relative)

  const extension = path.extname(file)
  if (!sourceExtensions.has(extension) && !file.endsWith(".d.ts")) continue
  const source = await readFile(file, "utf8")

  for (const [pattern, label] of forbidden)
    if (pattern.test(source)) problems.push(`${relative}: ${label}`)

  for (const match of source.matchAll(importPattern)) {
    const specifier = match[1] ?? match[2]
    if (!specifier?.startsWith(".")) continue
    const target = path.resolve(path.dirname(file), specifier)
    if (target !== root && !target.startsWith(root + path.sep))
      problems.push(`${relative}: escapes export root -> ${specifier}`)
  }
}

const manifest = await readFile(path.join(root, "MANIFEST.md"), "utf8")
const block = manifest.match(/<!-- files:start -->([\s\S]*?)<!-- files:end -->/)
if (!block) problems.push("MANIFEST.md: missing files:start/files:end block")
else {
  const listed = new Set(
    [...block[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]),
  )
  for (const file of actual)
    if (!listed.has(file)) problems.push(`MANIFEST.md: missing ${file}`)
  for (const file of listed)
    if (!actual.has(file)) problems.push(`MANIFEST.md: stale ${file}`)
}

if (problems.length) {
  console.error(`pm view port check failed (${problems.length}):`)
  for (const problem of problems) console.error(`- ${problem}`)
  process.exit(1)
}
console.log(
  JSON.stringify({ status: "ok", root: path.relative(process.cwd(), root), files: actual.size }),
)
