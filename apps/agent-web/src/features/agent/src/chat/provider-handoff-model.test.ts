import assert from "node:assert/strict";
import test from "node:test";
import type { ContextHandoffSummary, ProviderBindingSummary } from "@agent-workspace/contracts/chat";
import {
  contextHandoffLabel,
  contextHandoffWarning,
  findProviderBinding,
  providerSwitchHint,
  readContextHandoff,
} from "./provider-handoff-model.ts";

const binding = (overrides: Partial<ProviderBindingSummary> = {}): ProviderBindingSummary => ({
  providerInstanceId: "provider-a",
  model: "model-a",
  driver: "driver-a",
  instanceRevision: 1,
  status: "ready",
  ...overrides,
});

const handoff = (overrides: Partial<ContextHandoffSummary> = {}): ContextHandoffSummary => ({
  id: "handoff-1",
  strategy: "delta_since_target_last_seen",
  fromProviderInstanceId: "provider-a",
  toProviderInstanceId: "provider-b",
  coveredGenerationCount: 3,
  omittedItems: 0,
  ...overrides,
});

const text = (value: { zh: string; en: string }) => `${value.zh} ${value.en}`;

test("findProviderBinding returns only the matching provider instance", () => {
  const bindings = [binding(), binding({ providerInstanceId: "provider-b", status: "error" })];
  assert.equal(findProviderBinding(bindings, "provider-b")?.status, "error");
  assert.equal(findProviderBinding(bindings, "provider-c"), undefined);
  assert.equal(findProviderBinding(undefined, "provider-a"), undefined);
  assert.equal(findProviderBinding([], "provider-a"), undefined);
});

test("ready binding resumes and sends only the delta it has not seen", () => {
  const hint = providerSwitchHint(binding({ lastGenerationId: "generation-9" }), "provider-a");
  assert.equal(hint.action, "resume");
  assert.equal(hint.strategy, "delta_since_target_last_seen");
  assert.equal(hint.delta, true);
});

test("ready binding without a seen generation still resumes with a full handoff", () => {
  const hint = providerSwitchHint(binding(), "provider-a");
  assert.equal(hint.action, "resume");
  assert.equal(hint.strategy, "full_thread_summary");
  assert.equal(hint.delta, false);
});

test("missing binding is the provider's first full handoff", () => {
  const hint = providerSwitchHint(undefined, "provider-a");
  assert.equal(hint.action, "first-handoff");
  assert.equal(hint.strategy, "full_thread_summary");
  assert.equal(hint.delta, false);
});

test("binding owned by another provider is treated as missing", () => {
  const hint = providerSwitchHint(binding({ lastGenerationId: "generation-9" }), "provider-b");
  assert.equal(hint.action, "first-handoff");
  assert.equal(hint.strategy, "full_thread_summary");
});

test("errored binding starts a new native thread with a full handoff", () => {
  const hint = providerSwitchHint(binding({ status: "error" }), "provider-a");
  assert.equal(hint.action, "new-native-thread");
  assert.equal(hint.strategy, "full_thread_summary");
  assert.equal(hint.delta, false);
});

test("closed binding does not claim an incremental resume", () => {
  const hint = providerSwitchHint(binding({ status: "closed", lastGenerationId: "generation-9" }), "provider-a");
  assert.equal(hint.action, "first-handoff");
  assert.equal(hint.strategy, "full_thread_summary");
});

test("handoff label includes strategy, coverage, omissions and delivery", () => {
  const label = contextHandoffLabel(handoff({ coveredGenerationCount: 4, omittedItems: 2, delivery: "injected" }));
  assert.match(label.zh, /增量交接/);
  assert.match(label.zh, /覆盖 4 轮/);
  assert.match(label.zh, /省略 2 项/);
  assert.match(label.zh, /已注入/);
  assert.match(label.en, /Delta handoff/);
  assert.match(label.en, /4 turns covered/);
  assert.match(label.en, /2 items omitted/);
  assert.match(label.en, /Injected/);
});

test("handoff label tolerates a missing delivery and a full summary", () => {
  const label = contextHandoffLabel(handoff({ strategy: "full_thread_summary", delivery: undefined }));
  assert.match(label.zh, /完整摘要/);
  assert.doesNotMatch(label.zh, /投递|待投递|已注入/);
  assert.match(label.en, /Full summary/);
});

test("warning appears only when items were omitted", () => {
  assert.equal(contextHandoffWarning(handoff({ omittedItems: 0 })), undefined);
  const warning = contextHandoffWarning(handoff({ omittedItems: 2 }));
  assert.ok(warning);
  assert.match(warning.zh, /2 项/);
  assert.match(warning.en, /2 context items/);
});

test("labels never render provider or native session identifiers", () => {
  const secret = "native-session-4f8a1c-secret";
  const label = text(contextHandoffLabel(handoff({
    id: secret,
    fromProviderInstanceId: secret,
    toProviderInstanceId: secret,
    delivery: "failed",
  })));
  const warning = text(contextHandoffWarning(handoff({ omittedItems: 1 })) ?? { zh: "", en: "" });
  const hint = text(providerSwitchHint(binding(), "provider-a").text);
  for (const rendered of [label, warning, hint]) {
    assert.doesNotMatch(rendered, /native-session-4f8a1c-secret/);
    assert.doesNotMatch(rendered, /provider-a|provider-b/);
  }
});

test("readContextHandoff accepts optional summaries and ignores legacy handoff rows", () => {
  assert.equal(readContextHandoff({ handoff: { mode: "native", reason: "model changed" } }), undefined);
  assert.equal(readContextHandoff(undefined), undefined);
  assert.equal(readContextHandoff({ handoff: { strategy: "full_thread_summary" } }), undefined);
  const summary = readContextHandoff({ contextHandoff: handoff({ delivery: "pending" }) });
  assert.equal(summary?.strategy, "delta_since_target_last_seen");
  assert.equal(summary?.delivery, "pending");
  assert.equal(readContextHandoff({ handoff: handoff() })?.coveredGenerationCount, 3);
});
