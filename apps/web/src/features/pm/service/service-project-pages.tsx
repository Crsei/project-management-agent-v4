import { useMemo, useState } from "react"
import { Navigate, useLocation, useNavigate, useParams } from "react-router"
import { Button } from "@/components/ui/button"
import { MessageContent } from "@/components/blocks/message-content"
import { useWorkspaceStore } from "@/providers/app-providers"
import { useDisplayDateTime } from "@/features/workspace/preference-format"
import { usePmCommand, usePmEntities, usePmEntity, usePmService, useProjectDirectory } from "./pm-service"
import { allowed, string, today, useText, writable } from "./pm-ui"
import { ProjectFilesPage } from "./project-files"
import overviewStyles from "./service-project-overview.module.css"
import { ProjectAuditHistory } from "./project-audit"
import { ProjectCoverEditor, ProjectScopeEditor } from "./project-extras"
import { ProjectAboutCard, ProjectDetailsCard, ProjectRecentActivity, ProjectRecentActivityUnavailable } from "./project-overview-cards"
import { ProjectPeoplePanel } from "./project-people"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuTrigger } from "@/components/ui/context-menu"
import { MilestoneReschedule } from "./dashboard-planning"
import { PlanningPanel } from "./pm-planning"

const issueViewByLegacyTab: Record<string, string> = {
  board: "kanban",
  kanban: "kanban",
  list: "list",
  table: "table",
  calendar: "calendar",
  timeline: "gantt",
  gantt: "gantt",
  tree: "tree",
  graph: "graph",
  relationships: "graph",
}

/** Old detail-tab URLs now enter the issues workbench; no query tab page remains. */
export function ServiceProjectEntry() {
  const { projectId = "", workspaceSlug = "" } = useParams<{ projectId: string; workspaceSlug: string }>()
  const location = useLocation()
  const projectTab = useWorkspaceStore(state => state.projectTab)
  const params = new URLSearchParams(location.search)
  const tab = params.get("tab")
  const root = `/pm/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}`
  if (tab === "overview") return <Navigate to={`${root}/overview`} replace />
  if (tab === "files") return <Navigate to={`${root}/files`} replace />
  if (tab === "activity") return <Navigate to={`${root}/activity`} replace />
  const taskView = params.get("taskView")
  const view = tab
    ? issueViewByLegacyTab[tab] ?? issueViewByLegacyTab[projectTab] ?? "kanban"
    : taskView === "list" || taskView === "table"
      ? taskView
      : issueViewByLegacyTab[projectTab] ?? "kanban"
  const search = new URLSearchParams({ view })
  const returnTo = params.get("returnTo")
  if (returnTo) search.set("returnTo", returnTo)
  return <Navigate to={`${root}/issues?${search}`} replace />
}

function ProjectMetric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className={`min-w-0 rounded-module border bg-surface p-3 ${overviewStyles.pane}`}><span className="text-xs text-muted-foreground">{label}</span><strong className="mt-1 block text-xl font-semibold tabular-nums">{value}</strong><span className="mt-1 block text-xs text-muted-foreground">{detail}</span></div>
}

