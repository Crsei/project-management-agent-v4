import { useCallback, useEffect, useRef, useState } from 'react';
import { GitPullRequest } from 'lucide-react';
import type { ProviderInstance, ProvidersResponse } from '@agent-workspace/contracts/provider';
import { workspaceClient } from '@/lib/agent-client';
import type { DeliveryAction, DeliveryScope, DeliveryTree, TaskCodeDelivery } from '../../../../../../packages/contracts/src/task-code-delivery';
import { useOptionalPmAgentPanel } from '../agent/agent-panel-context';
import './task-code-delivery.css';
import { RadixSelect } from "@/components/ui/radix-select"
import { executionSelectionSchema, type ExecutionSelection } from '@agent-workspace/contracts/chat';
import { ExecutionSelectionField } from '@/features/pm/agent/execution-workspace';
import { TaskExecutionBriefPanel } from './TaskExecutionBriefPanel';
import { guidanceReadFailure } from './task-brief-presentation';

type Inspection = { delivery: TaskCodeDelivery; tree: DeliveryTree | null; taskChanged: boolean };
type Props = DeliveryScope & { revision: string; disabled: boolean; en: boolean; openRequest?: number };
const deliveryStepLabels: Record<TaskCodeDelivery['step'], [string, string]> = {
  preparing: ['Preparing branch', '准备分支'],
  ready: ['Ready to develop', '可以开发'],
  developing: ['Agent developing', 'Agent 开发中'],
  developed: ['Developed, needs validation', '已开发，待验证'],
  tested: ['Validated, ready to commit', '已验证，待提交'],
  committed: ['Committed, ready to push', '已提交，待推送'],
  pushed: ['Pushed, ready for PR', '已推送，待创建 PR'],
  pr: ['Draft PR created', '已创建 Draft PR'],
};
const deliveryStepLabel = (step: TaskCodeDelivery['step'], en: boolean) => {
  const labels = deliveryStepLabels[step] ?? [step, step];
  return en ? labels[0] : labels[1];
};
export function TaskCodeDeliveryPanel(props: Props) {
  const { workspaceId, projectId, taskId, revision, disabled, en, openRequest = 0 } = props;
  const panel = useOptionalPmAgentPanel();
  const details = useRef<HTMLDetailsElement>(null);
  const pendingFocus = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [providers, setProviders] = useState<ProviderInstance[]>([]);
  const [providerId, setProviderId] = useState('');
  const [model, setModel] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [command, setCommand] = useState('');
  const [executionSelection, setExecutionSelection] = useState<ExecutionSelection>();
  const [availableSelection, setAvailableSelection] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [providerWarning, setProviderWarning] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const generation = useRef(0);
  const reportError = useCallback((reason: unknown) => {
    if (guidanceReadFailure(reason) === 'access') {
      generation.current += 1;
      setInspection(null); setLoaded(false); setProviders([]); setProviderId(''); setModel('');
      setExecutionSelection(undefined); setAvailableSelection(null); setBusy(false);
      setError('读取权限已失效，敏感交付内容已清理。 / Access expired; delivery content cleared.');
    } else setError(reason instanceof Error ? reason.message : 'Delivery unavailable');
  }, []);
  const t = (english: string, chinese: string) => en ? english : chinese;
  const v = inspection?.delivery;
  const tree = inspection?.tree;
  const provider = providers.find(p => p.instanceId === providerId);
  const blocked = busy || disabled || !!v?.pending || inspection?.taskChanged === true;
  const parsedExecution = executionSelectionSchema.safeParse(executionSelection ?? v?.executionSelection);
  const selectedExecution = parsedExecution.success ? parsedExecution.data : undefined;
  const selectionKey = JSON.stringify(selectedExecution ?? null);
  const reportExecutionAvailability = useCallback((available: boolean) => setAvailableSelection(available ? selectionKey : null), [selectionKey]);
  const executionReady = !!selectedExecution?.agentWorkspaceId && availableSelection === selectionKey;
  const canDevelop = !blocked && executionReady && v?.executionSelection?.version === 2 && v.executionSelection.agentWorkspaceId === selectedExecution?.agentWorkspaceId && v.executionSelection.agentWorkspaceRevision === selectedExecution?.agentWorkspaceRevision && ['ready', 'developed', 'tested'].includes(v.step);
  const inspect = (id: string) => workspaceClient.json<Inspection>(`/api/task-deliveries/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(20000) });
  const load = async () => {
    const response = await workspaceClient.json<{ items: TaskCodeDelivery[] }>(`/api/task-deliveries?${new URLSearchParams({ workspaceId, projectId, taskId })}`, { signal: AbortSignal.timeout(20000) });
    return response.items[0] ? inspect(response.items[0].id) : null;
  };
  useEffect(() => {
    const epoch = ++generation.current;
    setBusy(true); setError('');
    if (!expanded) {
      void workspaceClient.json<{ items: TaskCodeDelivery[] }>(`/api/task-deliveries?${new URLSearchParams({ workspaceId, projectId, taskId })}`, { signal: AbortSignal.timeout(20000) })
        .then(response => {
          if (generation.current !== epoch) return;
          const delivery = response.items[0] ?? null;
          setInspection(delivery ? { delivery, tree: null, taskChanged: false } : null);
          setLoaded(true);
        })
        .catch(reason => { if (generation.current === epoch) reportError(reason); })
        .finally(() => { if (generation.current === epoch) setBusy(false); });
      return () => { generation.current += 1; };
    }
    setProviderWarning('正在读取 Provider，不影响分支准备。');
    void workspaceClient.json<ProvidersResponse>('/api/providers', { signal: AbortSignal.timeout(20000) }).then(catalog => {
      if (generation.current === epoch) { setProviders(catalog.providers); setProviderWarning(''); }
    }).catch(reason => { if (generation.current === epoch) { if (guidanceReadFailure(reason) === 'access') reportError(reason); else setProviderWarning('Provider 读取失败或超时，请重新展开面板重试；分支准备不受影响。'); } });
    void load().then(value => {
      if (generation.current !== epoch) return;
      setInspection(value); setLoaded(true);
    }).catch(reason => { if (generation.current === epoch) reportError(reason); }).finally(() => { if (generation.current === epoch) setBusy(false); });
    return () => { generation.current += 1; };
    // The collapsed summary reads the receipt once; expanding refreshes the receipt and tree.
  }, [expanded, projectId, revision, taskId, workspaceId]);
  useEffect(() => {
    if (!openRequest) return;
    const node = details.current;
    if (!node) return;
    if (!node.open) node.open = true;
    pendingFocus.current = true;
    if (!expanded) { setExpanded(true); return; }
    if (busy) return;
    node.scrollIntoView({ block: 'start' });
    const timer = window.setTimeout(() => {
      pendingFocus.current = false;
      const target = node.querySelector<HTMLElement>(`#task-delivery-base-${taskId}`)
        ?? node.querySelector<HTMLElement>('.task-delivery-content input, .task-delivery-content [data-slot="select-trigger"], .task-delivery-content button');
      target?.focus({ preventScroll: true });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [busy, expanded, openRequest, taskId]);
  const perform = async (action: DeliveryAction) => {
    if (!v || busy || action.action === 'new-session' && !executionReady) return;
    const epoch = generation.current;
    setBusy(true); setError('');
    try {
      await workspaceClient.json(`/api/task-deliveries/${encodeURIComponent(v.id)}/actions`, { method: 'POST', body: JSON.stringify(action) });
      const next = await inspect(v.id);
      if (generation.current === epoch) setInspection(next);
    } catch (reason) { if (generation.current === epoch) reportError(reason); }
    finally { if (generation.current === epoch) setBusy(false); }
  };
  const prepare = async () => {
    if (blocked || !executionReady || !window.confirm(t('Create an independent worktree from the selected Agent Workspace folder and this remote base branch? The PM task target is unchanged. This does not commit or push.', '从所选 Agent Workspace 文件夹和远端基准分支创建独立开发目录？PM 目标任务不变，此操作不会提交或推送。'))) return;
    const epoch = generation.current;
    setBusy(true); setError('');
    try {
      const value = await workspaceClient.json<TaskCodeDelivery>('/api/task-deliveries', { method: 'POST', body: JSON.stringify({ workspaceId, projectId, taskId, taskRevision: revision, id: requestId.current, baseBranch, executionSelection: selectedExecution }) });
      const next = value.git ? await inspect(value.id) : { delivery: value, tree: null, taskChanged: false };
      if (generation.current === epoch) setInspection(next);
    } catch (reason) {
      if (generation.current === epoch) reportError(reason);
      // The original id is retained; never mint a fresh key after an unknown response.
    } finally { if (generation.current === epoch) setBusy(false); }
  };
  const refresh = async () => {
    if (v) return perform({ action: 'refresh' });
    setBusy(true); setError('');
    try { setInspection(await load()); setLoaded(true); } catch (reason) { reportError(reason); } finally { setBusy(false); }
  };
  const feedback = v?.feedback;
  const checks = feedback?.checks ?? [];
  const passedChecks = checks.filter(check => check.conclusion === 'success' || check.status === 'success').length;
  const failedChecks = checks.filter(check => ['failure', 'cancelled', 'timed_out', 'action_required'].includes(check.conclusion ?? '')).length;
  const summary = !loaded
    ? busy ? t('Reading…', '读取中…') : t('Not started', '未开始')
    : error && !v
      ? t('Unavailable', '不可用')
      : !v
        ? t('Not started', '未开始')
        : v.pr
          ? `${feedback?.draft === false ? 'PR' : 'Draft PR'} #${v.pr.number}${feedback ? ` · ${feedback.state}` : ''}${checks.length ? ` · CI ${passedChecks}/${checks.length}${failedChecks ? ` · ${failedChecks} ${t('failing', '失败')}` : ''}` : ''}`
          : `${deliveryStepLabel(v.step, en)}${v.pending ? ` · ${t('unconfirmed', '待确认')}` : ''}`;
  return <details ref={details} className="task-code-delivery" id={`task-delivery-${taskId}`} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <span className="task-delivery-title"><GitPullRequest size={14} aria-hidden="true" />{t('Code delivery · GitHub', '代码交付 · GitHub')}</span>
      <span className="task-delivery-summary" data-state={v?.pr ? (feedback?.state ?? 'open') : v ? 'progress' : error ? 'error' : 'empty'} title={summary}>{summary}</span>
    </summary>
    {expanded && <div className="task-delivery-content">
      <p>{t('Task → branch → Agent & tests → Draft PR → CI / review evidence. No automatic merge, deployment or task completion.', '任务 → 独立分支 → Agent 开发与测试 → Draft PR → CI／评审证据。不自动合并、部署或完成任务。')}</p>
      <small>{t('Trusted local CLI execution, not a security sandbox. Chat storage is still provisional.', '这是受信任的本机 CLI 执行，不是安全沙箱。会话与持久化仍暂沿用 Agent Chat，尚未统一设计。')}</small>
      {busy && <p role="status">{t('Loading / reconciling delivery…', '正在读取或核对交付结果…')}</p>}
      {providerWarning && <small>{providerWarning}</small>}
      {(error || v?.error) && <p role="alert">{error || v?.error}</p>}
      {disabled && <p>{t('Save task changes and check project editing access before starting.', '请先保存任务草稿，并确认项目编辑权限后再启动。')}</p>}
      {inspection?.taskChanged && <p role="alert">{t('Task revision changed. Old delivery is read-only; reconcile the requirement before continuing.', '任务版本已变化：旧交付仅可核对，不可继续开发或发布。')}</p>}
      <button type="button" disabled={busy} onClick={() => void refresh()}>{t('Refresh / reconcile', '刷新／核对结果')}</button>
      <p>{t('PM business target', 'PM 业务目标')}: <code>{workspaceId} / {projectId} / {taskId}</code></p>
      <ExecutionSelectionField value={selectedExecution} allowChatOnly={false} disabled={blocked} onChange={setExecutionSelection} onAvailabilityChange={reportExecutionAvailability} />
      {!executionReady && <p role="status">{t('Select an available Agent Workspace folder explicitly. Missing, replaced, or old directory selections cannot execute; no folder or replacement session is chosen automatically. Closing or renaming a Workspace does not change existing execution bindings. PM document storage is not a source repository.', '请明确选择可用的 Agent Workspace 文件夹。缺失、被替换或旧版目录配置不能执行；不会自动选择目录或替换会话。关闭或重命名 Workspace 不改变已有执行绑定；PM 文档存储不是源码仓库。')}</p>}
      {!v && <><label>{t('Remote base branch', '远端基准分支')}<input id={`task-delivery-base-${taskId}`} value={baseBranch} onChange={e => setBaseBranch(e.target.value)} placeholder={t('Enter the actual remote branch', '填写实际远端分支')} /></label><button type="button" disabled={!loaded || blocked || !baseBranch.trim() || !executionReady} onClick={() => void prepare()}>{t('Create development branch', '创建独立开发分支')}</button></>}
      {v && <>
        <TaskExecutionBriefPanel workspaceId={workspaceId} projectId={projectId} taskId={taskId} deliveryId={v.id} revision={revision} observationVersion={v.version} en={en} originalHref={`#task-delivery-operations-${v.id}`} onAccessFailure={reportError} />
        <dl><dt>{t('Stage', '阶段')}</dt><dd>{v.step}{v.pending ? ` · ${v.pending.action} ${t('unconfirmed', '待确认')}` : ''}</dd><dt>{t('Branch', '分支')}</dt><dd><code>{v.git?.branch ?? '—'}</code></dd><dt>{t('Working directory', '工作目录')}</dt><dd><code>{v.git?.directory ?? '—'}</code></dd><dt>HEAD</dt><dd><code>{tree?.head ?? v.head ?? '—'}</code></dd></dl>
        <button type="button" disabled={busy || disabled || !!v.pending || !executionReady || !!v.generationId && v.generationStatus === 'running'} onClick={() => { if (selectedExecution && window.confirm(t('Create a new idle Chat session bound to this existing delivery worktree? Code, branches and delivery evidence remain unchanged. No model runs now.', '为已有交付 worktree 明确创建新的空闲 Chat 会话？保留代码、分支和交付证据，此时不会运行模型。'))) void perform({ action: 'new-session', executionSelection: selectedExecution, confirm: true }); }}>{t('Create replacement Chat session (no execution)', '新建替代 Chat 会话（不执行）')}</button>
        <label>Provider<RadixSelect value={providerId} disabled={!canDevelop} onChange={e => { setProviderId(e.target.value); setModel(''); }}><option value="">{t('Choose a configured Provider', '选择现有 Provider')}</option>{providers.map(p => <option key={p.instanceId} value={p.instanceId} disabled={!p.enabled || !p.configured || !p.nativeSessionReady}>{p.label}{!p.enabled || !p.configured || !p.nativeSessionReady ? ` · ${t('not ready', '未就绪')}` : ''}</option>)}</RadixSelect></label>
        <label>{t('Model', '模型')}<RadixSelect value={model} disabled={!canDevelop || !provider} onChange={e => setModel(e.target.value)}><option value="">{t('Choose a model', '选择模型')}</option>{provider?.models.map(m => <option key={m.id} value={m.id} disabled={!!m.disabledReason}>{m.label}</option>)}</RadixSelect></label>
        <button type="button" disabled={!canDevelop || !model || !provider?.nativeSessionReady} onClick={() => { if (window.confirm(t('Start the selected Provider? Codex may write/test only in this task worktree; network and out-of-scope permission requests remain denied. Commit, push and PR require separate confirmation.', '使用所选 Provider 开发？仅授权此任务 worktree 写入和测试；网络与越界权限请求仍拒绝，提交／推送／PR 仍需分别确认。'))) void perform({ action: 'develop', providerInstanceId: providerId, model, ...(provider?.driver === 'codex' ? { allowWorktreeWrite: true as const } : {}) }); }}>{t('Start Agent development', '启动 Agent 开发')}</button>
        {v.threadId && panel && <button type="button" onClick={() => { panel.openPanel({ workspaceId, projectId, taskId, title: v.title }); panel.setThreadId(v.threadId); }}>{t('View Agent conversation', '查看 Agent 会话')}</button>}
        <p>{t('Generation', 'Agent 执行')}: {v.generationStatus ?? (v.generationId ? t('Refresh for current state', '请刷新查看状态') : '—')}</p>
        <label>{t('Validation command (explicit local execution; do not enter secrets)', '验证命令（显式本机执行，勿填写秘密）')}<input value={command} onChange={e => setCommand(e.target.value)} disabled={blocked} placeholder="pnpm test" /></label>
        <button type="button" disabled={blocked || !['developed', 'tested'].includes(v.step) || !command.trim()} onClick={() => { if (window.confirm(`${t('Execute in the delivery worktree (120 second limit)?', '在交付工作目录执行以下命令（上限 120 秒）？')}\n${command}`)) void perform({ action: 'test', command, confirm: true }); }}>{t('Run validation', '运行验证')}</button>
        {v.test && <p>{t('Validation', '验证')}: {v.test.passed ? t('Passed for recorded tree', '记录版本通过') : t('Failed or changed tree', '失败或执行期间内容变化')} · exit {v.test.exitCode ?? 'unknown'} · {v.test.at}{tree?.fingerprint !== v.test.fingerprint && v.step === 'tested' ? ` · ${t('STALE', '已过期')}` : ''}</p>}
        {tree && <details><summary>{t('Review exact changed files & diff', '审查待提交文件与差异')} ({tree.files.length})</summary><ul>{tree.files.map(file => <li key={file}><code>{file}</code></li>)}</ul><pre>{tree.diff || t('No tracked diff; inspect new files in the worktree.', '无已跟踪文件差异；新增文件请在工作目录审查。')}</pre></details>}
        <div className="task-delivery-actions" id={`task-delivery-operations-${v.id}`}>
          <button type="button" disabled={blocked || v.step !== 'tested' || !v.test?.passed || !tree?.files.length || tree.fingerprint !== v.test.fingerprint} onClick={() => { if (tree && window.confirm(`${t('Commit exactly these files?', '确认提交以下全部文件？')}\n${tree.files.join('\n')}`)) void perform({ action: 'commit', fingerprint: tree.fingerprint, confirm: true }); }}>{t('Confirm commit', '确认提交')}</button>
          <button type="button" disabled={blocked || v.step !== 'committed'} onClick={() => { if (v.head && window.confirm(`${t('Push this commit to', '确认推送此提交到')} ${v.git?.owner}/${v.git?.repo} · ${v.git?.branch}\n${v.head}`)) void perform({ action: 'push', head: v.head, confirm: true }); }}>{t('Confirm push', '确认推送')}</button>
          <button type="button" disabled={blocked || v.step !== 'pushed'} onClick={() => { if (v.head && window.confirm(t('Create a Draft PR for this delivery? It will not merge or complete the task.', '确认为本次交付创建 Draft PR？不会自动合并或完成任务。'))) void perform({ action: 'draft-pr', head: v.head, confirm: true }); }}>{t('Create Draft PR', '创建 Draft PR')}</button>
        </div>
        {v.pr && <section className="task-delivery-pr" aria-label={t('GitHub pull request', 'GitHub 拉取请求')}>
          <header><h4><GitPullRequest size={15} aria-hidden="true" />{t('Pull request', '拉取请求')}</h4><span data-state={feedback?.state ?? 'open'}>{feedback ? `${feedback.state}${feedback.draft ? ` · ${t('Draft', '草稿')}` : ''}` : t('Created', '已创建')}</span></header>
          <p><a href={v.pr.url} target="_blank" rel="noreferrer">#{v.pr.number} · {v.title}</a></p>
          <p>{t('Head', '提交')} <code>{v.head?.slice(0, 12) ?? '—'}</code> · {t('Base', '基准')} <code>{v.git?.baseBranch ?? '—'}</code></p>
          {!feedback && <p>{t('Refresh to fetch CI checks and reviews from GitHub.', '点击刷新获取 GitHub CI 与评审结果。')}</p>}
        </section>}
        {v.feedback && <section className="task-delivery-feedback" aria-label={t('GitHub evidence', 'GitHub 证据')}><h4>{t('CI and review evidence', 'CI 与评审证据')}</h4><p>{t('Snapshot', '快照')}: {v.feedback.observedAt} · <code>{v.feedback.head}</code></p>{v.feedback.head !== v.head && <p role="alert">{t('Remote HEAD changed; local validation does not cover this version.', '远端 HEAD 已变化，本地验证不覆盖当前版本。')}</p>}{!v.feedback.checks.length ? <p>{t('No CI checks found. This is not a pass.', '未发现 CI 检查，不代表通过。')}</p> : <ul>{v.feedback.checks.map((check, i) => <li key={`${check.name}-${i}`}>{check.name}: {check.status} / {check.conclusion ?? 'pending'}</li>)}</ul>}{!v.feedback.reviews.length ? <p>{t('No reviews yet.', '暂无评审。')}</p> : <ul>{v.feedback.reviews.map(review => <li key={review.id}>{review.author}: {review.state} · {review.commit === v.feedback!.head ? t('current HEAD', '当前 HEAD') : t('older HEAD', '旧版本')}<p>{review.body}</p></li>)}</ul>}</section>}
      </>}
    </div>}
  </details>;
}
