import { createHash } from "node:crypto";
import type { NativeOutputItem } from "@agent-workspace/contracts/output";
import type {
  ChatAttachment,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffBudget,
  historyCost,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";

/** Native output payloads are caller-projected; this module never reads a store. */
export type HandoffPart = {
  type: string;
  text?: string;
  visibility?: string;
  [key: string]: unknown;
};

export type HandoffMessage = {
  id: string;
  role: string;
  parts: ReadonlyArray<HandoffPart>;
};

export type HandoffNativeOutput = {
  generationId: string;
  items: ReadonlyArray<NativeOutputItem>;
};

export type ContextHandoffStrategy = "delta_since_target_last_seen" | "full_thread_summary";

export type ToHistoricalMessagesInput = {
  threadId: string;
  messages: ReadonlyArray<HandoffMessage>;
  nativeOutputs?: ReadonlyArray<HandoffNativeOutput>;
  providerThreadId?: string | null;
};

export type ToHistoricalMessagesResult = {
  messages: OrchestrationV2HistoricalMessage[];
  omittedItems: number;
};

export type PlanContextHandoffInput = {
  threadId: string;
  strategy: ContextHandoffStrategy;
  userText: string;
  attachments?: ReadonlyArray<ChatAttachment>;
  messages: ReadonlyArray<HandoffMessage>;
  nativeOutputs?: ReadonlyArray<HandoffNativeOutput>;
  nativeContextEstimate?: number;
  tokenCap?: number;
  modelContextWindow?: number;
};

export type ContextHandoffPlan = {
  summaryText: string;
  selectedItemIds: string[];
  omittedItemIds: string[];
  omittedItems: number;
  promptDigest: string;
  promptChars: number;
  tokenBudget: number;
};

/** Thrown when even the coverage marker cannot fit the computed handoff budget. */
export class ContextHandoffTooLargeError extends Error {
  readonly code = "context_handoff_too_large";
  readonly tokenBudget: number;

  constructor(tokenBudget: number) {
    super(`Context handoff does not fit the ${String(tokenBudget)}-token budget.`);
    this.name = "ContextHandoffTooLargeError";
    this.tokenBudget = tokenBudget;
  }
}

const COMMAND_OUTPUT_TAIL_CHARS = 4_000;
const COMMAND_INPUT_CHARS = 4_000;
const MAX_ITEM_TEXT_CHARS = 16_000;

const truncateTail = (value: string, limit: number): string =>
  value.length <= limit
    ? value
    : `[truncated ${String(value.length - limit)} chars]\n${value.slice(-limit)}`;

const truncate = (value: string, limit = MAX_ITEM_TEXT_CHARS): string =>
  value.length <= limit
    ? value
    : `${value.slice(0, limit)}\n[truncated ${String(value.length - limit)} chars]`;

function commandValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    // Untrusted provider payload: only known string fields are read.
    const record = value as Record<string, unknown>;
    for (const key of ["command", "cmd", "description", "input"]) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
    if (Array.isArray(value)) {
      const parts = value.filter((part): part is string => typeof part === "string");
      if (parts.length > 0) return parts.join(" ");
    }
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

type CommandSource = {
  input?: unknown;
  command?: unknown;
  exitCode?: unknown;
  output?: unknown;
};

function commandText(source: CommandSource): string {
  const command = truncate(commandValue(source.input ?? source.command), COMMAND_INPUT_CHARS);
  const exit =
    typeof source.exitCode === "number" && Number.isFinite(source.exitCode)
      ? String(source.exitCode)
      : "unknown";
  const output = typeof source.output === "string" ? source.output : "";
  return [
    `Command: ${command || "(unknown)"}`,
    `Exit code: ${exit}`,
    truncateTail(output, COMMAND_OUTPUT_TAIL_CHARS),
  ].join("\n");
}

type FileChangeSource = {
  fileName?: unknown;
  path?: unknown;
  additions?: unknown;
  deletions?: unknown;
  changes?: unknown;
};

function changedPaths(source: FileChangeSource): string[] {
  if (typeof source.fileName === "string" && source.fileName.trim()) return [source.fileName];
  if (typeof source.path === "string" && source.path.trim()) return [source.path];
  if (!Array.isArray(source.changes)) return [];
  const paths: string[] = [];
  for (const change of source.changes) {
    if (change === null || typeof change !== "object" || !("path" in change)) continue;
    if (typeof change.path === "string" && change.path.trim()) paths.push(change.path);
  }
  return paths;
}

function fileChangeText(source: FileChangeSource): string {
  const paths = changedPaths(source);
  const additions =
    typeof source.additions === "number" && Number.isFinite(source.additions) ? source.additions : 0;
  const deletions =
    typeof source.deletions === "number" && Number.isFinite(source.deletions) ? source.deletions : 0;
  // Paths and line counts only: provider diff payloads may contain file bytes.
  return [
    `File change: ${paths.length > 0 ? paths.join(", ") : "(unknown)"}`,
    `+${String(additions)} -${String(deletions)}`,
  ].join("\n");
}

type ErrorSource = {
  error?: unknown;
  message?: unknown;
  text?: unknown;
  title?: unknown;
};

function errorText(source: ErrorSource): string {
  for (const value of [source.error, source.message, source.text, source.title]) {
    if (typeof value === "string" && value.trim()) return `Error: ${value}`;
  }
  return "Error: (unknown)";
}

type PlanSource = {
  markdown?: unknown;
  text?: unknown;
  title?: unknown;
};

function planText(source: PlanSource): string {
  for (const value of [source.markdown, source.text, source.title]) {
    if (typeof value === "string" && value.trim()) return truncate(value);
  }
  return "";
}

function mapPart(part: HandoffPart): { kind: string; text: string } | null {
  if (part.visibility !== undefined && part.visibility !== "visible") return null;
  switch (part.type) {
    case "text": {
      if (typeof part.text !== "string" || !part.text.trim()) return null;
      return { kind: "text", text: part.text };
    }
    case "command_execution":
      return { kind: "command_execution", text: commandText(part as CommandSource) };
    case "file_change":
      return { kind: "file_change", text: fileChangeText(part as FileChangeSource) };
    case "error":
      return { kind: "error", text: errorText(part) };
    case "proposed_plan": {
      const text = planText(part);
      return text ? { kind: "proposed_plan", text } : null;
    }
    // Reasoning, attachments/files, notifications, approvals and user-input
    // requests never enter a cross-provider handoff.
    default:
      return null;
  }
}

function nativeItemText(item: NativeOutputItem): { kind: string; role: "assistant"; text: string } | null {
  if (item.visibility !== undefined && item.visibility !== "visible") return null;
  switch (item.type) {
    case "assistant_message":
      return typeof item.text === "string" && item.text.trim()
        ? { kind: "assistant_message", role: "assistant", text: item.text }
        : null;
    case "command_execution":
      return { kind: "command_execution", role: "assistant", text: commandText(item) };
    case "file_change":
      return { kind: "file_change", role: "assistant", text: fileChangeText(item) };
    case "error":
      return { kind: "error", role: "assistant", text: errorText(item) };
    case "proposed_plan": {
      const text = planText(item);
      return text ? { kind: "proposed_plan", role: "assistant", text } : null;
    }
    default:
      // reasoning, searches, tools, todos, subagents, notifications,
      // approvals, user-input requests and compaction carry no replayable text.
      return null;
  }
}

function historicalMessage(input: {
  threadId: string;
  itemId: string;
  role: "user" | "assistant";
  kind: string;
  text: string;
  status: string;
  providerThreadId: string | null;
}): OrchestrationV2HistoricalMessage {
  return {
    role: input.role,
    text: input.text,
    threadId: input.threadId as ThreadId,
    runId: null,
    itemId: input.itemId as TurnItemId,
    providerThreadId: input.providerThreadId as ProviderThreadId | null,
    status: input.status,
    kind: input.kind,
  };
}

/**
 * Projects caller-owned chat messages and native output items into the
 * historical-message shape consumed by the handoff budget. Never reads stores.
 */
export function toHistoricalMessages(input: ToHistoricalMessagesInput): ToHistoricalMessagesResult {
  const messages: OrchestrationV2HistoricalMessage[] = [];
  const providerThreadId = input.providerThreadId ?? null;
  let omittedItems = 0;

  for (const message of input.messages) {
    const role: "user" | "assistant" | null =
      message.role === "user" ? "user" : message.role === "assistant" ? "assistant" : null;
    if (role === null) {
      omittedItems += 1;
      continue;
    }
    const texts: string[] = [];
    const tools: { kind: string; text: string }[] = [];
    for (const part of message.parts) {
      const mapped = mapPart(part);
      if (mapped === null) continue;
      if (mapped.kind === "text") texts.push(mapped.text);
      else tools.push(mapped);
    }
    if (texts.length === 0 && tools.length === 0) {
      omittedItems += 1;
      continue;
    }
    if (texts.length > 0) {
      messages.push(
        historicalMessage({
          threadId: input.threadId,
          itemId: message.id,
          role,
          kind: role === "user" ? "user_message" : "assistant_message",
          text: truncate(texts.join("\n")),
          status: "completed",
          providerThreadId,
        }),
      );
    }
    tools.forEach((tool, index) => {
      messages.push(
        historicalMessage({
          threadId: input.threadId,
          itemId: `${message.id}:${tool.kind}:${String(index)}`,
          role: "assistant",
          kind: tool.kind,
          text: truncate(tool.text),
          status: "completed",
          providerThreadId,
        }),
      );
    });
  }

  for (const output of input.nativeOutputs ?? []) {
    for (const item of output.items) {
      const mapped = nativeItemText(item);
      if (mapped === null) {
        omittedItems += 1;
        continue;
      }
      messages.push(
        historicalMessage({
          threadId: input.threadId,
          itemId: `${output.generationId}:${item.id}`,
          role: mapped.role,
          kind: mapped.kind,
          text: truncate(mapped.text),
          status: item.status,
          providerThreadId,
        }),
      );
    }
  }

  return { messages, omittedItems };
}

/**
 * Selects a budgeted projection of already-projected history. The caller owns
 * every source read; this function is pure apart from hashing.
 */
export function planContextHandoff(input: PlanContextHandoffInput): ContextHandoffPlan {
  const projected = toHistoricalMessages({
    threadId: input.threadId,
    messages: input.messages,
    ...(input.nativeOutputs === undefined ? {} : { nativeOutputs: input.nativeOutputs }),
  });
  const budget = handoffBudget({
    tokenCap: input.tokenCap ?? DEFAULT_HANDOFF_TOKEN_CAP,
    userText: input.userText,
    attachments: input.attachments ?? [],
    // The v4 caller supplies the occupancy estimate directly; no provider thread is read.
    providerThread: { contextUsage: undefined } as unknown as OrchestrationV2ProviderThread,
    nativeContextEstimate: input.nativeContextEstimate ?? 0,
    ...(input.modelContextWindow === undefined
      ? {}
      : { modelContextWindow: input.modelContextWindow }),
  });
  const coverage = [
    `Context handoff (${input.strategy}) for thread ${input.threadId}.`,
    "Historical material is available in Session history; native tool calls, reasoning and attachments are not replayed.",
  ].join("\n");
  if (budget <= 0 || historyCost([], coverage) > budget) throw new ContextHandoffTooLargeError(budget);
  const selected = selectHistory({
    messages: projected.messages,
    coverage,
    omittedItems: projected.omittedItems,
    budget,
  });
  if (historyCost(selected.messages, selected.context) > budget) {
    throw new ContextHandoffTooLargeError(budget);
  }
  const summaryText = renderHistory(selected.messages, selected.context);
  return {
    summaryText,
    selectedItemIds: selected.messages.map((message) => message.itemId),
    omittedItemIds: selected.omittedItemIds,
    omittedItems: selected.omittedItems,
    promptDigest: createHash("sha256").update(summaryText).digest("hex"),
    promptChars: summaryText.length,
    tokenBudget: budget,
  };
}
