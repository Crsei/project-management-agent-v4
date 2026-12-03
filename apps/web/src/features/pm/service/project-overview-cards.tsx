import type { ReactNode } from "react"
import { Link, useNavigate } from "react-router"
import { Calendar, CircleDot, Flag, Pencil, User, UserPlus, Users } from "lucide-react"
import type { Entity, ProjectAuditEntry } from "@contracts"
import { Button } from "@/components/ui/button"
import { MessageContent } from "@/components/blocks/message-content"
import { useDisplayDateTime } from "@/features/workspace/preference-format"
import { actionLabels } from "./activity-action-labels"
import { HumanIdentity } from "./human-identity"
import { MemberAvatarGroup } from "./people-components"
import { useProjectAudit } from "./pm-service"
import { string, useText } from "./pm-ui"
import styles from "./service-project-overview.module.css"

export type ProjectDirectoryPerson = { id: string; name: string }
export type ProjectDirectoryTeam = { id: string; name: string; members: readonly ProjectDirectoryPerson[] }

const pane = `rounded-module border bg-surface p-4 ${styles.pane}`
const detailLabel = "flex h-8 items-center gap-2 text-muted-foreground"
const detailValue = "flex min-h-8 min-w-0 flex-wrap items-center gap-1"

/** Reference overview: the About card keeps the project body and an explicit edit path. */
export function ProjectAboutCard({ project, projectRoot }: { project: Entity; projectRoot: string }) {
  const t = useText()
  const navigate = useNavigate()
  const description = string(project.data.description)
  return <section className={pane} aria-label={t("关于项目", "About project")}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-medium">{t("关于", "About")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => navigate(`${projectRoot}/issues?view=kanban`)}>{t("任务看板", "Task board")}</Button>
        <Button variant="outline" size="sm" onClick={() => navigate(`${projectRoot}/entities/${encodeURIComponent(project.id)}`)}><Pencil size={14} aria-hidden="true" />{t("编辑", "Edit")}</Button>
      </div>
    </header>
    {description ? <MessageContent content={description} className="mt-3" /> : <p className="mt-3 text-sm text-muted-foreground">{t("尚无项目正文。", "No project body yet.")}</p>}
  </section>
}

/** Reference Details card, backed only by currently authorized project facts. */
export function ProjectDetailsCard({ project, projectRoot, workspaceSlug, participants, teams }: {
  project: Entity
  projectRoot: string
  workspaceSlug: string
  participants: readonly ProjectDirectoryPerson[]
  teams: readonly ProjectDirectoryTeam[]
}) {
  const t = useText()
  const display = useDisplayDateTime()
  const status = string(project.data.status)
  const owner = string(project.data.ownerId) || string(project.data.owner)
  const start = string(project.data.startDate) || string(project.data.start)
  const due = string(project.data.dueDate) || string(project.data.due)
  const rows: { key: string; icon: ReactNode; label: string; value: ReactNode }[] = [
    { key: "status", icon: <CircleDot size={14} aria-hidden="true" />, label: t("状态", "Status"), value: status ? <span className="inline-flex rounded-full border px-2 py-0.5 text-xs">{status}</span> : <span className="text-muted-foreground">—</span> },
    { key: "lead", icon: <User size={14} aria-hidden="true" />, label: t("负责人", "Lead"), value: owner ? <HumanIdentity userId={owner} projectId={project.id} size={24} /> : <span className="text-muted-foreground">—</span> },
    { key: "team", icon: <Users size={14} aria-hidden="true" />, label: t("团队", "Team"), value: teams.length ? <div className="flex flex-wrap gap-1">{teams.map(team => <Link key={team.id} className="inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs hover:bg-surface-hover" to={`/pm/${encodeURIComponent(workspaceSlug)}/members?tab=teams&teamId=${encodeURIComponent(team.id)}`}><span className="truncate">{team.name}</span></Link>)}</div> : <span className="text-muted-foreground">—</span> },
    { key: "start", icon: <Calendar size={14} aria-hidden="true" />, label: t("开始", "Start"), value: <span className="tabular-nums">{display.date(start)}</span> },
    { key: "due", icon: <Flag size={14} aria-hidden="true" />, label: t("截止", "Due"), value: <span className="tabular-nums">{display.date(due)}</span> },
    { key: "members", icon: <UserPlus size={14} aria-hidden="true" />, label: t("成员", "Members"), value: participants.length ? <div className="flex items-center gap-2"><MemberAvatarGroup members={participants.map(person => ({ userId: person.id, name: person.name }))} href={`${projectRoot}/overview#project-people`} max={6} /><span className="text-xs text-muted-foreground">{participants.length}</span></div> : <span className="text-muted-foreground">—</span> },
  ]
  return <section className={pane} aria-label={t("项目详情", "Project details")}>
    <header className="flex items-center justify-between gap-2"><h2 className="text-base font-medium">{t("详情", "Details")}</h2><span className="font-mono text-xs text-muted-foreground">{project.id}</span></header>
    <dl className="mt-3 grid grid-cols-[104px_minmax(0,1fr)] items-center gap-y-0.5 text-sm">{rows.map(row => <div key={row.key} className="contents"><dt className={detailLabel}>{row.icon}{row.label}</dt><dd className={detailValue}>{row.value}</dd></div>)}</dl>
  </section>
}

