import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { CollaborationRun, RunsResponse } from '@agent-workspace/contracts/collaboration';
import { workspaceClient } from '@/lib/agent-client';
import { agentUrl } from '@/lib/agent-url';
import { usePmService } from '../service/pm-service';
import {
  groupTaskRuns,
  isActiveRun,
  runAgentName,
  runElapsed,
  runModelName,
  runStatusLabel,
  runTone,
  sortTaskRuns,
  summarizeTaskRuns,
  type AgentRunTone,
} from './task-agent-runs-model';
import './task-agent-runs.css';

/**
 * Task cards and the task detail read the same durable Run list under the
 * current PM session. A restricted or unavailable Agent service leaves the
 * cards unchanged and says so in the detail; it never turns into "no runs".
 */
export function useTaskAgentRuns(workspaceId: string | undefined, projectId: string | undefined) {
  const { actor, actorEpoch } = usePmService();
  const query = useQuery({
    queryKey: ['pm', 'task-agent-runs', workspaceId ?? 'none', projectId ?? '*', actor?.id ?? 'anonymous', actorEpoch],
    enabled: !!workspaceId,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ workspaceId: workspaceId! });
      if (projectId) params.set('projectId', projectId);
      return workspaceClient.json<RunsResponse>(`/api/collaboration/runs?${params}`, { signal, cache: 'no-store' });
    },
    retry: false,
    staleTime: 2_000,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      const runs = query.state.data?.runs;
      if (!runs) return false;
      return runs.some(isActiveRun) ? 5_000 : 30_000;
    },
  });
  const runs = useMemo(() => query.data?.runs ?? [], [query.data]);
  const byTask = useMemo(() => groupTaskRuns(runs), [runs]);
  return {
    runs,
    byTask,
    loading: query.isPending,
    loaded: query.isSuccess,
    error: query.error,
    refresh: () => void query.refetch(),
  };
}

/** A status mark with no icon dependency: the running ring is the only animated state. */
export function AgentRunGlyph({ tone }: { tone: AgentRunTone }) {
  return <span className="agent-run-glyph" data-tone={tone} aria-hidden="true" />;
}

/** The card row: needs a person, running, or the latest outcome; the task's own status is untouched. */
export function TaskCardAgentRun({ runs, en }: { runs: readonly CollaborationRun[] | undefined; en: boolean }) {
  const summary = useMemo(() => summarizeTaskRuns(runs ?? [], Date.now(), en), [runs, en]);
  if (!summary) return null;
  const extra = summary.activeCount > 1 ? summary.activeCount - 1 : 0;
  return (
    <div className="card-agent-run" data-tone={summary.tone} title={summary.title} aria-label={summary.title}>
      <AgentRunGlyph tone={summary.tone} />
      <span className="card-agent-run-label">{summary.label}</span>
      <span className="card-agent-run-agent">{summary.agent}{summary.model ? ` · ${summary.model}` : ''}</span>
      {extra > 0 && <span className="card-agent-run-count">+{extra}</span>}
      {summary.elapsed && <span className="card-agent-run-elapsed">{summary.elapsed}</span>}
    </div>
  );
}

/** The detail header chip: the same headline as the card, opening the context panel on press. */
export function TaskAgentRunChip({ workspaceId, projectId, taskId, en, onOpen }: { workspaceId: string; projectId: string; taskId: string; en: boolean; onOpen: () => void }) {
  const runs = useTaskAgentRuns(workspaceId, projectId);
  const summary = summarizeTaskRuns(runs.byTask.get(taskId) ?? [], Date.now(), en);
  if (!summary) return null;
  return (
    <button type="button" className="issue-meta-count task-agent-run-chip" data-tone={summary.tone} title={summary.title} onClick={onOpen}>
      <AgentRunGlyph tone={summary.tone} />
      <span>{summary.label}{summary.elapsed ? ` · ${summary.elapsed}` : ''}</span>
    </button>
  );
}

/** Full task context: every related Run, waits and errors included, newest attention first. */
export function TaskAgentRunsPanel({ workspaceId, projectId, taskId, en }: { workspaceId: string; projectId: string; taskId: string; en: boolean }) {
  const runs = useTaskAgentRuns(workspaceId, projectId);
  const all = runs.byTask.get(taskId) ?? [];
  const ordered = sortTaskRuns(all);
  const shown = ordered.slice(0, 5);
  const hidden = ordered.length - shown.length;
  const summary = summarizeTaskRuns(all, Date.now(), en);
  const t = (english: string, zh: string) => en ? english : zh;
  const runBoard = agentUrl("/runs", { view: "business", workspaceId, projectId, taskId });
  return (
    <section className="issue-context-card task-agent-runs" aria-label={t('Agent runs', 'Agent 运行')}>
      <header className="issue-context-card-heading">
        <h3>{t('Agent runs', 'Agent 运行')}</h3>
        {summary && <span className="task-agent-runs-count" data-tone={summary.tone}>{summary.activeCount ? t(`${summary.activeCount} active`, `${summary.activeCount} 个进行中`) : t(`${summary.totalCount} total`, `${summary.totalCount} 个运行`)}</span>}
      </header>
      {runs.loading && !runs.loaded && <p className="issue-context-muted" role="status">{t('Reading Agent runs…', '正在读取 Agent 运行…')}</p>}
      {runs.error && !all.length && <div role="alert"><p className="issue-context-muted">{t('Agent runs are unavailable. This is not an empty list.', '无法读取 Agent 运行；这不是「没有运行」。')}</p><button type="button" className="issue-context-link" onClick={runs.refresh}>{t('Retry', '重试')}</button></div>}
      {runs.loaded && !all.length && <p className="issue-context-muted">{t('No Agent runs for this task yet.', '此任务暂无 Agent 运行。')}</p>}
      {shown.length > 0 && (
        <ol className="task-agent-run-list">
          {shown.map(run => {
            const tone = runTone(run);
            const elapsed = runElapsed(run, Date.now());
            const agent = runAgentName(run);
            const model = runModelName(run);
            return (
              <li key={run.id} className="task-agent-run" data-tone={tone}>
                <div className="task-agent-run-heading">
                  <AgentRunGlyph tone={tone} />
                  <strong>{runStatusLabel(run, en)}</strong>
                  {elapsed && <span className="task-agent-run-elapsed">{elapsed}</span>}
                </div>
                <p className="task-agent-run-goal" title={run.goal}>{run.goal}</p>
                <p className="task-agent-run-agent">{agent}{model ? ` · ${model}` : ''}</p>
                {run.wait && <p className="task-agent-run-note" data-tone="waiting" title={run.wait.reason}>{run.wait.reason}</p>}
                {run.error && <p className="task-agent-run-note" data-tone="error" title={run.error.message}>{run.error.message}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {hidden > 0 && <p className="issue-context-muted">{t(`${hidden} more runs`, `另有 ${hidden} 个运行`)}</p>}
      {runs.error && all.length > 0 && <button type="button" className="issue-context-link" onClick={runs.refresh}>{t('Refresh failed; retry', '刷新失败，重试')}</button>}
      {all.length > 0 && <Link className="issue-context-link" to={runBoard}>{t('Open Run board', '打开运行面板')}</Link>}
      <p className="task-agent-runs-note">{t('A Run result never completes the task by itself.', '运行结果不会自动完成任务。')}</p>
    </section>
  );
}
