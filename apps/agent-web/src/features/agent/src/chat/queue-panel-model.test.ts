import assert from "node:assert/strict";
import { test } from "node:test";
import { queueErrorText, queuePanelMode } from "./queue-panel-model.ts";

test("an empty queue never renders a panel, even after a failed background read", () => {
  assert.equal(queuePanelMode({ rows: 0, syncFailed: true }), "hidden");
  assert.equal(queuePanelMode({ rows: 0, syncFailed: false }), "hidden");
});

test("queued rows stay visible when sync fails, without the explanatory copy", () => {
  assert.equal(queuePanelMode({ rows: 1, syncFailed: true }), "compact");
  assert.equal(queuePanelMode({ rows: 1, syncFailed: false }), "full");
});

test("internal transport codes become a readable fallback instead of raw text", () => {
  const fallback = "操作未完成；请刷新后核对队列。";
  for (const code of ["upstream_unavailable", "not_found", "queue_conflict", "database_unavailable", "Failed to fetch"])
    assert.equal(queueErrorText(code, fallback), fallback);
  assert.equal(queueErrorText(undefined, fallback), undefined);
});

test("server messages that are meant for users are preserved", () => {
  assert.equal(queueErrorText("找不到会话。", "fallback"), "找不到会话。");
  assert.equal(queueErrorText("队列已更改，请刷新。", "fallback"), "队列已更改，请刷新。");
  assert.equal(queueErrorText("HTTPS 证书无效", "fallback"), "HTTPS 证书无效");
});
