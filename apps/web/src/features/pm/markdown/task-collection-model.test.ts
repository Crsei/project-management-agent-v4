import assert from 'node:assert/strict';
import test from 'node:test';
import type { FileRecord } from '../../../../../../packages/pm-schema/index.ts';
import { taskBoardFiles, type TaskCollection } from './task-collection-model.ts';

const NOW = Date.parse('2026-11-27T12:00:00Z');

function task(id: string, status = 'in_progress', updated = '2026-11-27T10:00:00Z'): FileRecord {
  return {
    id,
    path: `work-items/${id}.md`,
    raw: '',
    revision: 'r1',
    entity: { schema: 'pm/v1', id, entity: 'work_item', title: id, status, 'x-pm-updated-at': updated, blocked_by: [], related_to: [], labels: [], body: '', links: [], checklist: [], views: [] },
  };
}

function collection(files: FileRecord[]): TaskCollection {
  const completed = files.filter(file => file.entity.status === 'done');
  const canceled = files.filter(file => file.entity.status === 'canceled');
  return { files, open: files.filter(file => !['done', 'canceled'].includes(String(file.entity.status))), completed, canceled, groups: [] };
}

test('the board bounds completed cards by their observed update window', () => {
  const open = task('TASK-OPEN');
  const fresh = task('TASK-FRESH', 'done', '2026-11-27T10:00:00Z');
  const week = task('TASK-WEEK', 'done', '2026-11-25T10:00:00Z');
  const old = task('TASK-OLD', 'done', '2026-10-01T10:00:00Z');
  const missing = task('TASK-MISSING', 'done');
  delete missing.entity['x-pm-updated-at'];
  const value = collection([open, fresh, week, old, missing]);

  assert.deepEqual(taskBoardFiles(value, true, false, '24h', NOW).map(file => file.id), ['TASK-OPEN', 'TASK-FRESH', 'TASK-MISSING']);
  assert.deepEqual(taskBoardFiles(value, true, false, '7d', NOW).map(file => file.id), ['TASK-OPEN', 'TASK-FRESH', 'TASK-WEEK', 'TASK-MISSING']);
  assert.deepEqual(taskBoardFiles(value, true, false, 'all', NOW).map(file => file.id), ['TASK-OPEN', 'TASK-FRESH', 'TASK-WEEK', 'TASK-OLD', 'TASK-MISSING']);
  assert.deepEqual(taskBoardFiles(value, false, false, 'all', NOW).map(file => file.id), ['TASK-OPEN']);
});

test('pending-only boards keep completed cards regardless of the display window', () => {
  const old = task('TASK-OLD', 'done', '2026-10-01T10:00:00Z');
  const open = task('TASK-OPEN');
  const value = collection([open, old]);

  assert.deepEqual(taskBoardFiles(value, false, true, '24h', NOW).map(file => file.id), ['TASK-OPEN', 'TASK-OLD']);
});
