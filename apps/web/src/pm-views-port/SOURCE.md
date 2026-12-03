# PM view port — source record

- Source repository: `project-management-agent-v4`
- Source baseline: `4c48a57d8ba9936b6b2fd57aa0fef63041be5489` (`main`, 2026-11-22)
- Extraction date: 2026-11-24
- Source license: AGPL-3.0-only (repository `license` field)
- Copy method: plain file copy into this directory. No workspace dependency,
  submodule, package link or cross-repository import. The target repository
  builds these files from its own `node_modules`.

## Source paths

| Export path | Source path |
| --- | --- |
| `views/pm/*` | `apps/web/src/views/pm/*` |
| `components/blocks/*` | `apps/web/src/components/blocks/*` |
| `components/ui/*` | `apps/web/src/components/ui/*` (rewritten one-line adapters) |
| `lib/{work-items-model,schedule-view-model,schedule-date-utils,data-table-model,filter-model,grouped-items-model,work-items-view,canvas-*,redact}.ts` | `apps/web/src/lib/*` |
| `lib/{utils,runtime-status,overlay-layer}.ts(x)` | `packages/ui/src/lib/*` |
| `radix/*` | `packages/ui/src/radix/*` |
| `fixture/theme.css` | `apps/web/src/styles/theme.css` |
| `lib/pm-messages.ts` | trimmed from `packages/ui/src/lib/i18n-messages.ts` |
| `lib/pm-copy.tsx`, `lib/i18n-core.ts`, `fixture/*` | written for this export |

## Changes applied while copying

- Removed every `@/` alias and `@pm/*` workspace import; relative paths only.
- Replaced `@/lib/i18n-provider` + `useI18n()` with `lib/pm-copy` + `usePmCopy()`.
- Replaced `apps/web/src/lib/runtime-status.ts` and `lib/utils.ts` re-exports with
  the `@pm/ui` implementations they pointed at.
- Trimmed i18n messages to the keys the exported tree uses, plus all
  `schedule.*` and `canvas.*` keys referenced through template literals.
- Added the static fixture, standalone Vite config and copy of theme tokens.
- No PM business rule, service call, permission check or write path was copied.

Files keep the AGPL-3.0-only license of the source repository.
