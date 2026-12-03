import { agentsResponseSchema, type AgentDefinition } from "@agent-workspace/contracts/collaboration";
import type { ProvidersResponse } from "@agent-workspace/contracts/provider";
import type { StudioCapabilities, StudioConfig } from "@contracts/automation-studio";
import { workspaceClient } from "../../network";
import { useAgentText } from "../../i18n";
import { visibleProviderModels } from "../../settings/model-option-controls";
import { useAutomationQuery } from "./query";
import { StudioSetupField as Field } from "./studio-setup-field";
import styles from "./studio-setup.module.css";
import { RadixSelect } from "@pm/ui/radix/radix-select";

type Props = {
  workspaceId: string; projectId: string; value: StudioConfig["executionAgent"]; action: StudioConfig["action"];
  capabilities: StudioCapabilities | null; disabled: boolean;
  onSelectAgent: (agent: AgentDefinition | null) => void;
  onSelectModel: (providerInstanceId: string, model: string) => void;
};
/** Chat and automations share the Provider catalog; an Agent only pins a published read-only configuration. */
export function StudioExecutionAgent({ workspaceId, projectId, value, action, capabilities, disabled, onSelectAgent, onSelectModel }: Props) {
  const t = useAgentText();
  const agentsQuery = useAutomationQuery(`studio-agents:${workspaceId}`, signal => workspaceClient.json<unknown>(`/api/collaboration/agents?workspaceId=${encodeURIComponent(workspaceId)}`, { signal }).then(raw => agentsResponseSchema.parse(raw)), Boolean(workspaceId));
  const providersQuery = useAutomationQuery(`studio-providers:${workspaceId}`, signal => workspaceClient.json<ProvidersResponse>("/api/providers", { signal }), Boolean(workspaceId));
  const agents = agentsQuery.data?.agents.filter(agent => agent.state === "active") ?? [];
  const providers = providersQuery.data?.providers.filter(provider => provider.enabled) ?? [];
  const pinned = value ? agents.find(agent => agent.id === value.id) ?? agentsQuery.data?.agents.find(agent => agent.id === value.id) : undefined;
  const analysisFeature = (providerInstanceId: string | null | undefined) => capabilities?.features?.find(feature => feature.id === `provider:${providerInstanceId ?? ""}:pmAnalysis`);
  const hardReason = (agent: AgentDefinition) => !agent.config.allowedProjectIds.includes(projectId)
    ? t("未分配此项目", "Not assigned to this project")
    : agent.config.executionMode !== "read-only" ? t("仅可选择只读 Agent", "Read-only Agents only") : null;
  const softReason = (agent: AgentDefinition) => analysisFeature(agent.config.providerInstanceId)?.available === false
    ? analysisFeature(agent.config.providerInstanceId)?.reason ?? t("Provider 不支持只读分析", "Provider lacks no-tools analysis")
    : null;
  const reason = (agent: AgentDefinition) => hardReason(agent) ?? softReason(agent);
  const chosen = value ? `${value.id}@${value.version}` : "";
  const selectedOption = pinned ? `${pinned.id}@${value!.version}` : "";
  const actionProviderId = action.kind === "template" || action.kind === "prompt" ? action.providerInstanceId ?? "" : "";
  const actionModel = action.kind === "template" || action.kind === "prompt" ? action.model ?? "" : "";
  const selectedProvider = providers.find(provider => provider.instanceId === actionProviderId);
  const models = selectedProvider ? visibleProviderModels(selectedProvider).filter(model => !model.disabledReason) : [];
  const providerInCatalog = !actionProviderId || Boolean(selectedProvider);
  const modelInCatalog = !actionModel || models.some(model => model.id === actionModel);
  const analysisUnsupported = analysisFeature(actionProviderId)?.available === false;
  return <div className={styles.agentBlock} aria-label={t("执行模型", "Execution model")}>
    {!value && <div className={styles.agentInline}>
      <Field label={t("Provider", "Provider")} issue={actionProviderId && !providerInCatalog ? t("已保存的 Provider 不在当前目录中，请重新选择。", "The saved Provider is not in the current catalog. Select another one.") : undefined}>
        {id => <RadixSelect id={id} disabled={disabled || providersQuery.loading} value={actionProviderId} onChange={event => onSelectModel(event.target.value, "")}>
          <option value="">{providersQuery.loading ? t("读取 Provider 目录…", "Loading Providers…") : t("选择 Provider", "Select a Provider")}</option>
          {!providerInCatalog && actionProviderId && <option value={actionProviderId} disabled>{t("当前保存值不可用：", "Saved value unavailable: ")}{actionProviderId}</option>}
          {providers.map(provider => <option key={provider.instanceId} value={provider.instanceId}>{provider.label}{provider.nativeSessionReady ? "" : t("（未就绪）", " (not ready)")}</option>)}
        </RadixSelect>}
      </Field>
      <Field label={t("模型", "Model")} issue={actionModel && !modelInCatalog ? t("已保存的模型不在当前目录中，请重新选择。", "The saved model is not in the current catalog. Select another one.") : undefined}>
        {id => <RadixSelect id={id} disabled={disabled || !selectedProvider || providersQuery.loading} value={actionModel} onChange={event => onSelectModel(actionProviderId, event.target.value)}>
          <option value="">{selectedProvider ? t("选择模型", "Select a model") : t("先选择 Provider", "Choose a Provider first")}</option>
          {!modelInCatalog && actionModel && <option value={actionModel}>{t("当前保存值不可用：", "Saved value unavailable: ")}{actionModel}</option>}
          {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
        </RadixSelect>}
      </Field>
    </div>}
    {!value && <p className={styles.provenance}>{actionProviderId && actionModel ? t("将使用：", "Will use: ") + `${actionProviderId} / ${actionModel}` : t("选择 Provider 和模型后才能试运行或启用。", "Choose a Provider and model before testing or enabling.")}</p>}
    {providersQuery.error != null && <p className={styles.dependency} role="alert">{t("Provider 目录读取失败；不会假定模型可用。", "The Provider catalog failed to load; model availability is not assumed.")} <button type="button" className={styles.linkButton} onClick={providersQuery.refetch}>{t("重试", "Retry")}</button></p>}
    {!providersQuery.loading && providersQuery.error == null && providers.length === 0 && <p className={styles.notice}>{t("当前工作区没有启用的 Provider。请先完成 Provider 配置和认证。", "No enabled Provider exists in this workspace. Configure and authenticate one first.")} <a href="/agent/settings/providers" target="_blank" rel="noreferrer">{t("打开执行器设置", "Open Provider settings")}</a></p>}
    {analysisUnsupported && <p className={styles.dependency} role="status">{t("此 Provider 不能执行只读分析，请更换 Provider。可以保存草稿，但不能试运行或启用。", "This Provider cannot run read-only analysis. Choose another Provider. You can save a draft, but cannot test or enable it.")}</p>}
    {value && <p className={styles.provenance}>{t("已由 Agent 固定执行身份：", "Execution identity pinned by Agent: ")}{value.id}@v{value.version}{pinned ? ` · ${pinned.config.providerInstanceId} / ${pinned.config.model}` : ""} <button type="button" className={styles.linkButton} disabled={disabled} onClick={() => onSelectAgent(null)}>{t("改用直接模型", "Use a direct model")}</button></p>}
    <details className={styles.advancedBlock}><summary>{t("高级：由已发布只读 Agent 固定模型", "Advanced: pin a published read-only Agent")}</summary>
      {!projectId && <p className={styles.notice}>{t("先在上方选择 PM 项目，才能按项目分配筛选 Agent；Provider 与模型可先选择。", "Choose the PM project above before filtering Agents by project assignment; Provider and model can be selected first.")}</p>}
      <Field label={t("由哪个 Agent 执行", "Which Agent executes")} issue={agentsQuery.error ? t("Agent 目录读取失败；不会假定身份。", "Could not read the Agent catalog; identity is not assumed.") : undefined}>
        {id => <RadixSelect id={id} disabled={disabled || agentsQuery.loading || !projectId} value={chosen || selectedOption} onChange={event => {
          const agent = agents.find(item => `${item.id}@${item.currentVersion}` === event.target.value);
          onSelectAgent(agent ?? null);
        }}>
          <option value="">{t("不使用 Agent，直接选择 Provider 与模型", "No Agent; choose Provider and model directly")}</option>
          {pinned && value && pinned.currentVersion !== value.version && <option value={selectedOption} disabled={hardReason(pinned) !== null}>{pinned.config.name} · v{value.version} {t("（已固定）", "(pinned)")}</option>}
          {agents.map(agent => <option key={agent.id} value={`${agent.id}@${agent.currentVersion}`} disabled={hardReason(agent) !== null}>{agent.config.name} · v{agent.currentVersion} · {agent.config.providerInstanceId} / {agent.config.model}{reason(agent) ? ` — ${reason(agent)}` : ""}</option>)}
        </RadixSelect>}
      </Field>
      {!agentsQuery.loading && projectId && agents.length > 0 && agents.every(agent => hardReason(agent) !== null) && <p className={styles.dependency}>{t("现有 Agent 均不能按当前项目选择：需要已分配到当前项目且为只读版本。可直接选择 Provider/模型，或到 Agents 页面调整。", "No existing Agent can be selected for this project: each must be assigned here and use a read-only version. Select a Provider/model directly, or adjust an Agent on the Agents page.")} <a href={`/agent/agents?workspaceId=${encodeURIComponent(workspaceId)}`}>{t("打开 Agents 页面", "Open Agents")}</a></p>}
      {value && pinned && hardReason(pinned) !== null && <p className={styles.dependency}>{t("此 Agent 不能按当前项目直接运行：", "This Agent cannot run for the current project: ")}{hardReason(pinned)}</p>}
      {value && pinned && softReason(pinned) !== null && <p className={styles.dependency}>{t("此 Agent 可以选中，但其 Provider 当前不能执行只读分析；试运行和启用会被服务端拒绝。", "This Agent can be selected, but its Provider cannot currently run read-only analysis; the server will reject test runs and enabling.")}</p>}
      {value && pinned && pinned.config.executionMode !== "read-only" && <p className={styles.dependency}>{t("此 Agent 的当前版本允许写入，不能用于只读自动化。请选择只读版本或重新配置。", "This Agent's current version allows writes and cannot run read-only automation. Select a read-only version or reconfigure it.")}</p>}
      {value && !pinned && !agentsQuery.loading && <p className={styles.dependency}>{t("固定的 Agent 已停用或删除；请重新选择，原请求不会被自动改派。", "The pinned Agent is disabled or deleted; select another one. The original request is never reassigned automatically.")}</p>}
      {!agentsQuery.loading && !agents.length && agentsQuery.error == null && <p className={styles.notice}>{t("当前工作区还没有可复用的 Agent。直接选择 Provider/模型即可。", "No reusable Agent exists in this workspace. Selecting a Provider/model directly is enough.")} <a href={`/agent/agents?workspaceId=${encodeURIComponent(workspaceId)}`}>{t("打开 Agents 页面", "Open Agents")}</a></p>}
      {agentsQuery.error != null && <p className={styles.dependency}>{t("无法读取 Agent 目录；仍可直接选择 Provider/模型。", "The Agent catalog is unavailable; direct Provider/model selection remains available.")}</p>}
    </details>
  </div>;
}
