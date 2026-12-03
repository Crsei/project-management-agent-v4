import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = new URL("../src/", import.meta.url);
const pkg = new URL("../../../packages/", import.meta.url);
const vendor = new URL("../../../vendor/", import.meta.url);

const aliases = [
  ["@agent/", new URL("./features/agent/", src).href],
  ["@/", src.href],
  ["@contracts/", new URL("./contracts/src/", pkg).href],
  ["@pm/ui/lib/", new URL("./ui/src/lib/", pkg).href],
  ["@pm/ui/radix/", new URL("./ui/src/radix/", pkg).href],
  ["@pm/ui/base/", new URL("./ui/src/base/", pkg).href],
  ["@pm-schema/", new URL("./pm-schema/", pkg).href],
  ["@pm/openhands-source/", new URL("./openhands-extensions/src/", vendor).href],
  ["@pm/cc-switch-source/", new URL("./cc-switch/src/", vendor).href],
];
const exact = new Map([
  ["@contracts", new URL("./contracts/src/client.ts", pkg).href],
  ["@pm/ui", new URL("./ui/src/index.ts", pkg).href],
  ["@pm/views", new URL("./pm-views/index.tsx", pkg).href],
  ["@pm-schema", new URL("./pm-schema/index.ts", pkg).href],
  ["@pm/openhands-extensions", new URL("./openhands-extensions/src/web/index.tsx", vendor).href],
]);

const candidates = [".ts", ".tsx", "/index.ts", "/index.tsx"];
function existing(base) {
  const path = fileURLToPath(base);
  if (existsSync(path) && !path.endsWith("/")) return base;
  for (const suffix of candidates) {
    const next = base + suffix;
    if (existsSync(fileURLToPath(next))) return next;
  }
  return base;
}

export async function resolve(specifier, context, nextResolve) {
  const mapped = exact.get(specifier);
  if (mapped) return { url: existing(mapped), shortCircuit: true };
  for (const [prefix, base] of aliases) {
    if (!specifier.startsWith(prefix)) continue;
    return { url: existing(base + specifier.slice(prefix.length)), shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
