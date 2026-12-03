import { z } from "zod";
import type { ContextHandoffSummary } from "@agent-workspace/contracts/chat";
import type { ChatAttachment } from "@t3tools/contracts";
import {
  planContextHandoff,
  type ContextHandoffPlan,
  type ContextHandoffStrategy,
  type HandoffMessage,
  type HandoffNativeOutput,
} from "../providers/t3code/handoff.ts";
import { DurableError } from "./errors.ts";
import { deleteRecord, listRecords, readRecord, writeRecord } from "./store.ts";

export const CHAT_CONTEXT_HANDOFFS = "chat:context-handoffs";

const strategySchema = z.enum(["delta_since_target_last_seen", "full_thread_summary"]);
const deliveryStatusSchema = z.enum(["pending", "inline", "injected", "failed"]);
const idSchema = z.string().trim().min(1).max(256);
const itemIdsSchema = z.array(z.string().min(1).max(1024)).max(20_000);

export const chatContextHandoffDeliverySchema = z.strictObject({
  status: deliveryStatusSchema,
  nativeSessionId: z.string().min(1).max(512).optional(),
  at: z.string().min(1).max(64).optional(),
});

export const chatContextHandoffSchema = z.strictObject({
  version: z.literal(1),
  id: idSchema,
  threadId: idSchema,
  targetGenerationId: idSchema,
  strategy: strategySchema,
  fromProviderInstanceId: idSchema,
  toProviderInstanceId: idSchema,
  coveredGenerationIds: itemIdsSchema,
  coveredMessageIds: itemIdsSchema,
  selectedItemIds: itemIdsSchema,
  omittedItemIds: itemIdsSchema,
  /** Includes projection-level omissions that have no stable item ID. */
  omittedItems: z.number().int().nonnegative().default(0),
  summaryText: z.string().min(1),
  promptDigest: z.string().regex(/^[a-f0-9]{64}$/),
  promptChars: z.number().int().nonnegative(),
  delivery: chatContextHandoffDeliverySchema,
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export type ChatContextHandoffDelivery = z.infer<typeof chatContextHandoffDeliverySchema>;
export type ChatContextHandoff = z.infer<typeof chatContextHandoffSchema>;
/** Publicly safe projection: summary text and prompt content never leave the server. */
export type ChatContextHandoffView = Omit<ChatContextHandoff, "summaryText">;

export type BuildChatContextHandoffInput = {
  id: string;
  threadId: string;
  targetGenerationId: string;
  strategy: ContextHandoffStrategy;
  fromProviderInstanceId: string;
  toProviderInstanceId: string;
  coveredGenerationIds: ReadonlyArray<string>;
  coveredMessageIds: ReadonlyArray<string>;
  userText: string;
  attachments?: ReadonlyArray<ChatAttachment>;
  messages: ReadonlyArray<HandoffMessage>;
  nativeOutputs?: ReadonlyArray<HandoffNativeOutput>;
  nativeContextEstimate?: number;
  tokenCap?: number;
  modelContextWindow?: number;
  delivery?: ChatContextHandoffDelivery;
  now?: string;
};

function view(record: ChatContextHandoff): ChatContextHandoffView {
  return {
    version: record.version,
    id: record.id,
    threadId: record.threadId,
    targetGenerationId: record.targetGenerationId,
    strategy: record.strategy,
    fromProviderInstanceId: record.fromProviderInstanceId,
    toProviderInstanceId: record.toProviderInstanceId,
    coveredGenerationIds: record.coveredGenerationIds,
    coveredMessageIds: record.coveredMessageIds,
    selectedItemIds: record.selectedItemIds,
    omittedItemIds: record.omittedItemIds,
    omittedItems: record.omittedItems,
    promptDigest: record.promptDigest,
    promptChars: record.promptChars,
    delivery: record.delivery,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function invalidRecord(targetGenerationId: string): never {
  throw new DurableError(
    409,
    "context_handoff_invalid_record",
    `Context handoff ${targetGenerationId} is not a valid version 1 record.`,
  );
}

function assertReferences(record: ChatContextHandoff): void {
  if (!readRecord<Record<string, unknown>>("chat:threads", record.threadId)) {
    throw new DurableError(
      409,
      "context_handoff_invalid_thread",
      `Context handoff ${record.targetGenerationId} references an unknown session.`,
    );
  }
  const generation = readRecord<Record<string, unknown>>(
    "chat:generations",
    record.targetGenerationId,
  );
  if (!generation) {
    throw new DurableError(
      409,
      "context_handoff_invalid_generation",
      `Context handoff ${record.targetGenerationId} references an unknown generation.`,
    );
  }
  if (generation.threadId !== record.threadId) {
    throw new DurableError(
      409,
      "context_handoff_thread_mismatch",
      `Context handoff ${record.targetGenerationId} does not belong to session ${record.threadId}.`,
    );
  }
}

function parseStored(raw: unknown, targetGenerationId: string): ChatContextHandoff {
  const parsed = chatContextHandoffSchema.safeParse(raw);
  if (!parsed.success || parsed.data.targetGenerationId !== targetGenerationId) {
    invalidRecord(targetGenerationId);
  }
  return parsed.data;
}

function buildContextHandoffRecord(
  input: BuildChatContextHandoffInput,
  plan: ContextHandoffPlan,
): ChatContextHandoff {
  const now = input.now ?? new Date().toISOString();
  return {
    version: 1,
    id: input.id,
    threadId: input.threadId,
    targetGenerationId: input.targetGenerationId,
    strategy: input.strategy,
    fromProviderInstanceId: input.fromProviderInstanceId,
    toProviderInstanceId: input.toProviderInstanceId,
    coveredGenerationIds: [...input.coveredGenerationIds],
    coveredMessageIds: [...input.coveredMessageIds],
    selectedItemIds: plan.selectedItemIds,
    omittedItemIds: plan.omittedItemIds,
    omittedItems: plan.omittedItems,
    summaryText: plan.summaryText,
    promptDigest: plan.promptDigest,
    promptChars: plan.promptChars,
    delivery: input.delivery ?? { status: "pending" },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Builds a persistable handoff from caller-projected messages/native outputs.
 * It performs no store or PM reads; only the caller-supplied ids are recorded.
 */
export function buildChatContextHandoff(input: BuildChatContextHandoffInput): ChatContextHandoff {
  const plan = planContextHandoff({
    threadId: input.threadId,
    strategy: input.strategy,
    userText: input.userText,
    ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
    messages: input.messages,
    ...(input.nativeOutputs === undefined ? {} : { nativeOutputs: input.nativeOutputs }),
    ...(input.nativeContextEstimate === undefined
      ? {}
      : { nativeContextEstimate: input.nativeContextEstimate }),
    ...(input.tokenCap === undefined ? {} : { tokenCap: input.tokenCap }),
    ...(input.modelContextWindow === undefined
      ? {}
      : { modelContextWindow: input.modelContextWindow }),
  });
  return buildContextHandoffRecord(input, plan);
}

/** Persists a built handoff; `createdAt` is immutable across reseeds. */
export function saveChatContextHandoff(record: ChatContextHandoff): ChatContextHandoffView {
  const parsed = chatContextHandoffSchema.safeParse(record);
  if (!parsed.success) {
    throw new DurableError(400, "context_handoff_invalid", "Context handoff record is invalid.");
  }
  const existing = readRecord<unknown>(CHAT_CONTEXT_HANDOFFS, parsed.data.targetGenerationId);
  let createdAt = parsed.data.createdAt;
  let id = parsed.data.id;
  if (
    existing !== null &&
    typeof existing === "object" &&
    "createdAt" in existing &&
    typeof existing.createdAt === "string"
  ) {
    createdAt = existing.createdAt;
    if ("id" in existing && typeof existing.id === "string" && existing.id.trim()) id = existing.id;
  }
  const stored = { ...parsed.data, id, createdAt };
  writeRecord(CHAT_CONTEXT_HANDOFFS, stored.targetGenerationId, stored);
  return view(stored);
}

/** @internal Delivery-only read; the summary must never reach a client projection. */
export function readChatContextHandoffContent(
  targetGenerationId: string,
): ChatContextHandoff | null {
  const raw = readRecord<unknown>(CHAT_CONTEXT_HANDOFFS, targetGenerationId);
  if (raw === null) return null;
  const record = parseStored(raw, targetGenerationId);
  assertReferences(record);
  return record;
}

export function getChatContextHandoff(targetGenerationId: string): ChatContextHandoffView | null {
  const record = readChatContextHandoffContent(targetGenerationId);
  return record === null ? null : view(record);
}

/** Content-free public projection; never includes summary text or item IDs. */
export function publicChatContextHandoffSummary(record: ChatContextHandoffView): ContextHandoffSummary {
  return {
    id: record.id,
    strategy: record.strategy,
    fromProviderInstanceId: record.fromProviderInstanceId,
    toProviderInstanceId: record.toProviderInstanceId,
    coveredGenerationCount: record.coveredGenerationIds.length,
    omittedItems: record.omittedItems,
    delivery: record.delivery.status,
  };
}

export function listChatContextHandoffsByThread(threadId: string): ChatContextHandoffView[] {
  if (!readRecord<Record<string, unknown>>("chat:threads", threadId)) {
    throw new DurableError(
      409,
      "context_handoff_invalid_thread",
      `Context handoffs cannot be listed for unknown session ${threadId}.`,
    );
  }
  return listRecords<unknown>(CHAT_CONTEXT_HANDOFFS)
    .flatMap((raw) => {
      if (
        raw === null ||
        typeof raw !== "object" ||
        !("targetGenerationId" in raw) ||
        typeof raw.targetGenerationId !== "string"
      ) {
        return [];
      }
      const record = parseStored(raw, raw.targetGenerationId);
      if (record.threadId !== threadId) return [];
      assertReferences(record);
      return [view(record)];
    })
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function updateChatContextHandoffDelivery(
  targetGenerationId: string,
  delivery: ChatContextHandoffDelivery,
): ChatContextHandoffView {
  const record = readChatContextHandoffContent(targetGenerationId);
  if (record === null) {
    throw new DurableError(
      404,
      "context_handoff_not_found",
      `Context handoff ${targetGenerationId} was not found.`,
    );
  }
  const parsed = chatContextHandoffDeliverySchema.safeParse(delivery);
  if (!parsed.success) {
    throw new DurableError(400, "context_handoff_invalid_delivery", "Handoff delivery is invalid.");
  }
  const updated: ChatContextHandoff = {
    ...record,
    delivery: parsed.data,
    updatedAt: new Date().toISOString(),
  };
  writeRecord(CHAT_CONTEXT_HANDOFFS, targetGenerationId, updated);
  return view(updated);
}

export function removeChatContextHandoffsByThread(threadId: string): number {
  let removed = 0;
  for (const raw of listRecords<unknown>(CHAT_CONTEXT_HANDOFFS)) {
    if (
      raw === null ||
      typeof raw !== "object" ||
      !("threadId" in raw) ||
      raw.threadId !== threadId ||
      !("targetGenerationId" in raw) ||
      typeof raw.targetGenerationId !== "string"
    ) {
      continue;
    }
    deleteRecord(CHAT_CONTEXT_HANDOFFS, raw.targetGenerationId);
    removed += 1;
  }
  return removed;
}
