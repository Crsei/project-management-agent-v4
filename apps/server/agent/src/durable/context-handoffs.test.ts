import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildChatContextHandoff,
  chatContextHandoffSchema,
  CHAT_CONTEXT_HANDOFFS,
  getChatContextHandoff,
  listChatContextHandoffsByThread,
  readChatContextHandoffContent,
  removeChatContextHandoffsByThread,
  saveChatContextHandoff,
  updateChatContextHandoffDelivery,
  type BuildChatContextHandoffInput,
} from "./context-handoffs.ts";
import { closeStore, readRecord, writeRecord } from "./store.ts";

let directory: string;
const previousDirectory = process.env.AGENT_WORKSPACE_DATA_DIR;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "t3-context-handoff-"));
  process.env.AGENT_WORKSPACE_DATA_DIR = directory;
});

afterEach(async () => {
  closeStore();
  await rm(directory, { recursive: true, force: true });
  if (previousDirectory === undefined) delete process.env.AGENT_WORKSPACE_DATA_DIR;
  else process.env.AGENT_WORKSPACE_DATA_DIR = previousDirectory;
});

const seed = (): void => {
  writeRecord("chat:threads", "thread-1", { remoteId: "thread-1" });
  writeRecord("chat:generations", "gen-1", { threadId: "thread-1", status: "running" });
  writeRecord("chat:threads", "thread-2", { remoteId: "thread-2" });
  writeRecord("chat:generations", "gen-2", { threadId: "thread-2", status: "running" });
};

const handoffInput = (
  overrides: Partial<BuildChatContextHandoffInput> = {},
): BuildChatContextHandoffInput => ({
  id: "handoff-1",
  threadId: "thread-1",
  targetGenerationId: "gen-1",
  strategy: "full_thread_summary",
  fromProviderInstanceId: "provider-a",
  toProviderInstanceId: "provider-b",
  coveredGenerationIds: ["gen-0"],
  coveredMessageIds: ["m1"],
  userText: "continue",
  messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hello handoff" }] }],
  now: "2026-11-24T00:00:00.000Z",
  ...overrides,
});

const throwsCode = (code: string) => (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === code;

test("save/read is idempotent and keeps summary text out of public projections", () => {
  seed();
  const handoff = buildChatContextHandoff(handoffInput());
  const first = saveChatContextHandoff(handoff);
  const second = saveChatContextHandoff(handoff);
  assert.deepEqual(second, first);
  assert.equal(first.createdAt, "2026-11-24T00:00:00.000Z");
  assert.equal("summaryText" in first, false);

  const stored = readRecord<Record<string, unknown>>(CHAT_CONTEXT_HANDOFFS, "gen-1");
  assert.ok(stored);
  assert.ok(chatContextHandoffSchema.safeParse(stored).success);
  assert.match(String(stored.summaryText), /hello handoff/);
  assert.equal(readChatContextHandoffContent("gen-1")?.summaryText, stored.summaryText);
  assert.deepEqual(listChatContextHandoffsByThread("thread-1"), [first]);

  saveChatContextHandoff({ ...handoff, createdAt: "2027-01-01T00:00:00.000Z" });
  assert.equal(getChatContextHandoff("gen-1")?.createdAt, "2026-11-24T00:00:00.000Z");
});

test("delivery updates and thread removal operate on the generation key", () => {
  seed();
  saveChatContextHandoff(buildChatContextHandoff(handoffInput()));
  const updated = updateChatContextHandoffDelivery("gen-1", {
    status: "injected",
    nativeSessionId: "native-1",
    at: "2026-11-24T00:01:00.000Z",
  });
  assert.equal(updated.delivery.status, "injected");
  assert.equal(getChatContextHandoff("gen-1")?.delivery.nativeSessionId, "native-1");

  assert.throws(
    () => updateChatContextHandoffDelivery("missing", { status: "failed" }),
    throwsCode("context_handoff_not_found"),
  );
  assert.equal(removeChatContextHandoffsByThread("thread-1"), 1);
  assert.equal(getChatContextHandoff("gen-1"), null);
  assert.equal(removeChatContextHandoffsByThread("thread-1"), 0);
});

test("reads reject orphaned, mismatched and malformed records", () => {
  seed();
  const base = buildChatContextHandoff(handoffInput());

  writeRecord(CHAT_CONTEXT_HANDOFFS, "gen-missing", {
    ...base,
    id: "handoff-missing",
    targetGenerationId: "gen-missing",
  });
  assert.throws(
    () => getChatContextHandoff("gen-missing"),
    throwsCode("context_handoff_invalid_generation"),
  );

  writeRecord(CHAT_CONTEXT_HANDOFFS, "gen-2", { ...base, targetGenerationId: "gen-2" });
  assert.throws(
    () => getChatContextHandoff("gen-2"),
    throwsCode("context_handoff_thread_mismatch"),
  );

  writeRecord(CHAT_CONTEXT_HANDOFFS, "gen-1", { ...base, version: 2 });
  assert.throws(
    () => getChatContextHandoff("gen-1"),
    throwsCode("context_handoff_invalid_record"),
  );

  writeRecord(CHAT_CONTEXT_HANDOFFS, "gen-orphan-thread", {
    ...base,
    id: "handoff-orphan-thread",
    threadId: "thread-missing",
    targetGenerationId: "gen-orphan-thread",
  });
  assert.throws(
    () => getChatContextHandoff("gen-orphan-thread"),
    throwsCode("context_handoff_invalid_thread"),
  );
});
