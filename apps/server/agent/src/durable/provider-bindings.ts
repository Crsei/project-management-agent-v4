import { z } from "zod";
import type { ProviderBindingSummary } from "@agent-workspace/contracts/chat";
import type { NativeSessionRef, ProviderDriver } from "@agent-workspace/contracts/provider";
import type { ThreadMetadata } from "./threads.ts";
import { executionEnvironmentDigest, systemPromptDigest } from "./chat-context-plan.ts";
import { deleteRecord, getDatabase, listRecords, readRecord, transaction, writeRecord } from "./store.ts";

/** Executable native resume/fork state; never part of Chat history or PM evidence. */
export const PROVIDER_BINDINGS = "chat:provider-bindings";
export type ProviderBindingStatus = "ready" | "error" | "closed";
export type ProviderBinding = {
  version: 1;
  threadId: string;
  providerInstanceId: string;
  driver: string;
  instanceRevision: number;
  cwd: string;
  nativeSession: NativeSessionRef;
  boundaryMessageId: string;
  boundaryGenerationId: string;
  systemPromptDigest: string;
  environmentDigest: string;
  status: ProviderBindingStatus;
  lastError?: string;
  updatedAt: string;
};
export type ProviderBindingInput = Omit<ProviderBinding, "version" | "updatedAt"> & { updatedAt?: string };

const nativeSessionSchema = z.strictObject({
  providerInstanceId: z.string().trim().min(1),
  driver: z.custom<ProviderDriver>((value) => typeof value === "string"),
  sessionId: z.string().trim().min(1),
  turnId: z.string().optional(),
  messageId: z.string().optional(),
  modelId: z.string().trim().min(1),
  cwd: z.string().optional(),
  instanceRevision: z.number().int().nonnegative().optional(),
});
const bindingSchema = z.strictObject({
  version: z.literal(1),
  threadId: z.string().trim().min(1),
  providerInstanceId: z.string().trim().min(1),
  driver: z.string().trim().min(1),
  instanceRevision: z.number().int().nonnegative(),
  cwd: z.string().trim().min(1),
  nativeSession: nativeSessionSchema,
  boundaryMessageId: z.string().trim().min(1),
  boundaryGenerationId: z.string().trim().min(1),
  systemPromptDigest: z.string().trim().min(1),
  environmentDigest: z.string().trim().min(1),
  status: z.enum(["ready", "error", "closed"]),
  lastError: z.string().optional(),
  updatedAt: z.string().trim().min(1),
});
export const providerBindingKey = (threadId: string, providerInstanceId: string): string =>
  JSON.stringify([threadId, providerInstanceId]);

function parseBinding(value: unknown): ProviderBinding | undefined {
  const parsed = bindingSchema.safeParse(value);
  return parsed.success ? (parsed.data as ProviderBinding) : undefined;
}

export function getProviderBinding(threadId: string, providerInstanceId: string): ProviderBinding | undefined {
  return parseBinding(readRecord<unknown>(PROVIDER_BINDINGS, providerBindingKey(threadId, providerInstanceId)));
}

export function listProviderBindings(threadId?: string): ProviderBinding[] {
  const bindings: ProviderBinding[] = [];
  for (const raw of listRecords<unknown>(PROVIDER_BINDINGS)) {
    const binding = parseBinding(raw);
    if (!binding || (threadId !== undefined && binding.threadId !== threadId)) continue;
    bindings.push(binding);
  }
  return bindings.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)
    || (left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0)
    || left.providerInstanceId.localeCompare(right.providerInstanceId));
}

function assertBindingIdentity(binding: ProviderBinding): void {
  if (binding.nativeSession.providerInstanceId !== binding.providerInstanceId
    || binding.nativeSession.instanceRevision !== binding.instanceRevision)
    throw new Error("Provider binding native session identity does not match its provider revision.");
  if (!readRecord<unknown>("chat:threads", binding.threadId))
    throw new Error("Provider binding owner thread does not exist.");
  const generation = readRecord<{ threadId?: unknown }>("chat:generations", binding.boundaryGenerationId);
  if (!generation || (generation.threadId !== undefined && generation.threadId !== binding.threadId))
    throw new Error("Provider binding boundary generation is unavailable.");
}

export function upsertProviderBinding(input: ProviderBindingInput): ProviderBinding {
  const binding = bindingSchema.parse({ ...input, version: 1, updatedAt: input.updatedAt ?? new Date().toISOString() }) as ProviderBinding;
  assertBindingIdentity(binding);
  writeRecord(PROVIDER_BINDINGS, providerBindingKey(binding.threadId, binding.providerInstanceId), binding);
  return binding;
}