export function ServiceProjectOverview() {
  const { projectId = "", workspaceSlug = "" } = useParams<{ projectId: string; workspaceSlug: string }>()
  const projectQuery = usePmEntity(projectId)
  const items = usePmEntities("work_item", projectId)
  const milestones = usePmEntities("milestone", projectId)
  const directory = useProjectDirectory()
  const navigate = useNavigate()
  const t = useText()
  const display = useDisplayDateTime()
  const date = today()
  const { workspace } = usePmService()
  const command = usePmCommand()
  const [milestoneDateId, setMilestoneDateId] = useState("")
  const [planningTarget, setPlanningTarget] = useState<{ id: string; nonce: number } | null>(null)
  const project = projectQuery.data?.kind === "project" ? projectQuery.data : undefined
  const tasks = items.data ?? []
  const completed = tasks.filter(task => ["done", "completed", "cancelled", "canceled"].includes(string(task.data.status))).length
  const overdue = tasks.filter(task => {
    const due = string(task.data.dueDate) || string(task.data.due)
    return !!due && due < date && !["done", "completed", "cancelled", "canceled"].includes(string(task.data.status))
  }).length
  const directoryProject = useMemo(() => directory.error ? undefined : directory.data?.projects.find(entry => entry.projectId === projectId), [directory.data, directory.error, projectId])
  const participants = directoryProject?.participants ?? []
  const teams = directoryProject?.teams ?? []
  const members = directory.error ? null : directoryProject ? directoryProject.participants.length : null
  const goal = string(project?.data.goal)
  if (projectQuery.isPending) return <p role="status" className="p-6">{t("正在加载项目…", "Loading project…")}</p>
  if (projectQuery.error) return <div role="alert" className="space-y-2 p-6"><p>{projectQuery.error.message}</p><Button variant="outline" onClick={() => { void projectQuery.refetch() }}>{t("重试读取", "Retry read")}</Button></div>
  if (!project) return <p role="alert" className="p-6">{t("项目不存在或不可访问。", "Project not found or unavailable.")}</p>
  const projectRoot = `/pm/${encodeURIComponent(workspaceSlug)}/projects/${encodeURIComponent(projectId)}`
  return <div className="min-h-0 min-w-0 flex-1 overflow-auto p-3 sm:p-5">
    <div className="mx-auto grid max-w-[1160px] gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={t("项目指标", "Project metrics")}>
          <ProjectMetric label={t("任务总数", "Issues")} value={String(tasks.length)} detail={t("当前项目任务快照", "Current project task snapshot")} />
          <ProjectMetric label={t("已完成", "Done")} value={String(completed)} detail={t("按工作流完成类别统计", "Workflow completed category")} />
          <ProjectMetric label={t("已逾期", "Overdue")} value={items.data ? String(overdue) : "—"} detail={t("未关闭的逾期任务", "Open overdue tasks")} />
          <ProjectMetric label={t("参与人", "Participants")} value={members === null ? "—" : String(members)} detail={t("显式设置且当前可访问的参与人", "Explicit participants with current access")} />
        </section>
        <ProjectAboutCard project={project} projectRoot={projectRoot} />
        <section className={`rounded-module border bg-surface p-4 ${overviewStyles.pane}`}>
          <h2 className="text-base font-medium">{t("目标成果", "Outcomes")}</h2>
          {goal ? <MessageContent content={goal} className="mt-3" /> : <p className="mt-3 text-sm text-muted-foreground">{t("未设置独立目标；项目正文见上方关于。", "No separate goal is set; see the About card above.")}</p>}
        </section>
        <section className={`rounded-module border bg-surface p-4 ${overviewStyles.pane}`}>
          <h2 className="text-base font-medium">{t("范围", "Scope")}</h2>
          <div className="mt-3"><ProjectScopeEditor project={project} /></div>
        </section>
      </div>
      <aside className="min-w-0 space-y-4">
        <ProjectDetailsCard project={project} projectRoot={projectRoot} workspaceSlug={workspaceSlug} participants={participants} teams={teams} />
        <section className={`rounded-module border bg-surface p-4 ${overviewStyles.pane}`}>
          <h2 className="text-base font-medium">{t("里程碑", "Milestones")}</h2>
          {milestones.data?.length ? <ul className="mt-3 space-y-2">{milestones.data.map(milestone => <ContextMenu key={milestone.id}>
            <ContextMenuTrigger asChild><li tabIndex={0} className="flex flex-wrap items-center justify-between gap-2 text-sm"><Button variant="ghost" size="sm" onClick={() => navigate(`${projectRoot}/entities/${encodeURIComponent(milestone.id)}`)}>{string(milestone.data.title) || milestone.id}</Button><span className="text-xs text-muted-foreground">{string(milestone.data.status)} · {display.date(string(milestone.data.targetDate) || string(milestone.data.due) || null)}</span></li></ContextMenuTrigger>
            <ContextMenuContent aria-label={t("里程碑操作", "Milestone actions")}>
              <ContextMenuLabel>{string(milestone.data.title) || milestone.id}</ContextMenuLabel>
              <ContextMenuItem onSelect={() => navigate(`${projectRoot}/entities/${encodeURIComponent(milestone.id)}`)}>{t("查看里程碑", "View milestone")}</ContextMenuItem>
              <ContextMenuItem disabled={command.pending || !!command.unknownCommand || !writable(project) || !writable(milestone) || !allowed(workspace, "planning.edit", projectId)} onSelect={() => setMilestoneDateId(milestone.id)}>{t("修改目标日期", "Edit target date")}</ContextMenuItem>
              <ContextMenuItem onSelect={() => setPlanningTarget(previous => ({ id: milestone.id, nonce: (previous?.nonce ?? 0) + 1 }))}>{t("定位规划记录", "Locate planning record")}</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>)}</ul> : <p className="mt-3 text-sm text-muted-foreground">{t("没有关联里程碑。", "No linked milestones.")}</p>}
          {planningTarget && <div className="mt-4 space-y-3 border-t pt-4"><div className="flex items-center justify-between gap-2"><h3 className="font-medium">{t("项目规划", "Project planning")}</h3><Button variant="ghost" size="sm" onClick={() => setPlanningTarget(null)}>{t("收起规划", "Close planning")}</Button></div><PlanningPanel key={planningTarget.nonce} project={project} focusMilestoneId={planningTarget.id} /></div>}
          {milestoneDateId && <MilestoneReschedule projectId={projectId} milestoneId={milestoneDateId} open onOpenChange={open => { if (!open) setMilestoneDateId("") }} hideTrigger />}
        </section>
        {allowed(workspace, "audit.read", projectId) ? <ProjectRecentActivity projectId={projectId} projectName={string(project.data.name) || string(project.data.title) || project.id} projectRoot={projectRoot} tasks={tasks} milestones={milestones.data ?? []} /> : <ProjectRecentActivityUnavailable />}
        <section className={`rounded-module border bg-surface p-4 ${overviewStyles.pane}`}><details><summary className="cursor-pointer text-sm font-medium">{t("项目封面", "Project cover")}</summary><div className="mt-3"><ProjectCoverEditor project={project} /></div></details></section>
      </aside>
    </div>
    <div className="mx-auto mt-4 max-w-[1160px]"><ProjectPeoplePanel project={project} /></div>
  </div>
}

export function ServiceProjectFiles() {
  const { projectId = "" } = useParams<{ projectId: string }>()
  const project = usePmEntity(projectId)
  const t = useText()
  const [uploadOpen, setUploadOpen] = useState(false)
  if (project.isPending) return <p role="status" className="p-6">{t("正在加载项目…", "Loading project…")}</p>
  if (project.error) return <div role="alert" className="space-y-2 p-6"><p>{project.error.message}</p><Button variant="outline" onClick={() => { void project.refetch() }}>{t("重试读取", "Retry read")}</Button></div>
  if (project.data?.kind !== "project") return <p role="alert" className="p-6">{t("项目不存在或不可访问。", "Project not found or unavailable.")}</p>
  return <div className="min-h-0 min-w-0 flex-1 overflow-auto p-3 sm:p-5"><ProjectFilesPage project={project.data} open={uploadOpen} onOpenChange={setUploadOpen} /></div>
}

export function ServiceProjectActivity() {
  const { projectId = "" } = useParams<{ projectId: string }>()
  return <ProjectAuditHistory key={projectId} projectId={projectId} />
}
