import { statusCategory, type FileRecord, type WorkspaceSnapshot } from '../../../../../../packages/pm-schema/index.ts';

type Counts = { closed: number; total: number };
export type ProjectProgress = ReadonlyMap<string, Counts> | null;
export const readableSource = (file: FileRecord) => !file.stale && !file.error && !file.diagnostics?.some(issue => issue.severity === 'error');

/** Count saved work by its configured category, not its display status or workflow state ID. */
export function projectProgress(snapshot: WorkspaceSnapshot | undefined, visit?: (file: FileRecord, state: 'completed' | 'open' | 'canceled') => void): ProjectProgress {
  if (!snapshot || snapshot.configurationErrors.some(issue => issue.severity === 'error')) return null;
  const progress = new Map<string, Counts>();
  for (const file of snapshot.files) {
    const { entity, project, archived } = file.entity;
    if (entity !== 'work_item' || !project || archived || !readableSource(file)) continue;
    const category = statusCategory(file.entity, snapshot.configuration);
    if (!category) continue;
    const state = category === 'canceled' || category === 'completed' ? category : 'open';
    visit?.(file, state);
    if (state === 'canceled') continue;
    let counts = progress.get(project);
    if (!counts) progress.set(project, counts = { total: 0, closed: 0 });
    counts.total++;
    if (state === 'completed') counts.closed++;
  }
  return progress;
}

const emptyCounts: Counts = { closed: 0, total: 0 };
export function projectCompletion(progress: NonNullable<ProjectProgress>, projectId: string): { taskCounts: Counts; health: number | null };
export function projectCompletion(progress: ProjectProgress, projectId: string): { taskCounts: Counts | null; health: number | null };
export function projectCompletion(progress: ProjectProgress, projectId: string) {
  const taskCounts = progress ? progress.get(projectId) ?? emptyCounts : null;
  return { taskCounts, health: taskCounts?.total ? Math.round(taskCounts.closed / taskCounts.total * 100) : null };
}
