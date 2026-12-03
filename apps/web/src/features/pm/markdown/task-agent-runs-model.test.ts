import assert from 'node:assert/strict';
import test from 'node:test';
import type { CollaborationRun, RunWait } from '@agent-workspace/contracts/collaboration';
import { compareTaskRuns, formatRunDuration, groupTaskRuns, runElapsed, runStatusLabel, summarizeTaskRuns, type AgentRunTone } from './task-agent-runs-model.ts';

const NOW = Date.parse('2026-11-28T12:00:00Z');

function run(overrides: { status: CollaborationRun['status']; [key: string]: unknown }): CollaborationRun {
  return {
    id: 'run-1', goal: 'Ship the task', createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T10:30:00Z',
    startedAt: '2026-11-28T10:00:00Z', finishedAt: null, wait: null, error: null,
    target: { workspaceId: 'workspace', projectId: 'PRJ-001', taskId: 'TASK-001', taskRevision: 'r1' },
    agentVersions: [{ config: { name: 'Builder', model: 'gpt-6' } }], teamVersion: null,
    ...overrides,
  } as unknown as CollaborationRun;
}

test('a task card shows what needs attention, then active work, then the latest outcome', () => {
  const waiting = run({ id: 'waiting', status: 'waiting', wait: { kind: 'pm_approval', since: '2026-11-28T11:00:00Z', reason: 'Approve the push', blockingRunIds: [] } });
  const running = run({ id: 'running', status: 'running' });
  const done = run({ id: 'done', status: 'succeeded', finishedAt: '2026-11-28T11:30:00Z', updatedAt: '2026-11-28T11:30:00Z' });
  assert.equal(summarizeTaskRuns([done, running, waiting], NOW, true)?.headline.id, 'waiting');
  assert.equal(summarizeTaskRuns([done, running], NOW, true)?.headline.id, 'running');
  assert.equal(summarizeTaskRuns([done], NOW, true)?.headline.id, 'done');
});

test('waiting runs that need a person outrank other waits; the oldest wait wins inside a rank', () => {
  const approval = run({ id: 'approval', status: 'waiting', wait: { kind: 'pm_approval', since: '2026-11-28T11:20:00Z', reason: 'Approve', blockingRunIds: [] } });
  const input = run({ id: 'input', status: 'waiting', wait: { kind: 'native_input', since: '2026-11-28T11:10:00Z', reason: 'Answer', blockingRunIds: [] } });
  const olderApproval = run({ id: 'older', status: 'waiting', wait: { kind: 'pm_approval', since: '2026-11-28T10:50:00Z', reason: 'Approve', blockingRunIds: [] } });
  const olderInput = run({ id: 'older-input', status: 'waiting', wait: { kind: 'native_input', since: '2026-11-28T10:40:00Z', reason: 'Answer', blockingRunIds: [] } });
  assert.deepEqual([approval, input].sort(compareTaskRuns).map(item => item.id), ['input', 'approval']);
  assert.deepEqual([approval, olderInput, olderApproval].sort(compareTaskRuns).map(item => item.id), ['older-input', 'older', 'approval']);
});

test('only active runs are summarized as active; finished runs keep their own duration', () => {
  const running = run({ status: 'running', startedAt: '2026-11-28T11:52:00Z' });
  assert.equal(summarizeTaskRuns([running], NOW, true)?.activeCount, 1);
  assert.equal(summarizeTaskRuns([running], NOW, true)?.elapsed, '8m');
  const done = run({ status: 'succeeded', startedAt: '2026-11-28T10:00:00Z', finishedAt: '2026-11-28T10:42:00Z' });
  assert.equal(summarizeTaskRuns([done], NOW, true)?.activeCount, 0);
  assert.equal(summarizeTaskRuns([done], NOW, true)?.elapsed, '42m');
  assert.equal(runElapsed(run({ status: 'waiting', wait: { kind: 'native_input', since: '2026-11-28T11:55:00Z', reason: 'Answer', blockingRunIds: [] } }), NOW), '5m');
});

test('waits name the missing action instead of reporting a failure or completion', () => {
  const waiting = (kind: RunWait['kind']) => run({ status: 'waiting', wait: { kind, since: '2026-11-28T11:00:00Z', reason: 'reason', blockingRunIds: [] } });
  assert.equal(runStatusLabel(waiting('pm_approval'), false), '等待确认');
  assert.equal(runStatusLabel(waiting('native_input'), true), 'Awaiting input');
  assert.equal(runStatusLabel(waiting('workspace_writer'), false), '等待写入');
  assert.equal(runStatusLabel(run({ status: 'succeeded' }), false), '运行完成');
  assert.equal(runStatusLabel(run({ status: 'failed' }), true), 'Run failed');
});

test('elapsed text stays compact and never invents a duration', () => {
  assert.equal(formatRunDuration(0), '0s');
  assert.equal(formatRunDuration(8 * 60_000 + 30_000), '8m');
  assert.equal(formatRunDuration(9_000), '9s');
  assert.equal(formatRunDuration(2 * 3_600_000 + 5 * 60_000), '2h 5m');
  assert.equal(formatRunDuration(3 * 86_400_000 + 4 * 3_600_000), '3d 4h');
  assert.equal(formatRunDuration(null), null);
  const started = Date.parse('2026-11-28T10:00:00Z');
  assert.equal(runElapsed(run({ status: 'running', startedAt: '2026-11-28T11:00:00Z', createdAt: '2026-11-28T10:00:00Z' }), NOW), '1h');
  assert.equal(runElapsed(run({ status: 'succeeded', startedAt: null, finishedAt: null, updatedAt: '2026-11-28T11:30:00Z', createdAt: new Date(started).toISOString() }), NOW), null);
});

test('teams show their name without claiming one member model', () => {
  const team = run({ status: 'running', teamVersion: { config: { name: 'Review crew' } }, agentVersions: [{ config: { name: 'Builder', model: 'gpt-6' } }] });
  assert.equal(summarizeTaskRuns([team], NOW, true)?.agent, 'Review crew');
  assert.equal(summarizeTaskRuns([team], NOW, true)?.model, null);
  const agent = run({ status: 'running' });
  assert.equal(summarizeTaskRuns([agent], NOW, true)?.agent, 'Builder');
  assert.equal(summarizeTaskRuns([agent], NOW, true)?.model, 'gpt-6');
});

test('runs group by their PM task and the card title carries wait and run context', () => {
  const first = run({ id: 'first', status: 'waiting', wait: { kind: 'pm_approval', since: '2026-11-28T11:00:00Z', reason: 'Approve the push', blockingRunIds: [] } });
  const second = run({ id: 'second', status: 'running', target: { workspaceId: 'workspace', projectId: 'PRJ-001', taskId: 'TASK-002', taskRevision: 'r1' } });
  const grouped = groupTaskRuns([first, second]);
  assert.deepEqual([...grouped.keys()], ['TASK-001', 'TASK-002']);
  assert.equal(grouped.get('TASK-001')?.length, 1);
  const summary = summarizeTaskRuns([first], NOW, false);
  assert.equal(summary?.tone, 'waiting' as AgentRunTone);
  assert.match(summary?.title ?? '', /等待确认/);
  assert.match(summary?.title ?? '', /Approve the push/);
  assert.match(summary?.title ?? '', /Ship the task/);
});
