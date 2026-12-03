import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NativeSessionRef } from "@agent-workspace/contracts/provider";
import { agentWorkspaceEnvironment } from "./execution.testkit.ts";
import { inventoryPersistence } from "./persistence-schema.ts";
import { PROVIDER_BINDINGS, getProviderBinding, listProviderBindings, markProviderBindingError, providerBindingKey, publicProviderBindingSummary, removeThreadProviderBindings, seedProviderBindingFromThread, upsertProviderBinding } from "./provider-bindings.ts";
import { closeStore, getDatabase, readRecord, writeRecord } from "./store.ts";
import { ensureThread, getThread, setThreadNativeSession, updateThread } from "./threads.ts";

let directory: string;
const previousDirectory = process.env.AGENT_WORKSPACE_DATA_DIR;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "provider-bindings-")); process.env.AGENT_WORKSPACE_DATA_DIR = directory; });
afterEach(async () => { closeStore(); await rm(directory, { recursive: true, force: true });
  if (previousDirectory === undefined) delete process.env.AGENT_WORKSPACE_DATA_DIR; else process.env.AGENT_WORKSPACE_DATA_DIR = previousDirectory; });

const now = "2026-11-01T00:00:00.000Z";
function nativeRef(providerInstanceId = "provider-a", sessionId = "native-a"): NativeSessionRef {
  return { providerInstanceId, driver: "codex", sessionId, instanceRevision: 2, cwd: "/work", modelId: "model-a" };
}
function setupThread(id = "thread-a", sessionId = "native-a", generationId = "gen-a", messageId = "assistant-a") {
  ensureThread(id);
  updateThread(id, { settings: { providerInstanceId: "provider-a", model: "model-a", systemPrompt: "system instructions", temperature: 0 } });
  setThreadNativeSession(id, nativeRef("provider-a", sessionId), messageId, "system instructions", agentWorkspaceEnvironment("/work", true));
  writeRecord("chat:generations", generationId, { id: generationId, threadId: id, messageId, status: "completed", createdAt: now,
    seq: 1, request: { messages: [] }, providerInstanceId: "provider-a", providerInstanceRevision: 2, modelId: "model-a", temperature: 0 });
  return getThread(id)!;
}

test("seeds a keyed binding from frozen thread identities and publishes a content-free summary", () => {
  const thread = setupThread();
  const seeded = seedProviderBindingFromThread(thread);
  assert.ok(seeded);
  assert.equal(providerBindingKey("thread-a", "provider-a"), JSON.stringify(["thread-a", "provider-a"]));
  assert.deepEqual(readRecord(PROVIDER_BINDINGS, providerBindingKey("thread-a", "provider-a")), seeded);
  assert.deepEqual(getProviderBinding("thread-a", "provider-a"), seeded);
  assert.equal(seeded.boundaryMessageId, "assistant-a");
  assert.equal(seeded.boundaryGenerationId, "gen-a");
  assert.equal(seeded.status, "ready");
  assert.deepEqual(seeded.nativeSession, nativeRef());
  assert.equal(seeded.environmentDigest.length, 64);
  assert.equal(seeded.systemPromptDigest.length, 64);

  const summary = publicProviderBindingSummary(seeded);
  assert.deepEqual(Object.keys(summary).sort(), ["driver", "instanceRevision", "lastGenerationId", "lastUsedAt", "model", "providerInstanceId", "status"]);
  assert.deepEqual(summary, { providerInstanceId: "provider-a", model: "model-a", driver: "codex", instanceRevision: 2,
    status: "ready", lastGenerationId: "gen-a", lastUsedAt: seeded.updatedAt });
  assert.equal(JSON.stringify(summary).includes("native-a"), false);
  assert.equal(JSON.stringify(summary).includes("/work"), false);

  assert.deepEqual(inventoryPersistence(getDatabase()).blockers, []);

  // A message with no owning generation cannot be attributed and is never guessed.
  const unmatched = setupThread("thread-b", "native-b", "gen-b", "assistant-b");
  setThreadNativeSession("thread-b", nativeRef("provider-a", "native-b"), "unknown-message", "", agentWorkspaceEnvironment("/work", true));
  assert.equal(seedProviderBindingFromThread(getThread("thread-b")!), undefined);
  assert.deepEqual(listProviderBindings("thread-b"), []);
  assert.equal(unmatched.remoteId, "thread-b");
});

test("upsert, list, markError and removeThread keep capability state consistent", () => {
  setupThread();
  const first = upsertProviderBinding({ threadId: "thread-a", providerInstanceId: "provider-a", driver: "codex", instanceRevision: 2,
    cwd: "/work", nativeSession: nativeRef(), boundaryMessageId: "assistant-a", boundaryGenerationId: "gen-a",
    systemPromptDigest: "prompt", environmentDigest: "environment", status: "ready", updatedAt: "2026-11-01T00:00:00.000Z" });
  const second = upsertProviderBinding({ threadId: "thread-a", providerInstanceId: "provider-b", driver: "codex", instanceRevision: 2,
    cwd: "/work", nativeSession: nativeRef("provider-b", "native-b"), boundaryMessageId: "assistant-a", boundaryGenerationId: "gen-a",
    systemPromptDigest: "prompt", environmentDigest: "environment", status: "ready", updatedAt: "2026-11-02T00:00:00.000Z" });
  assert.equal(second.providerInstanceId, "provider-b");

  assert.deepEqual(listProviderBindings("thread-a").map((binding) => binding.providerInstanceId), ["provider-b", "provider-a"]);
  assert.deepEqual(listProviderBindings().map((binding) => binding.providerInstanceId), ["provider-b", "provider-a"]);
  assert.deepEqual(listProviderBindings("thread-missing"), []);

  const failed = markProviderBindingError("thread-a", "provider-a", "native session failed");
  assert.ok(failed);
  assert.equal(failed.status, "error");
  assert.equal(failed.lastError, "native session failed");
  assert.equal(getProviderBinding("thread-a", "provider-a")?.status, "error");
  assert.equal(markProviderBindingError("thread-a", "missing-provider", "ignored"), undefined);

  assert.throws(() => upsertProviderBinding({ ...first, nativeSession: { ...first.nativeSession, instanceRevision: 3 } }),
    /native session identity/);
  assert.throws(() => upsertProviderBinding({ ...first, boundaryGenerationId: "gen-missing" }), /boundary generation/);
  assert.throws(() => upsertProviderBinding({ ...first, threadId: "thread-missing" }), /owner thread/);

  removeThreadProviderBindings("thread-a");
  assert.deepEqual(listProviderBindings("thread-a"), []);
  assert.equal(getProviderBinding("thread-a", "provider-b"), undefined);
  assert.ok(second);
});

test("malformed stored bindings are ignored instead of blocking reads", () => {
  setupThread();
  writeRecord(PROVIDER_BINDINGS, providerBindingKey("thread-a", "provider-a"), { version: 1 });
  writeRecord(PROVIDER_BINDINGS, "malformed-key", { version: 1 });
  assert.deepEqual(listProviderBindings(), []);
  assert.equal(getProviderBinding("thread-a", "provider-a"), undefined);
});
