# PM view port

Status: P0–P3 (project list + dashboard) exported and fixture-verified on
2026-11-24. This directory is one export unit; `PORT.md`, `SOURCE.md` and
`MANIFEST.md` cover both page packages in it. Member directory, documents
workbench, issue detail and project detail are outside this export; see
**Known gaps**.

- Source commit: `4c48a57d8ba9936b6b2fd57aa0fef63041be5489` (see `SOURCE.md`)
- File list: `MANIFEST.md`
- Guard: `node scripts/check-pm-port.mjs` from the v4 repository
- Typecheck: `tsc -p tsconfig.json` inside this directory
- Fixture: `pnpm exec vite --config fixture/vite.config.ts` → `http://127.0.0.1:4328/`

## Export API

| Module | Exports |
| --- | --- |
| `views/pm/project-collection.tsx` | `ProjectCollectionView`, `ProjectSelect` |
| `views/pm/project-collection-contracts.ts` | `ProjectCollectionRecord`, `ProjectCollectionViewProps`, `ProjectCollectionReadModel`, `ProjectCollectionViewInteraction`, `ProjectCollectionCapabilities`, `ProjectCollectionActions`, `ProjectCollectionQuickView` |
| `views/pm/dashboard.tsx` | `DashboardView` |
| `views/pm/controlled-contracts.ts` | `DashboardViewProps`, `ControlledIssueRecord`, `ControlledIssueCatalog`, `PmControlledData`, `PmControlledSurface`, `PmActivityRecord`, `AvailableCount`, `ProjectDetailViewProps`, `IssueCollectionViewProps` |
| `views/pm/presentation-page.tsx` | `PmPage`, `PmSearch` |
| `lib/pm-copy.tsx` | `PmCopyProvider`, `usePmCopy`, `PmCopy` |
| `components/blocks/*` | `DataTable`, `WorkItemRow`, `WorkItemProperties`, `Timeline`, `WorkflowCanvas`, `Board`, `GroupedList`, `FilterCard`, `FilterToolbar` |
| `components/ui/*` | Adapter stubs; each re-exports one module from `radix/` |

Frozen view contracts: `ControlledIssueRecord`, `ProjectCollectionRecord`,
`DashboardViewProps`. Hosts map their own rows into these types; the view never
reads a service, repository or session.

## Structure inventory

### Project collection

- Page header: title, description, page actions, create button, query search,
  sort, participant-count filter, quick view, filter trigger, clear action,
  reading-position restore.
- Filter card (host conditions): business status, participant count, completion,
  updated window, archive scope, starred.
- Variants:
  - `cover` (`pm-project-list-1`): summary line, project cards with cover art,
    status, identifier/title, cycle, health meter, due date, closed/total tasks.
  - `browse` (`pm-project-list-2`): grid cards with cover, owner, members,
    progress and task summary.
  - `table` (`pm-project-list-3`): columns project, owner, health, milestone,
    team, updated; optional hidden columns, sort keys and row actions.
  - `compact` (`pm-project-list-4`): dense rows with status dot, identifier,
    title, health/due/task counts; optional issue-summary rail.
- Interaction slots: selected row, context-menu wrapper, secondary project
  action, create dialog, feedback, pending request identity.

### Dashboard

- Shared: title/description, refresh action, search toolbar, `DataRegion`
  states, reading position, focus identity.
- `dashboard1`: metrics (projects/issues/overdue), state distribution, issue
  timeline, project table, workspace issue list, rail with current project and
  activity.
- `dashboard2`: quick actions, four metrics, timeline panel, project cards,
  distribution and current project, issue list, rail with activity and people.
- `dashboard3`: summary strip, schedule coverage, distribution, current project,
  milestones, people, activity, project/issue detail tables.
- `dashboard4`: header, dependency canvas, project summary table, rail with
  distribution/current project/activity.
- Region overrides: `regions` can replace or hide any region with `null`.

