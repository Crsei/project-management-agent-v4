import { Code2, MessageSquare, Workflow } from "lucide-react";
import { Input } from "@pm/ui/base/input";
import { studioNativeTemplateIdSchema, studioNativeTemplateRequiresProvider, type StudioConfig } from "@contracts/automation-studio";
import type { AutomationCatalogTemplate } from "@contracts/automation-catalog";
import { useAgentText } from "../../i18n";
import { StudioSetupField as Field } from "./studio-setup-field";
import styles from "./studio-setup.module.css";

type Props = { action: StudioConfig["action"]; template?: AutomationCatalogTemplate; issues: Record<string, string>; canWrite: boolean; disabled: boolean; onChange: (patch: Partial<StudioConfig["action"]>) => void; onKindChange: (action: StudioConfig["action"]) => void; onUpload: (file: File) => void };
/** Native PM templates are read-only analysis. Prompt and isolated Python remain available only for from-scratch automations. */
export function StudioSetupAction({ action, template, issues, canWrite, disabled, onChange, onKindChange, onUpload }: Props) {
  const t = useAgentText();
  const nativeId = studioNativeTemplateIdSchema.safeParse(template?.id);
  const kinds = nativeId.success ? ["template"] as const : ["prompt", "script"] as const;
  function selectKind(kind: StudioConfig["action"]["kind"]) {
    if (kind === action.kind) return;
    const common = { repositories: action.repositories, plugins: action.plugins, timeoutSeconds: action.timeoutSeconds, ...(action.executionSelection ? { executionSelection: action.executionSelection } : {}) };
    if (kind === "script") onKindChange({ kind, ...common, content: "", files: [], entrypoint: "python3 main.py", setup: "", bundleRef: null });
    else {
      const model = action.kind === "script" ? { providerInstanceId: "", model: "", options: {} } : { providerInstanceId: action.providerInstanceId ?? "", model: action.model ?? "", options: action.options };
      if (kind === "template" && nativeId.success) onKindChange({ kind, ...common, ...(studioNativeTemplateRequiresProvider(nativeId.data) ? model : { providerInstanceId: null, model: null, options: {} }), templateId: nativeId.data, arguments: {} });
      else onKindChange({ kind: "prompt", ...common, ...model, prompt: "" });
    }
  }
  return <>
    <div className={styles.modeTabs}>{kinds.map(kind => <button type="button" key={kind} disabled={disabled} aria-pressed={action.kind === kind} onClick={() => selectKind(kind)}>{kind === "template" ? <Workflow size={14} /> : kind === "prompt" ? <MessageSquare size={14} /> : <Code2 size={14} />}{kind === "template" ? t("原生模板工作流", "Native template workflow") : kind === "prompt" ? "Prompt" : "Custom Python / tarball"}</button>)}</div>
    {action.kind === "template" && <div className={styles.notice}><strong>{t("PM 原生只读分析", "PM-native read-only analysis")}: {action.templateId}</strong><p>{t("分析强制只读，不执行 Python，也不允许模型自行写入 PM。发现、证据、覆盖缺口和候选独立持久化；仅在运行详情预览并确认后才能应用候选。", "Analysis is enforced read-only: no Python and no model PM writes. Findings, evidence, coverage gaps and candidates persist independently; candidates are applied only after preview and explicit confirmation in execution details.")}</p></div>}
    {action.kind === "prompt" && <div className={styles.promptCard}><Field label="Prompt" issue={issues["action.prompt"]}>{id => <textarea id={id} className={styles.promptInput} rows={5} maxLength={200000} placeholder={t("描述这个自动化要做什么。可以写清目标、读取范围、何时运行以及不要做什么。", "Describe what this automation should do, including its goal, sources, schedule, and what it must not do.")} value={action.prompt} onChange={event => onChange({ prompt: event.target.value })} />}</Field></div>}
    {action.kind === "script" && <>
      <Field label={t("Python 源码（main.py）", "Python source (main.py)")} issue={issues["action.content"]}>{id => <textarea id={id} className={styles.codeInput} rows={12} value={action.content} onChange={event => onChange({ content: event.target.value, files: [], bundleRef: null })} />}</Field>
      <Field label={t("上传 .tar / .tar.gz", "Upload .tar / .tar.gz")} help={t("上传真实持久化；最大 2 MiB，拒绝路径越界、链接、非 UTF-8、超过 200 文件或展开 2 MiB。", "Uploads persist on the server. Maximum 2 MiB; traversal, links, non-UTF-8, more than 200 files, or over 2 MiB expanded are rejected.")}>{id => <input id={id} type="file" accept=".tar,.tar.gz,.tgz" disabled={!canWrite || disabled} onChange={event => { const file = event.target.files?.[0]; if (file) onUpload(file); event.target.value = ""; }} />}</Field>
      <div className={styles.twoColumns}><Field label={t("入口命令", "Entrypoint")} issue={issues["action.entrypoint"]}>{id => <Input id={id} value={action.entrypoint} onChange={event => onChange({ entrypoint: event.target.value })} />}</Field><Field label={t("Setup 脚本或包内路径", "Setup script or bundled path")} issue={issues["action.setup"]}>{id => <textarea id={id} rows={2} value={action.setup} onChange={event => onChange({ setup: event.target.value })} />}</Field></div>
      {action.files.length > 0 && <details><summary>{action.files.length} {t("个冻结文件", "frozen files")} · {action.bundleRef}</summary>{action.files.map(file => <details key={file.path}><summary>{file.path}</summary><pre>{file.content}</pre></details>)}</details>}
    </>}
  </>;
}
