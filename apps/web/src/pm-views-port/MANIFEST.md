# PM view port — manifest

Baseline `4c48a57d8ba9936b6b2fd57aa0fef63041be5489`. The list between the
markers is machine-checked against the directory by `scripts/check-pm-port.mjs`
in the v4 repository; add or remove files there first, then update this list.

## Units

| Unit | Entry | Source closure |
| --- | --- | --- |
| Contracts and models | `views/pm/controlled-contracts.ts`, `views/pm/project-collection-contracts.ts`, `lib/*` | copied |
| UI kit adapters | `components/ui/*` → `radix/*` | copied, rewritten |
| Blocks | `components/blocks/*` | copied |
| Project collection | `views/pm/project-collection.tsx` | copied, one variant switch |
| Dashboard | `views/pm/dashboard.tsx` | copied, four product variants |
| Copy | `lib/pm-copy.tsx`, `lib/pm-messages.ts` | new, trimmed |
| Fixture | `fixture/*` | new, static data |

## Files

<!-- files:start -->
- `components/blocks/canvas-annotations.module.css`
- `components/blocks/canvas-frame.tsx`
- `components/blocks/canvas-note.tsx`
- `components/blocks/data-table.module.css`
- `components/blocks/data-table.tsx`
- `components/blocks/filter-card.module.css`
- `components/blocks/filter-card.tsx`
- `components/blocks/filter-toolbar.tsx`
- `components/blocks/grouped-list.module.css`
- `components/blocks/grouped-list.tsx`
- `components/blocks/timeline.module.css`
- `components/blocks/timeline.tsx`
- `components/blocks/work-item-properties.tsx`
- `components/blocks/work-item.tsx`
- `components/blocks/work-items-board-base.module.css`
- `components/blocks/work-items-board-base.tsx`
- `components/blocks/work-items-views.tsx`
- `components/blocks/work-items.module.css`
- `components/blocks/workflow-canvas.module.css`
- `components/blocks/workflow-canvas.tsx`
- `components/ui/avatar.tsx`
- `components/ui/badge.tsx`
- `components/ui/button.tsx`
- `components/ui/canvas-edge.module.css`
- `components/ui/canvas-edge.tsx`
- `components/ui/canvas-node.module.css`
- `components/ui/canvas-node.tsx`
- `components/ui/canvas-port.tsx`
- `components/ui/checkbox.tsx`
- `components/ui/combobox.tsx`
- `components/ui/context-menu.tsx`
- `components/ui/data-region.tsx`
- `components/ui/dialog.tsx`
- `components/ui/dropdown-menu.tsx`
- `components/ui/field.tsx`
- `components/ui/input.tsx`
- `components/ui/popover.tsx`
- `components/ui/progress.tsx`
- `components/ui/radix-select.tsx`
- `components/ui/runtime-status-badge.tsx`
- `components/ui/select.tsx`
- `components/ui/sheet.tsx`
- `components/ui/table.tsx`
- `css-modules.d.ts`
- `fixture/data.ts`
- `fixture/fixture.css`
- `fixture/index.html`
- `fixture/index.tsx`
- `fixture/main.tsx`
- `fixture/theme.css`
- `fixture/vite.config.ts`
- `lib/canvas-config.ts`
- `lib/canvas-index.ts`
- `lib/canvas-layout.ts`
- `lib/canvas-model.ts`
- `lib/canvas-validation.ts`
- `lib/data-table-model.ts`
- `lib/filter-model.ts`
- `lib/grouped-items-model.ts`
- `lib/i18n-core.ts`
- `lib/overlay-layer.tsx`
- `lib/pm-copy.tsx`
- `lib/pm-messages.ts`
- `lib/redact.ts`
- `lib/runtime-status.ts`
- `lib/schedule-date-utils.ts`
- `lib/schedule-view-model.ts`
- `lib/utils.ts`
- `lib/work-items-model.ts`
- `lib/work-items-view.ts`
- `package.json`
- `radix/alert.tsx`
- `radix/avatar.tsx`
- `radix/badge.module.css`
- `radix/badge.tsx`
- `radix/button-tooltip.tsx`
- `radix/button.tsx`
- `radix/checkbox.tsx`
- `radix/combobox.tsx`
- `radix/context-menu.tsx`
- `radix/data-region.module.css`
- `radix/data-region.tsx`
- `radix/dialog.tsx`
- `radix/dropdown-menu.tsx`
- `radix/empty.tsx`
- `radix/field.tsx`
- `radix/input.tsx`
- `radix/popover.tsx`
- `radix/progress.tsx`
- `radix/radix-select.tsx`
- `radix/render-slot.ts`
- `radix/runtime-status-badge.tsx`
- `radix/select.tsx`
- `radix/sheet.module.css`
- `radix/sheet.tsx`
- `radix/skeleton.tsx`
- `radix/table.tsx`
- `radix/theme-boundary.tsx`
- `tsconfig.json`
- `views/pm/controlled-contracts.ts`
- `views/pm/controlled-presentation.tsx`
- `views/pm/dashboard-1.module.css`
- `views/pm/dashboard-2.module.css`
- `views/pm/dashboard-3.module.css`
- `views/pm/dashboard-4.module.css`
- `views/pm/dashboard.tsx`
- `views/pm/dashboards-views.module.css`
- `views/pm/presentation-page.tsx`
- `views/pm/project-card-visibility.ts`
- `views/pm/project-collection-contracts.ts`
- `views/pm/project-collection-rows.tsx`
- `views/pm/project-collection.tsx`
- `views/pm/project-health.ts`
- `views/pm/project-list-1.module.css`
- `views/pm/project-list-2-surface.tsx`
- `views/pm/project-list-2.module.css`
- `views/pm/project-list-3.module.css`
- `views/pm/project-list-4-surface.tsx`
- `views/pm/project-list-4.module.css`
- `views/pm/projects-views.module.css`
<!-- files:end -->