## Adaptation notes

| Before | After |
| --- | --- |
| `@/components/ui/*` | `../../components/ui/*` → `radix/*` (adapter layer) |
| `@/components/blocks/*` | `../../components/blocks/*` |
| `@/lib/*` | `../../lib/*` |
| `@/lib/i18n-provider` + `useI18n()` | `lib/pm-copy` + `usePmCopy()` |
| `@pm/ui/radix/*` | `radix/*` |
| `@pm/ui/lib/*` | `lib/{utils,runtime-status,overlay-layer}` |
| `apps/web/src/lib/i18n-core.ts` | `lib/i18n-core.ts` local compatibility helper |
| `apps/web/src/styles/theme.css` | `fixture/theme.css` |

`components/ui/*` is the single mapping point for the target UI kit. Replace
each stub, keep the named exports.

`usePmCopy()` returns `locale`, `text(zh, en)`, `t(key, values)`, `builtIn`,
`resolve`, `number` and `date`. View-owned copy uses `text` or explicit literals;
`t` only covers library-owned kit strings.

## Fixture

`fixture/index.tsx` renders both packages from static props only. It exposes
page/variant/locale/theme switches and reports every callback in a status line.
No fetch, router, auth, store or host provider runs.

`fixture/vite.config.ts` has its own root (no v4 aliases/proxies) and
`fixture/fixture.css` scopes Tailwind source scanning to this directory.

Verified in Chromium: `cover`, `browse`, `table`, `compact`,
`dashboard1`–`dashboard4`, zh-CN and en, light and dark, 1365 px and 390 px,
no console errors and no horizontal overflow at 390 px. The same fixture also
built and rendered from a clean `/tmp` copy after `pnpm install` resolved only
the dependencies declared in `package.json`.

## Known gaps

1. **UI kit**: `radix/*` is the v4 Radix kit, not the target Base UI kit. Map
   `components/ui/*` stubs; overlay/portal helpers (`theme-boundary`,
   `overlay-layer`) need target equivalents. `segmented` is not required by
   these pages.
2. **i18n**: 157 library-owned keys are trimmed into `lib/pm-messages.ts`.
   Target localization (`gt-react`) must replace `PmCopyProvider` or feed it.
   Business strings in records remain literal by contract.
3. **Canvas compatibility**: `lib/i18n-core.ts` keeps `uiMessage`, `uiTextFields`,
   `uiTextError` and `resolveUiText` for canvas validation. Replace it with the
   target copy engine or keep it as a local helper.
4. **CSS**: CSS modules plus Tailwind v4 utility classes. `fixture/theme.css`
   copies the v4 semantic tokens; the target must map `--background`,
   `--surface`, `--border`, `--accent`, status tokens, radii and control heights.
   Module class names are private and must not be targeted from outside.
5. **Covers**: project cover images come from `readModel.renderCover`; the
   fixture uses the `artwork` index and gradient classes. No image assets ship.
6. **Variants**: the exported component keeps the product view switch
   (`cover`/`browse`/`table`/`compact`, `dashboard1`–`dashboard4`). Lab-only
   multi-version pages and scenario controllers were not copied.
7. **Dependency canvas**: `DashboardView` accepts
   `regions.dependencyMap`/`readModel.dependencyMap` typed by `WorkflowCanvas`
   and needs `@xyflow/react`; the fixture leaves it undefined.
8. **Not exported (blocked by target decisions)**: member directory (multi-user
   authorization), documents workbench (SQLite/file authority), issue detail and
   project detail (target still decides native vs port). Their contracts remain
   in `controlled-contracts.ts` as reference and are not part of the accepted API.
9. **Filters**: `ProjectCollectionView` renders host-supplied `FilterCondition`
   values; condition evaluation and persistence stay in the host.
10. **Host data**: `ProjectSummaryIssues` is exported for the compact rail, but
    its issue projections and navigation remain target-owned.
