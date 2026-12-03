import { Input } from "@pm/ui/base/input";
import { Button } from "@pm/ui/base/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger } from "@pm/ui/radix/combobox";
import type { Entity, EntityPage } from "@contracts/client";
import { pmAutomationTemplateRequiresProvider, type PmAutomationArguments, type PmAutomationTemplateId } from "@contracts/automation-pm";
import { workflowFor, type ProtocolConfiguration } from "@/pm/pm-schema";
import { useAgentText } from "../../i18n";
import { pmJson } from "../state";
import { useAutomationQuery } from "./query";
import { StudioSetupField as Field } from "./studio-setup-field";
import type { StudioFormValues } from "./studio-setup";
import styles from "./studio-setup.module.css";
import { RadixSelect } from "@pm/ui/radix/radix-select"

type Option = { id: string; label: string; meta?: string };
type ParameterOptions = { tasks: Option[]; statuses: Option[]; assignees: Option[]; labels: Option[]; milestones: Option[] };
type CoreConfiguration = { config: ProtocolConfiguration; revision: string; diagnostics: unknown[] };
type PeoplePage = { items: Array<{ userId: string; name: string }>; nextCursor: string | null };
type ExternalConnection = { id: string; label: string };
type Props = {
  workspaceId: string; projectId: string; values: StudioFormValues; issues: Record<string, string>; templateId: PmAutomationTemplateId;
  externalConnections?: ExternalConnection[]; selectedConnectionId?: string; onSelectConnection?: (id: string) => void;
  onChange: (name: string, value: StudioFormValues[string]) => void;
};
const selectors = ["taskIds", "statusIds", "assigneeIds", "labels"] as const;
const selectorCopy: Record<(typeof selectors)[number], [string, string]> = {
  taskIds: ["仅分析指定任务", "Only selected tasks"],
  statusIds: ["仅分析指定状态", "Only selected workflow statuses"],
  assigneeIds: ["仅分析指定负责人", "Only selected assignees"],
  labels: ["仅分析包含指定标签的任务", "Only tasks carrying selected labels"],
};
const selectorHelp: Record<(typeof selectors)[number], [string, string]> = {
  taskIds: ["不勾选即分析整个项目；勾选后只分析所选真实任务。未知或已删除的任务 ID 会让运行失败，不会退回全项目。", "Unchecked means the whole project. Checked limits analysis to the real selected tasks. Unknown or deleted task IDs fail the run instead of widening scope."],
  statusIds: ["按项目当前工作流状态筛选；多个状态取并集，再与其他条件取交集。", "Filters by the project's current workflow statuses. Multiple statuses are a union, intersected with the other filters."],
  assigneeIds: ["只分析至少有一名所选负责人的任务；成员列表来自当前项目授权目录。", "Only tasks assigned to at least one selected member. Members come from the current project directory."],
  labels: ["只分析同时包含所有所选标签的任务；标签来自项目中真实出现的标签。", "Only tasks carrying every selected label. Labels come from labels that actually occur in this project."],
};

async function readAllEntities(workspaceId: string, kind: "work_item" | "milestone", projectId: string, signal: AbortSignal): Promise<Entity[]> {
  const items = new Map<string, Entity>(); const seen = new Set<string>(); let after: string | undefined;
  do {
    const query = new URLSearchParams({ kind, projectId, limit: "100" });
    if (after) query.set("after", after);
    const page = await pmJson<EntityPage>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/entities?${query}`, { signal });
    for (const item of page.items) items.set(item.id, item);
    after = page.nextCursor ?? undefined;
    if (after && seen.has(after)) throw new Error("invalid_pagination_cursor");
    if (after) seen.add(after);
  } while (after);
  return [...items.values()];
}

async function readAllAssignees(workspaceId: string, projectId: string, signal: AbortSignal): Promise<PeoplePage["items"]> {
  const items = new Map<string, { userId: string; name: string }>(); const seen = new Set<string>(); let after: string | undefined;
  do {
    const query = new URLSearchParams({ purpose: "assignee", projectId, limit: "100" });
    if (after) query.set("after", after);
    const page = await pmJson<PeoplePage>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/people/candidates?${query}`, { signal });
    for (const member of page.items) items.set(member.userId, member);
    after = page.nextCursor ?? undefined;
    if (after && seen.has(after)) throw new Error("invalid_pagination_cursor");
    if (after) seen.add(after);
  } while (after);
  return [...items.values()];
}