/** Shown when audit.read is absent; no audit request is made. */
export function ProjectRecentActivityUnavailable() {
  const t = useText()
  return <section className={pane} aria-label={t("最近活动", "Recent activity")}>
    <h2 className="text-base font-medium">{t("最近活动", "Recent activity")}</h2>
    <p className="mt-3 text-sm text-muted-foreground">{t("当前无权读取项目审计活动。", "Project audit activity is not available with your current access.")}</p>
  </section>
}

/** A compact, authorization-checked slice of the existing project audit feed. */
export function ProjectRecentActivity({ projectId, projectName, projectRoot, tasks, milestones }: {
  projectId: string
  projectName: string
  projectRoot: string
  tasks: readonly Entity[]
  milestones: readonly Entity[]
}) {
  const t = useText()
  const display = useDisplayDateTime()
  const query = useProjectAudit(projectId)
  const entries = query.data?.pages.flatMap(page => page.entries).slice(0, 6) ?? []
  const targetName = (entry: ProjectAuditEntry) => {
    if (entry.targetKind === "project") return projectName || projectId
    if (entry.targetKind === "work_item") return string(tasks.find(task => task.id === entry.targetId)?.data.title) || entry.targetId
    if (entry.targetKind === "milestone") return string(milestones.find(milestone => milestone.id === entry.targetId)?.data.title) || entry.targetId
    return entry.targetId
  }
  const actionLabel = (entry: ProjectAuditEntry) => {
    const labels = actionLabels[entry.action]
    return labels ? t(...labels) : entry.action
  }
  return <section className={pane} aria-label={t("最近活动", "Recent activity")}>
    <header className="flex items-center justify-between gap-2"><h2 className="text-base font-medium">{t("最近活动", "Recent activity")}</h2><Link className="text-xs text-primary underline-offset-4 hover:underline" to={`${projectRoot}/activity`}>{t("查看全部", "View all")}</Link></header>
    <div className="mt-3 space-y-3">
      {query.isPending ? <p role="status" className="text-sm text-muted-foreground">{t("正在读取…", "Loading…")}</p>
        : query.error ? <p className="text-sm text-muted-foreground">{t("最近活动不可用。", "Recent activity is unavailable.")}</p>
          : entries.length ? entries.map(entry => <article key={entry.id} className="min-w-0 border-t pt-3 first:border-t-0 first:pt-0">
            <p className="flex flex-wrap items-center gap-1 break-words text-sm"><HumanIdentity userId={entry.actorId} projectId={projectId} size={20} showName /><span className="text-muted-foreground">{actionLabel(entry)}</span><span className="font-medium">{targetName(entry)}</span></p>
            <p className="mt-1 text-xs text-muted-foreground">{display.dateTime(entry.occurredAt)}{entry.private ? ` · ${t("仅本人可见", "Private to original actor")}` : ""}</p>
          </article>) : <p className="text-sm text-muted-foreground">{t("暂无最近活动。", "No recent activity yet.")}</p>}
    </div>
  </section>
}
