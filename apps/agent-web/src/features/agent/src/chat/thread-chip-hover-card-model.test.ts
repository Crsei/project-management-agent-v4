import assert from "node:assert/strict";
import test from "node:test";
import {
  formatThreadUpdatedAt,
  threadChipCardDetails,
  threadChipCardRows,
  truncateThreadPreview,
} from "./thread-chip-hover-card-model.ts";

const en = (_zh: string, value: string) => value;

test("thread preview is bounded by characters and reports truncation", () => {
  assert.deepEqual(truncateThreadPreview("short"), { text: "short", truncated: false });
  assert.deepEqual(truncateThreadPreview("abcdefgh", 4), { text: "abcd…", truncated: true });
  assert.deepEqual(truncateThreadPreview("", 4), { text: "", truncated: false });
  assert.deepEqual(truncateThreadPreview("abc", 0), { text: "", truncated: true });
});

test("thread preview counts code points so emoji are never split", () => {
  assert.deepEqual(truncateThreadPreview("a😀b", 2), { text: "a😀…", truncated: true });
});

test("card rows only contain values the thread actually reports", () => {
  assert.deepEqual(threadChipCardRows({}, en), []);
  assert.deepEqual(threadChipCardRows({
    executionEnvironment: { agentWorkspaceName: null, executionPath: null },
    settings: { providerInstanceId: "", model: "  " },
    updatedAt: "not-a-date",
    messageCount: null,
  }, en), []);
  const rows = threadChipCardRows({
    executionEnvironment: { agentWorkspaceName: " Project Alpha ", executionPath: "/srv/work/alpha" },
    settings: { providerInstanceId: "provider-1", model: "gpt-5" },
    updatedAt: "2026-11-18T12:00:00.000Z",
    messageCount: 12,
  }, en);
  assert.deepEqual(rows.map(row => [row.key, row.value, row.mono]), [
    ["scope", "Project Alpha", false],
    ["path", "/srv/work/alpha", true],
    ["provider", "provider-1", true],
    ["model", "gpt-5", true],
    ["updated", formatThreadUpdatedAt("2026-11-18T12:00:00.000Z"), false],
    ["messages", "12", false],
  ]);
});

test("unavailable and loading states never fabricate rows", () => {
  assert.deepEqual(threadChipCardDetails(undefined, "loading", en).rows, []);
  assert.match(threadChipCardDetails(undefined, "loading", en).status ?? "", /Loading/);
  assert.deepEqual(threadChipCardDetails(undefined, "unavailable", en).rows, []);
  assert.match(threadChipCardDetails(undefined, "unavailable", en).status ?? "", /unavailable/);
  assert.match(threadChipCardDetails(undefined, "ready", en).status ?? "", /unavailable/);
});

test("invalid timestamps are omitted rather than rendered as a fabricated date", () => {
  assert.equal(formatThreadUpdatedAt(undefined), undefined);
  assert.equal(formatThreadUpdatedAt("  "), undefined);
  assert.equal(formatThreadUpdatedAt("not-a-date"), undefined);
  assert.ok(formatThreadUpdatedAt("2026-11-18T12:00:00.000Z"));
});