function labelsOf(task: Entity): string[] {
  return Array.isArray(task.data.labels) ? task.data.labels.filter((label): label is string => typeof label === "string" && label.length > 0) : [];
}

function ScopePicker({ label, help, value, options, disabled, emptyLabel, issue, onChange }: {
  label: string; help: string; value: StudioFormValues[string] | undefined; options: Option[]; disabled: boolean; emptyLabel: string; issue?: string;
  onChange: (value: string[] | undefined) => void;
}) {
  const t = useAgentText();
  const active = value !== undefined;
  const selected = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const ids = options.map(option => option.id);
  for (const id of selected) if (!ids.includes(id)) ids.push(id);
  const name = (id: string) => {
    const option = options.find(candidate => candidate.id === id);
    return option ? option.label === id ? id : `${option.label} · ${id}` : t(`${id}（当前配置值不可用）`, `${id} (current value unavailable)`);
  };
  return <div className={styles.field}>
    <label><input type="checkbox" checked={active} disabled={disabled} onChange={event => onChange(event.target.checked ? [] : undefined)} /> {label}</label>
    {active && <Combobox multiple items={ids} value={selected} onValueChange={onChange} itemToStringLabel={name} disabled={disabled}>
      <ComboboxTrigger render={<Button type="button" variant="outline" className={styles.scopeTrigger} />} aria-label={label}>
        {selected.length ? selected.slice(0, 3).map(name).join("、") + (selected.length > 3 ? ` +${selected.length - 3}` : "") : emptyLabel}
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput aria-label={label} placeholder={t("搜索候选…", "Search candidates…")} />
        <ComboboxEmpty>{t("没有匹配项；不会接受未知 ID。", "No matches; unknown IDs are never accepted.")}</ComboboxEmpty>
        <ComboboxList>{(id: string) => <ComboboxItem key={id} value={id}>{name(id)}</ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>}
    {active && selected.length === 0 && <p className={styles.error} role="alert">{t("请至少选择一项；空选择不会退回全项目。", "Select at least one item; an empty selection never falls back to the whole project.")}</p>}
    {issue && <p className={styles.error} role="alert">{issue}</p>}
    <p>{help}</p>
  </div>;
}

export function StudioPmParameters({ workspaceId, projectId, values, issues, templateId, externalConnections, selectedConnectionId, onSelectConnection, onChange }: Props) {
  const t = useAgentText();
  const requiresProvider = pmAutomationTemplateRequiresProvider(templateId);
  const showLookback = templateId === "pm-project-digest" || templateId === "pm-goal-drift";
  const showStale = templateId === "pm-stalled-tasks" || templateId === "pm-project-stagnation";
  const showMilestone = templateId === "pm-next-phase-plan" || templateId === "pm-milestone-readiness";
  const projectWideOnly = templateId === "pm-project-stagnation";
  const optionsQuery = useAutomationQuery<ParameterOptions>(`studio-pm-options:${workspaceId}:${projectId}`, async signal => {
    const [tasks, milestones, assignees, configuration] = await Promise.all([
      readAllEntities(workspaceId, "work_item", projectId, signal),
      readAllEntities(workspaceId, "milestone", projectId, signal),
      readAllAssignees(workspaceId, projectId, signal),
      pmJson<CoreConfiguration>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/core/config`, { signal }),
    ]);
    const workflow = workflowFor("work_item", configuration.config);
    const labels = [...new Set(tasks.flatMap(labelsOf))].sort();
    return {
      tasks: tasks.map(task => ({ id: task.id, label: typeof task.data.title === "string" ? task.data.title : task.id })),
      statuses: (workflow?.states ?? []).map(state => ({ id: state.id, label: state.label ?? state.id, meta: state.category })),
      assignees: assignees.map(member => ({ id: member.userId, label: member.name })),
      labels: labels.map(label => ({ id: label, label })),
      milestones: milestones.map(milestone => ({ id: milestone.id, label: typeof milestone.data.title === "string" ? milestone.data.title : milestone.id })),
    };
  }, Boolean(workspaceId && projectId));
  const repository = values.repository && typeof values.repository === "object" && !Array.isArray(values.repository) ? values.repository : undefined;
  const issue = (name: string) => issues[`template.${name}`] ?? issues[`action.arguments.${name}`];
  function source(patch: Partial<NonNullable<PmAutomationArguments["repository"]>>) {
    onChange("repository", { provider: "github", repository: "", ref: null, pullRequestNumber: null, ...repository, ...patch });
  }
  const options = optionsQuery.data;
  const optionUnavailable = optionsQuery.loading || Boolean(optionsQuery.error) || !projectId;
  const scopeActive = !projectWideOnly && (selectors.some(name => values[name] !== undefined) || selectors.some(name => Boolean(issue(name))));
  return <section className={styles.section} aria-label={t("PM 分析范围", "PM analysis scope")}>
    <h2>{t("分析范围（可选）", "Analysis scope (optional)")}</h2>
    <p>{t("默认分析整个项目。可选用任务、状态、负责人或标签收窄；这些限定由服务端强制执行，空选择会被拒绝，失效的 ID 不会退回全项目。", "The whole project is analyzed by default. Optionally narrow by task, status, assignee, or label; the server enforces these limits, rejects empty selections, and never widens stale IDs back to the whole project.")}</p>
    {!projectId && <p className={styles.notice}>{t("先选择 PM 项目，才能读取真实任务、状态、成员、标签与里程碑候选。", "Select a PM project first to read real tasks, statuses, members, labels, and milestones.")}</p>}
    {projectId && optionsQuery.loading && <p className={styles.notice} role="status">{t("正在读取项目候选…", "Loading project candidates…")}</p>}
    {projectId && optionsQuery.error != null && <p className={styles.error} role="alert">{t("项目候选读取失败；不会用空白候选冒充“没有记录”。", "Could not read project candidates; an empty list is not treated as “no records.”")} <Button type="button" variant="ghost" size="sm" onClick={optionsQuery.refetch}>{t("重试", "Retry")}</Button></p>}
    {!projectWideOnly && <details className={styles.scopeDetails} open={scopeActive || undefined}>
      <summary>{t("限定任务、状态、负责人或标签", "Limit by task, status, assignee, or label")}</summary>
      {selectors.map(name => <ScopePicker key={name} label={t(...selectorCopy[name])} help={t(...selectorHelp[name])} value={values[name]} options={name === "taskIds" ? options?.tasks ?? [] : name === "statusIds" ? options?.statuses ?? [] : name === "assigneeIds" ? options?.assignees ?? [] : options?.labels ?? []} disabled={optionUnavailable} emptyLabel={t("尚未选择（保存前至少选择一项）", "Nothing selected yet (select at least one before saving)")} issue={issue(name)} onChange={value => onChange(name, value)} />)}
    </details>}
    {projectWideOnly && <p className={styles.notice}>{t("此模板必须按整个项目分析；限定任务范围会报告覆盖缺口且不产生结论，因此这里不提供范围筛选。", "This template requires project-wide analysis. Narrowing the task scope produces a coverage gap and no conclusion, so scope filters are not offered here.")}</p>}
    {(showLookback || showStale) && <div className={styles.twoColumns}>
      {showLookback && <Field label={templateId === "pm-project-digest" ? t("自定义回看天数（可选；默认 UTC 当日）", "Custom lookback days (optional; defaults to current UTC day)") : t("时间窗口（天）", "Lookback window (days)")} issue={issue("lookbackDays")} help={templateId === "pm-project-digest" ? t("留空严格使用当前 UTC 日边界，不填入七天默认值；仅显式填写时改用自定义窗口。", "Leave unset for the current UTC-day boundary, not a seven-day fallback. Only an explicit value selects a custom window.") : t("只影响近期变更的观察窗口，不改变任务授权范围。", "Only changes the observation window for recent changes; it does not change task authorization.")}>{id => <Input id={id} type="number" min={1} max={365} value={values.lookbackDays === undefined ? "" : String(values.lookbackDays)} onChange={event => onChange("lookbackDays", event.target.value === "" ? undefined : Number(event.target.value))} />}</Field>}
      {showStale && <Field label={t("停滞阈值（天）", "Staleness threshold (days)")} issue={issue("staleDays")} help={templateId === "pm-stalled-tasks" ? t("实际停滞判定至少七天；更高阈值可缩小发现范围。", "Actual staleness requires at least seven days; a higher threshold narrows findings.") : t("实际项目停滞判定至少十四天；更高阈值可缩小发现范围。", "Actual project stagnation requires at least fourteen days; a higher threshold narrows findings.")}>{id => <Input id={id} type="number" min={1} max={365} value={values.staleDays === undefined ? "" : String(values.staleDays)} onChange={event => onChange("staleDays", event.target.value === "" ? undefined : Number(event.target.value))} />}</Field>}
    </div>}
    {showMilestone && <Field label={templateId === "pm-next-phase-plan" ? t("已完成来源阶段的里程碑", "Completed source-phase milestone") : t("待检查交付的目标里程碑", "Target delivery milestone to inspect")} issue={issue("milestoneId") ?? (templateId === "pm-milestone-readiness" && !values.milestoneId ? t("请选择目标里程碑；否则运行只会报告来源缺口。", "Choose a target milestone; otherwise the run only reports a source gap.") : undefined)} help={templateId === "pm-next-phase-plan" ? t("用于定位已完成的来源阶段；不会把图裁成仅该里程碑任务，未完成的下游任务仍保留。", "Identifies the completed source phase; it does not cut the graph down to only that milestone's tasks. Unfinished downstream tasks remain visible.") : t("只检查此目标里程碑的实际成员任务与证据，不会宣告已可交付。", "Inspects actual member tasks and evidence for this target milestone; never declares delivery complete.")}>{id => <RadixSelect id={id} value={typeof values.milestoneId === "string" ? values.milestoneId : ""} onChange={event => onChange("milestoneId", event.target.value || undefined)}><option value="">{t("选择真实里程碑", "Choose a real milestone")}</option>{typeof values.milestoneId === "string" && values.milestoneId && !options?.milestones.some(item => item.id === values.milestoneId) && <option value={values.milestoneId} disabled>{t("当前配置值不可用：", "Current value unavailable: ")}{values.milestoneId}</option>}{options?.milestones.map(item => <option key={item.id} value={item.id}>{item.label} ({item.id})</option>)}</RadixSelect>}</Field>}
    {externalConnections && <Field label={t("已验证的只读 API 连接", "Verified read-only API connection")} issue={issues["action.plugins"]} help={t("仅允许读取所选的 PR/MR；未配置时报告来源缺口，不伪造结论。PM 内部来源不需要外部连接。", "Only the selected PR/MR may be read; without it the run reports a source gap. PM-internal sources need no external connection.")}>{id => <RadixSelect id={id} value={selectedConnectionId ?? ""} onChange={event => onSelectConnection?.(event.target.value)}><option value="">{t("不使用外部连接", "No external connection")}</option>{externalConnections.map(connection => <option key={connection.id} value={connection.id}>{connection.label}</option>)}</RadixSelect>}</Field>}
    {externalConnections && <div className={styles.twoColumns}><Field label={t("明确仓库（owner/repo）", "Explicit repository (owner/repo)")} issue={issue("repository.repository")}>{id => <Input id={id} value={repository?.repository ?? ""} onChange={event => source({ repository: event.target.value })} />}</Field><Field label={t("来源 Provider", "Source provider")} issue={issue("repository.provider")}>{id => <RadixSelect id={id} value={repository?.provider ?? "github"} onChange={event => source({ provider: event.target.value as "github" | "gitlab" })}><option value="github">GitHub</option><option value="gitlab">GitLab</option></RadixSelect>}</Field></div>}
    {externalConnections && <div className={styles.twoColumns}><Field label={t("Ref（可选）", "Ref (optional)")} issue={issue("repository.ref")}>{id => <Input id={id} value={repository?.ref ?? ""} onChange={event => source({ ref: event.target.value || null })} />}</Field><Field label={t("PR / MR 编号（可选）", "PR / MR number (optional)")} issue={issue("repository.pullRequestNumber")}>{id => <Input id={id} type="number" min={1} step={1} value={repository?.pullRequestNumber ?? ""} onChange={event => source({ pullRequestNumber: event.target.value === "" ? null : Number(event.target.value) })} />}</Field></div>}
    {requiresProvider && <Field label={t("补充分析要求（可选；仅是分析上下文）", "Additional analysis instructions (optional; context only)")} issue={issue("instructions")} help={t("这段文字不会改变上面的硬筛选，也不授予工具或写权限。", "This text never changes the hard filters above and grants no tools or write authority.")}>{id => <textarea id={id} rows={4} maxLength={12000} value={String(values.instructions ?? "")} onChange={event => onChange("instructions", event.target.value || undefined)} />}</Field>}
    <p className={styles.notice}>{t("运行只产生发现与候选；写入需在运行详情中逐项预览并确认。", "Runs produce findings and candidates only; writes require per-item preview and confirmation in execution details.")}</p>
  </section>;
}
