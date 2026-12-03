import { statusCategory, type FileRecord, type WorkspaceSnapshot } from '../../../../../../packages/pm-schema/index.ts';
import { calendarDay } from '../markdown/task-collection-model.ts';
import { projectCompletion, projectProgress, readableSource } from './project-progress-model.ts';

export type HomeTaskTab = 'todo' | 'overdue' | 'completed';
export interface HomeProjectProgress {
  file: FileRecord;
  total: number;
  completed: number;
  percent: number | null;
}
export interface HomeDeadlineGroup { id: 'today' | 'tomorrow' | 'week'; files: FileRecord[] }
export interface WorkspaceHomeModel {
  projects: FileRecord[];
  activeProjects: HomeProjectProgress[];
  tasks: FileRecord[];
  open: FileRecord[];
  completed: FileRecord[];
  overdue: FileRecord[] | null;
  mine: Record<HomeTaskTab, FileRecord[] | null>;
  deadlines: HomeDeadlineGroup[] | null;
  excludedSources: number;
}

const byDue = (a: FileRecord, b: FileRecord) => (a.entity.due || '9999-12-31').localeCompare(b.entity.due || '9999-12-31') || a.id.localeCompare(b.id, undefined, { numeric: true });

/** Saved, authorized Markdown only. Percentages never determine a lifecycle state. */
export function workspaceHomeModel(snapshot: WorkspaceSnapshot, actorId: string, projectIds: readonly string[] | null, today: string | null): WorkspaceHomeModel | null {
  const configuration = snapshot.configuration;
  const authorized = projectIds === null ? null : new Set(projectIds);
  const inScope = (file: FileRecord) => authorized === null || authorized.has(file.entity.entity === 'project' ? file.id : file.entity.project || '');
  const sources = snapshot.files.filter(file => ['project', 'work_item'].includes(file.entity.entity) && inScope(file));
  const projects = sources.filter(file => file.entity.entity === 'project' && !file.entity.archived && readableSource(file) && statusCategory(file.entity, configuration));
  const projectById = new Map(projects.map(file => [file.id, file]));
  // An archived or unreadable parent is not a current workspace work surface.
  // A terminal project does not rewrite its children's own workflow categories.
  const tasks: FileRecord[] = [], open: FileRecord[] = [], completed: FileRecord[] = [];
  const progress = projectProgress(snapshot, (file, state) => {
    if (!projectById.has(file.entity.project!)) return;
    tasks.push(file);
    if (state === 'completed') completed.push(file);
    if (state === 'open') open.push(file);
  });
  if (!progress) return null;
  open.sort(byDue);
  // There is no trustworthy completion timestamp in FileRecord; ID order is explicit.
  completed.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const overdue = today ? open.filter(file => !!file.entity.due && file.entity.due < today) : null;
  const mine = {
    todo: today ? open.filter(file => file.entity.assignee === actorId && (!file.entity.due || file.entity.due >= today)) : null,
    overdue: overdue?.filter(file => file.entity.assignee === actorId) ?? null,
    completed: completed.filter(file => file.entity.assignee === actorId),
  };
  const tomorrow = today && calendarDay(today, 1), last = today && calendarDay(today, 7);
  const deadlines: HomeDeadlineGroup[] | null = today && tomorrow && last ? [
    { id: 'today', files: open.filter(file => file.entity.due === today) },
    { id: 'tomorrow', files: open.filter(file => file.entity.due === tomorrow) },
    { id: 'week', files: open.filter(file => !!file.entity.due && file.entity.due > tomorrow && file.entity.due <= last) },
  ] : null;
  const activeProjects = projects.filter(file => !['completed', 'canceled'].includes(statusCategory(file.entity, configuration)!)).sort(byDue).map(file => {
    const { taskCounts, health } = projectCompletion(progress, file.id);
    return { file, total: taskCounts.total, completed: taskCounts.closed, percent: health };
  });
  const excludedSources = sources.filter(file => !file.entity.archived && (!readableSource(file) || !statusCategory(file.entity, configuration))).length + snapshot.unsupportedFiles.length;
  return { projects, activeProjects, tasks, open, completed, overdue, mine, deadlines, excludedSources };
}
