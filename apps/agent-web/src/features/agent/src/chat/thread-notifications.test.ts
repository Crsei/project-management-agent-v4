import assert from "node:assert/strict";
import test from "node:test";
import type { RemoteThread } from "@agent-workspace/contracts/chat";
import {
  classifyThreadTransition,
  createThreadNotificationDeduper,
  shouldSuppressThreadNotification,
  threadActivitySnapshot,
  type ThreadActivitySnapshot,
  type ThreadActivityStatus,
} from "./thread-notifications.ts";

const snapshot = (status: ThreadActivityStatus, generationId = "gen-1", remoteId = "thread-1"): ThreadActivitySnapshot => ({ remoteId, status, generationId });

test("a thread's first sighting is a silent seed", () => {
  assert.equal(classifyThreadTransition(undefined, snapshot("idle")), undefined);
  assert.equal(classifyThreadTransition(undefined, snapshot("failed")), undefined);
  assert.equal(classifyThreadTransition(undefined, snapshot("waiting_input")), undefined);
});

test("completion is an active generation settling back to idle", () => {
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("idle"))?.kind, "completed");
  assert.equal(classifyThreadTransition(snapshot("queued"), snapshot("idle"))?.kind, "completed");
  // Idle from an interaction wait is not proven completion.
  assert.equal(classifyThreadTransition(snapshot("waiting_input"), snapshot("idle")), undefined);
  assert.equal(classifyThreadTransition(snapshot("idle"), snapshot("idle")), undefined);
});

test("terminal and interaction states classify exactly once per change", () => {
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("failed"))?.kind, "failed");
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("cancelled"))?.kind, "cancelled");
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("interrupted"))?.kind, "interrupted");
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("waiting_input"))?.kind, "waiting_input");
  assert.equal(classifyThreadTransition(snapshot("running"), snapshot("waiting_approval"))?.kind, "waiting_approval");
  assert.equal(classifyThreadTransition(snapshot("failed"), snapshot("failed")), undefined);
  assert.equal(classifyThreadTransition(snapshot("waiting_input"), snapshot("waiting_input")), undefined);
});

test("starting or continuing work is not a notification", () => {
  assert.equal(classifyThreadTransition(snapshot("idle"), snapshot("running")), undefined);
  assert.equal(classifyThreadTransition(snapshot("queued"), snapshot("running")), undefined);
  assert.equal(classifyThreadTransition(snapshot("waiting_input"), snapshot("running")), undefined);
  assert.equal(classifyThreadTransition(snapshot("waiting_approval"), snapshot("queued")), undefined);
});

test("dedupe is keyed by thread, generation and outcome", () => {
  const deduper = createThreadNotificationDeduper();
  const first = classifyThreadTransition(snapshot("running", "gen-1"), snapshot("idle", "gen-1"));
  assert.ok(first);
  assert.equal(deduper.accept(first), true);
  assert.equal(deduper.accept({ ...first }), false);

  const sameGenerationFailure = classifyThreadTransition(snapshot("running", "gen-1"), snapshot("failed", "gen-1"));
  assert.ok(sameGenerationFailure);
  assert.equal(deduper.accept(sameGenerationFailure), true, "a different outcome is a different notification");

  const nextGeneration = classifyThreadTransition(snapshot("running", "gen-2"), snapshot("idle", "gen-2"));
  assert.ok(nextGeneration);
  assert.equal(deduper.accept(nextGeneration), true, "a new generation may notify again");

  const otherThread = classifyThreadTransition(snapshot("running", "gen-1", "thread-2"), snapshot("idle", "gen-1", "thread-2"));
  assert.ok(otherThread);
  assert.equal(deduper.accept(otherThread), true);
});

test("dedupe falls back to the current generation when the server omits it", () => {
  const deduper = createThreadNotificationDeduper();
  const signal = classifyThreadTransition(snapshot("running", ""), snapshot("idle", ""));
  assert.ok(signal);
  assert.equal(signal.dedupeKey, "thread-1:current:completed");
  assert.equal(deduper.accept(signal), true);
  assert.equal(deduper.accept(signal), false);
});

test("dedupe is bounded so long sessions cannot grow it forever", () => {
  const deduper = createThreadNotificationDeduper(2);
  const a = classifyThreadTransition(snapshot("running", "a"), snapshot("idle", "a"));
  const b = classifyThreadTransition(snapshot("running", "b"), snapshot("idle", "b"));
  const c = classifyThreadTransition(snapshot("running", "c"), snapshot("idle", "c"));
  assert.ok(a && b && c);
  assert.equal(deduper.accept(a), true);
  assert.equal(deduper.accept(b), true);
  assert.equal(deduper.accept(c), true);
  assert.equal(deduper.accept(a), true, "the oldest key was evicted");
});

test("only the active thread in a visible, focused document is suppressed", () => {
  const base = { remoteId: "thread-1", documentVisible: true, documentFocused: true };
  assert.equal(shouldSuppressThreadNotification({ ...base, activeThreadId: "thread-1" }), true);
  assert.equal(shouldSuppressThreadNotification({ ...base, activeThreadId: "thread-2" }), false);
  assert.equal(shouldSuppressThreadNotification({ ...base, activeThreadId: undefined }), false);
  assert.equal(shouldSuppressThreadNotification({ ...base, activeThreadId: "thread-1", documentVisible: false }), false);
  assert.equal(shouldSuppressThreadNotification({ ...base, activeThreadId: "thread-1", documentFocused: false }), false);
});

test("the snapshot uses the server-derived sidebar activity", () => {
  const thread = {
    remoteId: "thread-9",
    sidebar: { activity: { status: "waiting_approval", generationId: "gen-9" } },
  } as unknown as RemoteThread;
  assert.deepEqual(threadActivitySnapshot(thread), { remoteId: "thread-9", status: "waiting_approval", generationId: "gen-9" });
});
