import type { CollaborationRun, CollaborationRunStatus } from '@agent-workspace/contracts/collaboration';

/**
 * Read-only projection of durable collaboration Runs for a task card and the
 * task context sidebar. A Run's business state never becomes the PM task's
 * state: "Run completed" is not "task complete".
 */

export type AgentRunTone = 'running' | 'waiting' | 'failed' | 'success' | 'neutral';

/** Active means the execution chain still exists; it is not progress or success. */
const ACTIVE_STATUS: Record<CollaborationRunStatus, boolean> = {
  queued: true, running: true, waiting: true,
  succeeded: false, failed: false, cancelled: false, interrupted: false, unknown: false,
};

export function isActiveRun(run: Pick<CollaborationRun, 'status'>): boolean {
  return ACTIVE_STATUS[run.status];
}

export function runTone(run: Pick<CollaborationRun, 'status'>): AgentRunTone {
  switch (run.status) {
    case 'running': return 'running';
    case 'waiting': return 'waiting';
    case 'failed':
    case 'interrupted': return 'failed';
    case 'unknown': return 'waiting';
    case 'succeeded': return 'success';
    case 'queued':
    case 'cancelled': return 'neutral';
  }
}

/** Short run state. A wait names what it needs; it is not a failure or completion. */
export function runStatusLabel(run: Pick<CollaborationRun, 'status' | 'wait'>, en: boolean): string {
  if (run.status === 'waiting') {
    switch (run.wait?.kind) {
      case 'native_input': return en ? 'Awaiting input' : '等待输入';
      case 'pm_approval': return en ? 'Awaiting approval' : '等待确认';
      case 'agent_concurrency': return en ? 'Awaiting slot' : '等待执行位';
      case 'workspace_writer': return en ? 'Awaiting writer' : '等待写入';
      case 'children': return en ? 'Awaiting children' : '等待子运行';
      case 'duration_limit': return en ? 'Duration limit' : '达到时长上限';
      case 'run_limit': return en ? 'Run limit' : '达到运行上限';
      case 'output_limit': return en ? 'Output limit' : '达到输出上限';
    }
    return en ? 'Waiting' : '等待中';
  }
  switch (run.status) {
    case 'queued': return en ? 'Queued' : '排队中';
    case 'running': return en ? 'Running' : '运行中';
    case 'succeeded': return en ? 'Run completed' : '运行完成';
    case 'failed': return en ? 'Run failed' : '运行失败';
    case 'cancelled': return en ? 'Cancelled' : '已取消';
    case 'interrupted': return en ? 'Interrupted' : '已中断';
    case 'unknown': return en ? 'Outcome unknown' : '结果待核对';
  }
}

export function runAgentName(run: Pick<CollaborationRun, 'teamVersion' | 'agentVersions'>): string {
  if (run.teamVersion) return run.teamVersion.config.name;
  return run.agentVersions[0]?.config.name ?? 'Agent';
}

/** A Team's members may use different models, so only a single Agent names one. */
export function runModelName(run: Pick<CollaborationRun, 'teamVersion' | 'agentVersions'>): string | null {
  return run.teamVersion ? null : run.agentVersions[0]?.config.model ?? null;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Compact elapsed span: 42s, 8m, 2h 10m, 3d 4h. */
export function formatRunDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** Active runs count since they started (or waited); finished runs report their duration. */
export function runElapsed(run: CollaborationRun, now: number): string | null {
  if (run.status === 'waiting') return formatRunDuration(now - (parseTime(run.wait?.since) ?? parseTime(run.startedAt) ?? parseTime(run.createdAt) ?? now));
  const started = parseTime(run.startedAt) ?? parseTime(run.createdAt);
  const finished = parseTime(run.finishedAt);
  if (run.status === 'running' || run.status === 'queued') return formatRunDuration(started === null ? null : now - started);
  if (started !== null && finished !== null) return formatRunDuration(finished - started);
  return null;
}

function lastTouched(run: CollaborationRun): number {
  return parseTime(run.finishedAt) ?? parseTime(run.updatedAt) ?? parseTime(run.createdAt) ?? 0;
}

function waitRank(run: CollaborationRun): number {
  // A request that needs a person outranks other waits; all waits still outrank running/queued.
  if (run.wait?.kind === 'native_input' || run.wait?.kind === 'pm_approval') return 0;
  return 1;
}

/** Active rows first (needs a person, then running, then queued), otherwise the latest outcome. */
export function compareTaskRuns(a: CollaborationRun, b: CollaborationRun): number {
  const activeA = isActiveRun(a);
  const activeB = isActiveRun(b);
  if (activeA !== activeB) return activeA ? -1 : 1;
  if (activeA) {
    if (a.status === 'waiting' && b.status === 'waiting') {
      const rank = waitRank(a) - waitRank(b);
      if (rank) return rank;
      // The oldest wait is the most urgent.
      return (parseTime(a.wait?.since) ?? 0) - (parseTime(b.wait?.since) ?? 0);
    }
    const order: Record<string, number> = { waiting: 0, running: 1, queued: 2 };
    const rank = (order[a.status] ?? 3) - (order[b.status] ?? 3);
    if (rank) return rank;
    // The longest-running work is the one most likely to be stuck.
    return (parseTime(a.startedAt) ?? parseTime(a.createdAt) ?? 0) - (parseTime(b.startedAt) ?? parseTime(b.createdAt) ?? 0);
  }
  return lastTouched(b) - lastTouched(a) || b.createdAt.localeCompare(a.createdAt);
}

export function sortTaskRuns(runs: readonly CollaborationRun[]): CollaborationRun[] {
  return [...runs].sort(compareTaskRuns);
}

export type TaskRunSummary = {
  headline: CollaborationRun;
  tone: AgentRunTone;
  label: string;
  elapsed: string | null;
  agent: string;
  model: string | null;
  activeCount: number;
  totalCount: number;
  /** Full text for the card's title/tooltip; never a status claim about the task. */
  title: string;
};

/** The one row a board card shows: the run that needs attention first, else the latest result. */
export function summarizeTaskRuns(runs: readonly CollaborationRun[], now: number, en: boolean): TaskRunSummary | null {
  if (!runs.length) return null;
  const headline = sortTaskRuns(runs)[0]!;
  const activeCount = runs.filter(isActiveRun).length;
  const tone = runTone(headline);
  const label = runStatusLabel(headline, en);
  const elapsed = runElapsed(headline, now);
  const agent = runAgentName(headline);
  const model = runModelName(headline);
  const parts = [`${label}${elapsed ? ` · ${elapsed}` : ''}`, `${agent}${model ? ` · ${model}` : ''}`];
  if (headline.wait) parts.push(headline.wait.reason);
  if (headline.error) parts.push(headline.error.message);
  if (headline.goal) parts.push(headline.goal);
  if (activeCount > 1) parts.push(en ? `${activeCount} active runs` : `${activeCount} 个运行进行中`);
  return { headline, tone, label, elapsed, agent, model, activeCount, totalCount: runs.length, title: parts.join('\n') };
}

export function groupTaskRuns(runs: readonly CollaborationRun[]): Map<string, CollaborationRun[]> {
  const byTask = new Map<string, CollaborationRun[]>();
  for (const run of runs) {
    const current = byTask.get(run.target.taskId);
    if (current) current.push(run);
    else byTask.set(run.target.taskId, [run]);
  }
  return byTask;
}
