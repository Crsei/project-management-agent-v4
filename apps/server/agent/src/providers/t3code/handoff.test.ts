import assert from "node:assert/strict";
import { test } from "node:test";
import type { NativeOutputItem } from "@agent-workspace/contracts/output";
import {
  ContextHandoffTooLargeError,
  planContextHandoff,
  toHistoricalMessages,
  type HandoffMessage,
} from "./handoff.ts";

const textMessage = (id: string, role: "user" | "assistant", text: string): HandoffMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
});

const nativeItem = (
  id: string,
  type: NativeOutputItem["type"],
  extra: Partial<NativeOutputItem> = {},
): NativeOutputItem => ({ id, type, status: "completed", ...extra });

test("budget selection keeps the latest user and assistant and records omitted ids", () => {
  const messages: HandoffMessage[] = [];
  for (let index = 0; index < 8; index += 1) {
    messages.push(textMessage(`old-${String(index)}`, index % 2 === 0 ? "user" : "assistant", "old ".repeat(1_250)));
  }
  messages.push(textMessage("latest-user", "user", "latest user question"));
  messages.push(textMessage("latest-assistant", "assistant", "latest assistant answer"));

  const plan = planContextHandoff({
    threadId: "thread-1",
    strategy: "full_thread_summary",
    userText: "continue",
    messages,
    tokenCap: 4_000,
  });
  const selected = new Set(plan.selectedItemIds);
  assert.ok(selected.has("latest-user"));
  assert.ok(selected.has("latest-assistant"));
  assert.ok(!selected.has("old-0"));
  assert.ok(plan.omittedItemIds.includes("old-0"));
  assert.equal(plan.omittedItems, 8);
  assert.match(plan.summaryText, /Session history/);
  assert.match(plan.summaryText, /not replayed/);
  assert.doesNotMatch(plan.summaryText, /t3_thread_read/);
  assert.equal(plan.promptDigest.length, 64);
  assert.equal(plan.promptChars, plan.summaryText.length);
  assert.equal(plan.tokenBudget, 4_000);
});

test("9k multilingual history fits an explicit larger budget without losing text", () => {
  const text = "多语言上下文🌏 ".repeat(1_400);
  const plan = planContextHandoff({
    threadId: "thread-zh",
    strategy: "delta_since_target_last_seen",
    userText: "继续",
    messages: [textMessage("zh", "user", text)],
    tokenCap: 64_000,
    modelContextWindow: 200_000,
  });
  assert.ok(plan.selectedItemIds.includes("zh"));
  assert.ok(plan.promptChars > 9_000);
  assert.ok(plan.summaryText.includes("多语言上下文"));
  assert.doesNotMatch(plan.summaryText, /t3_thread_read/);
});

test("native tool items map to bounded text without reasoning or file bytes", () => {
  const projected = toHistoricalMessages({
    threadId: "thread-1",
    providerThreadId: "provider-thread-1",
    messages: [
      {
        id: "m1",
        role: "user",
        parts: [
          { type: "text", text: "hello" },
          { type: "file", mediaType: "image/png", url: "data:image/png;base64,FILE_BYTES" },
        ],
      },
      {
        id: "m2",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "SECRET_REASONING" },
          { type: "text", text: "part one" },
          { type: "text", text: "part two" },
        ],
      },
      { id: "m3", role: "assistant", parts: [{ type: "reasoning", text: "only reasoning" }] },
    ],
    nativeOutputs: [
      {
        generationId: "gen-1",
        items: [
          nativeItem("cmd", "command_execution", {
            input: "pnpm test",
            exitCode: 0,
            output: `${"x".repeat(5_000)}TAIL`,
          }),
          nativeItem("file", "file_change", {
            fileName: "src/a.ts",
            additions: 3,
            deletions: 1,
            diff: "SECRET_FILE_BYTES",
          }),
          nativeItem("err", "error", { error: "boom" }),
          nativeItem("plan", "proposed_plan", { text: "1. do it" }),
          nativeItem("think", "reasoning", { text: "SECRET_REASONING" }),
          nativeItem("note", "notification", { text: "notify" }),
          nativeItem("approve", "approval_request", {}),
          nativeItem("hidden", "assistant_message", {
            visibility: "redacted",
            text: "SECRET_REDACTED",
          }),
        ],
      },
    ],
  });

  const serialized = JSON.stringify(projected.messages);
  assert.doesNotMatch(serialized, /SECRET_REASONING|SECRET_FILE_BYTES|SECRET_REDACTED|FILE_BYTES|notify/);
  assert.equal(projected.omittedItems, 5);

  const command = projected.messages.find((message) => message.kind === "command_execution");
  assert.ok(command);
  assert.match(command.text, /^Command: pnpm test\nExit code: 0\n/);
  assert.match(command.text, /\[truncated 1004 chars\]/);
  assert.ok(command.text.endsWith("TAIL"));
  assert.equal(command.role, "assistant");
  assert.equal(command.providerThreadId, "provider-thread-1");
  assert.equal(command.runId, null);

  const file = projected.messages.find((message) => message.kind === "file_change");
  assert.ok(file);
  assert.match(file.text, /File change: src\/a\.ts/);
  assert.match(file.text, /\+3 -1/);

  const error = projected.messages.find((message) => message.kind === "error");
  assert.ok(error);
  assert.equal(error.text, "Error: boom");

  const plan = projected.messages.find((message) => message.kind === "proposed_plan");
  assert.ok(plan);
  assert.equal(plan.text, "1. do it");

  const assistant = projected.messages.find((message) => message.itemId === "m2");
  assert.ok(assistant);
  assert.equal(assistant.text, "part one\npart two");
  assert.equal(projected.messages.find((message) => message.itemId === "m3"), undefined);
});

test("an oversized native context fails with a typed handoff error", () => {
  assert.throws(
    () =>
      planContextHandoff({
        threadId: "thread-1",
        strategy: "full_thread_summary",
        userText: "continue",
        messages: [],
        nativeContextEstimate: 200_000,
      }),
    (error: unknown) => error instanceof ContextHandoffTooLargeError && error.tokenBudget === 0,
  );
});