export function markProviderBindingError(
  threadId: string,
  providerInstanceId: string,
  message: string,
  updatedAt = new Date().toISOString(),
): ProviderBinding | undefined {
  return transaction(() => {
    const current = getProviderBinding(threadId, providerInstanceId);
    if (!current) return undefined;
    const next: ProviderBinding = { ...current, status: "error", lastError: message, updatedAt };
    writeRecord(PROVIDER_BINDINGS, providerBindingKey(threadId, providerInstanceId), next);
    return next;
  });
}

function bindingKeysForThread(threadId: string): string[] {
  const keys: string[] = [];
  for (const row of getDatabase().prepare("SELECT key FROM records WHERE namespace = ?").iterate(PROVIDER_BINDINGS))
    try {
      const key = JSON.parse(String(row.key)) as unknown;
      if (Array.isArray(key) && key[0] === threadId) keys.push(String(row.key));
    } catch {
      // A malformed key cannot be attributed to a thread; leave it for explicit inspection.
    }
  return keys;
}

/** Provider bindings are capability state, so they leave with their Chat thread. */
export function removeThreadProviderBindings(threadId: string): void {
  transaction(() => {
    for (const key of bindingKeysForThread(threadId)) deleteRecord(PROVIDER_BINDINGS, key);
  });
}

function boundaryGenerationFor(threadId: string, messageId: string): string | undefined {
  let best: { id: string; createdAt: string } | undefined;
  for (const row of listRecords<Record<string, unknown>>("chat:generations")) {
    if (row.threadId !== threadId || typeof row.id !== "string") continue;
    const output = row.output !== null && typeof row.output === "object" && !Array.isArray(row.output)
      ? row.output as Record<string, unknown> : undefined;
    if (row.messageId !== messageId && output?.id !== messageId) continue;
    const createdAt = typeof row.createdAt === "string" ? row.createdAt : "";
    if (!best || createdAt > best.createdAt || (createdAt === best.createdAt && row.id < best.id))
      best = { id: row.id, createdAt };
  }
  return best?.id;
}

/** Establishes binding state only from identities the Chat thread already froze. */
function providerBindingInputFromThread(thread: ThreadMetadata): ProviderBindingInput | undefined {
  const ref = thread.nativeSession;
  if (!ref || !thread.nativeMessageId || thread.deleted) return undefined;
  const instanceRevision = ref.instanceRevision;
  // A legacy thread without frozen prompt/environment identity cannot prove the
  // instructions or scope of its native session; force an explicit handoff.
  if (thread.nativeSystemPrompt === undefined || thread.nativeEnvironment === undefined || !ref.cwd) return undefined;
  const cwd = ref.cwd;
  if (!ref.sessionId.trim() || !Number.isSafeInteger(instanceRevision) || (instanceRevision ?? -1) < 0) return undefined;
  const boundaryGenerationId = boundaryGenerationFor(thread.remoteId, thread.nativeMessageId);
  if (!boundaryGenerationId) return undefined;
  return {
    threadId: thread.remoteId,
    providerInstanceId: ref.providerInstanceId,
    driver: ref.driver,
    instanceRevision: instanceRevision!,
    cwd,
    nativeSession: { ...ref, modelId: ref.modelId ?? thread.settings.model },
    boundaryMessageId: thread.nativeMessageId,
    boundaryGenerationId,
    systemPromptDigest: systemPromptDigest(thread.nativeSystemPrompt),
    environmentDigest: executionEnvironmentDigest(thread.nativeEnvironment),
    status: "ready",
  };
}

/** Read-only seed candidate for preflight; never mutates capability state. */
export function providerBindingFromThread(thread: ThreadMetadata): ProviderBinding | undefined {
  const input = providerBindingInputFromThread(thread);
  return input ? bindingSchema.parse({ ...input, version: 1, updatedAt: new Date().toISOString() }) as ProviderBinding : undefined;
}

export function seedProviderBindingFromThread(thread: ThreadMetadata): ProviderBinding | undefined {
  const binding = providerBindingFromThread(thread);
  return binding ? upsertProviderBinding(binding) : undefined;
}

/** Content-free public view; native session IDs, prompts and directories stay server-owned. */
export function publicProviderBindingSummary(binding: ProviderBinding): ProviderBindingSummary {
  const model = binding.nativeSession.modelId;
  if (!model) throw new Error("Provider binding is missing its model identity.");
  return {
    providerInstanceId: binding.providerInstanceId,
    model,
    driver: binding.driver,
    instanceRevision: binding.instanceRevision,
    status: binding.status,
    lastGenerationId: binding.boundaryGenerationId,
    lastUsedAt: binding.updatedAt,
  };
}
