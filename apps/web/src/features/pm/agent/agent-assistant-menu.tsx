import { useLocation } from "react-router"
import { Bot, ChevronDown, History, MessageSquare, Plus, Settings2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { usePmService, type Workspace } from "../service/pm-service"
import { allowed, useText } from "../service/pm-ui"
import { agentUrl } from "@/lib/agent-url"
import styles from "./agent-shortcuts.module.css"

type Props = { projectId?: string; disabledReason?: string; className?: string }

/** PM keeps only entry links; Chat, automation dispatch and execution live in `/agent`. */
export function AgentAssistantMenu(props: Props) {
  const { actor, actorEpoch, workspace } = usePmService()
  if (!actor || !workspace || (props.projectId && !allowed(workspace, "domain.read", props.projectId))) return null
  return <ScopedAssistantShortcuts key={`${actor.id}:${actorEpoch}:${workspace.id}:${workspace.version}:${props.projectId ?? "none"}`} {...props} workspace={workspace} />
}

function ScopedAssistantShortcuts({ projectId, disabledReason, className, workspace }: Props & { workspace: Workspace }) {
  const t = useText()
  const location = useLocation()
  const returnTo = `${location.pathname}${location.search}${location.hash}`
  const chatUrl = agentUrl("/workspace", { workspace: workspace.id, project: projectId, returnTo })
  const newUrl = agentUrl("/automations/setup", { workspace: workspace.id, project: projectId, returnTo, quickAccess: "1" })
  const manageUrl = agentUrl("/automations", { workspace: workspace.id, project: projectId, returnTo })
  const historyUrl = agentUrl("/automations/history", { workspace: workspace.id, project: projectId, returnTo })
  return <span className={styles.entry}>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className={[styles.trigger, className].filter(Boolean).join(" ")} data-testid="agent-automation-shortcuts" aria-label={t("Agent 助手", "Agent assistant")} title={t("自动化任务与 Agent Chat", "Automations and Agent Chat")} />}><Bot size={14} aria-hidden="true" /><span>{t("Agent 助手", "Agent assistant")}</span><ChevronDown size={14} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={styles.menu} aria-label={t("项目自动化", "Project automation")}>
        <DropdownMenuLabel className={styles.label}>{t("自动化", "Automation")}</DropdownMenuLabel>
        {!projectId && <p role="status" className={styles.hint}>{t("请先选择项目；新增自动化时也可在 Agent 应用中明确选择。此菜单不会跨项目运行。", "Choose a project first, or select one explicitly in the Agent app. This menu never runs across projects.")}</p>}
        {disabledReason && <p role="status" className={styles.hint}>{disabledReason}</p>}
        {projectId && !allowed(workspace, "planning.edit", projectId) && <p role="status" className={styles.hint}>{t("当前项目为只读；可查看入口，但不能派发自动化。", "This project is read only; entries are visible but automations cannot be dispatched.")}</p>}
        <DropdownMenuItem render={<a href={newUrl} data-testid="automation-shortcuts-new" />}><Plus size={14} aria-hidden="true" />{t("新增自动化", "Add automation")}</DropdownMenuItem>
        <DropdownMenuItem render={<a href={manageUrl} data-testid="automation-shortcuts-manage" />}><Settings2 size={14} aria-hidden="true" />{t("管理自动化", "Manage automations")}</DropdownMenuItem>
        <DropdownMenuItem render={<a href={historyUrl} data-testid="automation-shortcuts-history" />}><History size={14} aria-hidden="true" />{t("运行历史", "Execution history")}</DropdownMenuItem>
        <DropdownMenuSeparator className={styles.separator} />
        <DropdownMenuItem render={<a href={chatUrl} data-testid="agent-shortcuts-chat" />}><MessageSquare size={14} aria-hidden="true" />{t("前往 Agent Chat", "Go to Agent Chat")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </span>
}
