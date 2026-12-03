import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativeSessionRef } from "@agent-workspace/contracts/provider";
import { executionEnvironmentDigest, planChatContext, systemPromptDigest, type ChatContextPlanInput, type ProviderBindingPlanInput } from "./chat-context-plan.ts";

const nativeSession: NativeSessionRef = {
  providerInstanceId: "provider-a",
  driver: "codex",
  sessionId: "native-a",
  modelId: "model-a",
  cwd: "/work",
  instanceRevision: 2,
};

const binding = (overrides: Partial<ProviderBindingPlanInput> = {}): ProviderBindingPlanInput => ({
  status: "ready",
  providerInstanceId: "provider-a",
  driver: "codex",
  instanceRevision: 2,
  cwd: "/work",
  nativeSession,
  boundaryMessageId: "m2",
  boundaryGenerationId: "g2",
  systemPromptDigest: systemPromptDigest("instructions"),
  environmentDigest: "environment",
  ...overrides,
});

const input = (overrides: Partial<ChatContextPlanInput> = {}): ChatContextPlanInput => ({
  binding: binding(),
  runtime: {
    providerInstanceId: "provider-a",
    instanceRevision: 2,
    driver: "codex",
    modelId: "model-a",
    capabilities: { nativeResume: true, modelTransition: "portable" },
  },
  currentSystemPromptDigest: systemPromptDigest("instructions"),
  currentEnvironmentDigest: "environment",
  currentCwd: "/work",
  branchMessageIds: ["m1", "m2", "m3"],
  ...overrides,
});

test("resumes the target Provider and marks unread history as delta", () => {
  const plan = planChatContext(input());
  assert.equal(plan.mode, "native");
  if (plan.mode !== "native") return;
  assert.equal(plan.session.resume.sessionId, "native-a");
  assert.equal(plan.boundaryMessageId, "m2");
  assert.equal(plan.delta, true);
});

test("a missing binding requires a full handoff", () => {
  const plan = planChatContext(input({ binding: undefined }));
  assert.equal(plan.mode, "handoff");
  if (plan.mode !== "handoff") return;
  assert.equal(plan.strategy, "full_thread_summary");
});

test("error/closed bindings never resume", () => {
  for (const status of ["error", "closed"] as const) {
    const plan = planChatContext(input({ binding: binding({ status }) }));
    assert.equal(plan.mode, "handoff");
    if (plan.mode !== "handoff") continue;
    assert.equal(plan.strategy, "full_thread_summary");
  }
});

test("identity, revision, system prompt and environment changes force a full handoff", () => {
  const cases: ChatContextPlanInput[] = [
    input({ runtime: { ...input().runtime, providerInstanceId: "provider-b" } }),
    input({ runtime: { ...input().runtime, instanceRevision: 3 } }),
    input({ currentSystemPromptDigest: systemPromptDigest("different") }),
    input({ currentEnvironmentDigest: "different" }),
    input({ currentCwd: "/elsewhere" }),
  ];
  for (const value of cases) {
    const plan = planChatContext(value);
    assert.equal(plan.mode, "handoff");
    if (plan.mode !== "handoff") continue;
    assert.equal(plan.strategy, "full_thread_summary");
  }
});

test("a missing boundary or unsupported resume forces a full handoff", () => {
  assert.equal(planChatContext(input({ branchMessageIds: ["m1", "m3"] })).mode, "handoff");
  assert.equal(planChatContext(input({ runtime: { ...input().runtime, capabilities: { nativeResume: false, modelTransition: "portable" } } })).mode, "handoff");
});

test("a portable model transition forces a full handoff; native allows resume", () => {
  const portable = planChatContext(input({ runtime: { ...input().runtime, modelId: "model-b" } }));
  assert.equal(portable.mode, "handoff");
  const native = planChatContext(input({
    runtime: { ...input().runtime, modelId: "model-b", capabilities: { nativeResume: true, modelTransition: "native" } },
  }));
  assert.equal(native.mode, "native");
});

test("the latest input with the boundary at the head is not a delta", () => {
  const plan = planChatContext(input({ branchMessageIds: ["m2"] }));
  assert.equal(plan.mode, "native");
  if (plan.mode !== "native") return;
  assert.equal(plan.delta, false);
});

test("environment digest is stable across object key order and changes with identity", () => {
  const left = {
    version: 2 as const, hostId: "local" as const, agentWorkspaceId: null, agentWorkspaceName: null,
    agentWorkspaceRevision: null, sourcePath: null, executionPath: null, worktree: null, frozen: true,
  };
  const right = {
    frozen: true, worktree: null, executionPath: null, sourcePath: null, agentWorkspaceRevision: null,
    agentWorkspaceName: null, agentWorkspaceId: null, hostId: "local" as const, version: 2 as const,
  };
  assert.equal(executionEnvironmentDigest(left), executionEnvironmentDigest(right));
  assert.notEqual(executionEnvironmentDigest(left), executionEnvironmentDigest({ ...left, frozen: false }));
});
