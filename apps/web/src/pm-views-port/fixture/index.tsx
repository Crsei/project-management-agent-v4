import { useState } from "react"
import { PmCopyProvider, type PmCopyLocale } from "../lib/pm-copy"
import { DashboardView } from "../views/pm/dashboard"
import { ProjectCollectionView } from "../views/pm/project-collection"
import type {
  DashboardViewProps,
  PmControlledSurface,
} from "../views/pm/controlled-contracts"
import type {
  ProjectCollectionViewInteraction,
  ProjectCollectionViewProps,
} from "../views/pm/project-collection-contracts"
import {
  dashboardFixture,
  projectCollectionFixture,
  projectCollectionInteraction,
} from "./data"

type Page = "projects" | "dashboard"
type ProjectVariant = ProjectCollectionViewProps["variant"]
type DashboardVariant = DashboardViewProps["variant"]

const projectVariants: readonly ProjectVariant[] = ["cover", "browse", "table", "compact"]
const dashboardVariants: readonly DashboardVariant[] = [
  "dashboard1",
  "dashboard2",
  "dashboard3",
  "dashboard4",
]

/** Static harness: only controlled props, no fetch, router, auth or host session. */
export function PmPortFixture() {
  const [locale, setLocale] = useState<PmCopyLocale>("zh-CN")
  const [page, setPage] = useState<Page>("projects")
  const [projectVariant, setProjectVariant] = useState<ProjectVariant>("cover")
  const [dashboardVariant, setDashboardVariant] = useState<DashboardVariant>("dashboard1")
  const [theme, setTheme] = useState<"light" | "dark">("light")
  const [notice, setNotice] = useState("")
  const [surface, setSurface] = useState<PmControlledSurface>({ interactive: true })
  const [projectInteraction, setProjectInteraction] = useState<ProjectCollectionViewInteraction>(
    projectCollectionInteraction("cover"),
  )
  const [dashboardInteraction, setDashboardInteraction] = useState<DashboardViewProps["interaction"]>({
    selectedProjectId: null,
    query: "",
  })

  const report = (action: string) => {
    setNotice(action)
    setSurface((previous) => ({ ...previous, pendingRequestId: action }))
  }

  const projects = {
    ...projectCollectionFixture(projectVariant, locale, projectInteraction),
    ...surface,
    interaction: projectInteraction,
    actions: {
      setInteraction: setProjectInteraction,
      create: () => report("fixture:create-project"),
      edit: (id: string) => report(`fixture:edit-project:${id}`),
      star: (id: string) => report(`fixture:star-project:${id}`),
      openFullDetails: (id: string) => report(`fixture:open-project:${id}`),
    },
  } satisfies ProjectCollectionViewProps

  const dashboard = {
    ...dashboardFixture(dashboardVariant, locale, dashboardInteraction),
    ...surface,
    interaction: dashboardInteraction,
    actions: {
      setInteraction: setDashboardInteraction,
      refresh: () => report("fixture:refresh"),
      openProject: (id: string) => report(`fixture:open-project:${id}`),
      openIssue: (item: { id: string }) => report(`fixture:open-issue:${item.id}`),
      openIssues: () => report("fixture:open-issues"),
      createProject: () => report("fixture:create-project"),
      createIssue: () => report("fixture:create-issue"),
      openPeople: () => report("fixture:open-people"),
    },
  } satisfies DashboardViewProps

  const buttonClass =
    "rounded-control border border-border bg-surface px-3 py-1.5 text-xs hover:bg-surface-hover"
  const selectClass =
    "rounded-control border border-border bg-surface px-2 py-1.5 text-xs"

  return (
    <PmCopyProvider locale={locale} onLocaleChange={setLocale}>
      <div
        className={`${theme === "dark" ? "dark" : ""} flex h-dvh min-h-0 flex-col bg-background text-foreground`}
        data-pm-port-fixture
      >
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-surface-raised px-4 py-2 text-xs"
          data-pm-port-toolbar
        >
          <strong className="font-medium">PM view port fixture</strong>
          <label className="flex items-center gap-1">
            <span>Page</span>
            <select
              className={selectClass}
              value={page}
              onChange={(event) => setPage(event.target.value as Page)}
            >
              <option value="projects">Project collection</option>
              <option value="dashboard">Dashboard</option>
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span>Variant</span>
            <select
              className={selectClass}
              value={page === "projects" ? projectVariant : dashboardVariant}
              onChange={(event) => {
                if (page === "projects") setProjectVariant(event.target.value as ProjectVariant)
                else setDashboardVariant(event.target.value as DashboardVariant)
              }}
            >
              {(page === "projects" ? projectVariants : dashboardVariants).map((variant) => (
                <option key={variant} value={variant}>
                  {variant}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span>Locale</span>
            <select
              className={selectClass}
              value={locale}
              onChange={(event) => setLocale(event.target.value as PmCopyLocale)}
            >
              <option value="zh-CN">zh-CN</option>
              <option value="en">en</option>
            </select>
          </label>
          <button
            type="button"
            className={buttonClass}
            onClick={() => setTheme((previous) => (previous === "light" ? "dark" : "light"))}
          >
            {theme === "light" ? "Dark" : "Light"}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setNotice("")
              setSurface({ interactive: true })
            }}
          >
            Reset notice
          </button>
          <span className="min-w-0 flex-1 truncate text-right text-muted-foreground" data-pm-port-notice>
            {notice || "idle"}
          </span>
        </div>
        <div className="min-h-0 flex-1">
          {page === "projects" ? (
            <ProjectCollectionView {...projects} />
          ) : (
            <DashboardView {...dashboard} />
          )}
        </div>
      </div>
    </PmCopyProvider>
  )
}
