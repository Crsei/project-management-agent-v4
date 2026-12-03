import type { GitAction, GitActionReceipt } from '@agent-workspace/contracts/source-control';
import { readRecord, transaction, writeRecord } from '../durable/store.ts';
import { DurableError } from '../durable/errors.ts';

const NAMESPACE = 'source-control:actions-v1';
const ACTIVE_MS = 5_000;

type StoredReceipt = GitActionReceipt & { version: number };

function read(actionId: string): StoredReceipt | null {
  const value = readRecord<StoredReceipt>(NAMESPACE, actionId);
  return value && typeof value === 'object' ? value : null;
}

export function readActionReceipt(actionId: string): GitActionReceipt | null {
  const value = read(actionId);
  return value ? { ...value, version: undefined } as unknown as GitActionReceipt : null;
}

export function beginAction(
  actionId: string,
  threadId: string,
  action: GitAction,
  expected?: GitActionReceipt['expected'],
): { receipt: GitActionReceipt; created: boolean } {
  return transaction(() => {
    const existing = read(actionId);
    if (existing) {
      if (existing.threadId !== threadId || existing.action !== action)
        throw new DurableError(409, 'action_id_conflict', '该 actionId 已绑定其他会话或动作；不能更换输入重放。');
      return { receipt: strip(existing), created: false };
    }
    const now = new Date().toISOString();
    const value: StoredReceipt = {
      actionId, threadId, action, state: 'pending', createdAt: now, updatedAt: now,
      ...(expected ? { expected } : {}), version: 1,
    };
    writeRecord(NAMESPACE, actionId, value);
    return { receipt: strip(value), created: true };
  });
}

export function completeAction(
  actionId: string,
  result: NonNullable<GitActionReceipt['result']>,
): GitActionReceipt {
  return transaction(() => {
    const current = read(actionId);
    if (!current) throw new DurableError(409, 'action_receipt_missing', '动作收据不可用；不能确认结果。');
    const value: StoredReceipt = {
      ...current, state: 'completed', updatedAt: new Date().toISOString(), result, version: current.version + 1,
    };
    delete value.error;
    writeRecord(NAMESPACE, actionId, value);
    return strip(value);
  });
}

export function failAction(actionId: string, code: string, message: string): GitActionReceipt {
  return transaction(() => {
    const current = read(actionId);
    if (!current) throw new DurableError(409, 'action_receipt_missing', '动作收据不可用；不能记录失败。');
    const value: StoredReceipt = {
      ...current, state: 'unknown', updatedAt: new Date().toISOString(),
      error: { code, message }, version: current.version + 1,
    };
    writeRecord(NAMESPACE, actionId, value);
    return strip(value);
  });
}

/**
 * A pending receipt older than the action window cannot be assumed failed or completed.
 * It remains unknown until a caller reconciles the actual Git/remote state.
 */
export function staleAction(actionId: string): boolean {
  const value = read(actionId);
  if (!value || value.state !== 'pending') return false;
  return Date.now() - Date.parse(value.updatedAt) > ACTIVE_MS;
}

function strip(value: StoredReceipt): GitActionReceipt {
  const { version: _version, ...rest } = value;
  return rest;
}
