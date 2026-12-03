import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMinimapTicks,
  messagePreview,
  minimapRole,
  previewText,
  resolveActiveTickId,
  type MinimapMessageLike,
} from "./thread-minimap-model.ts";

function message(id: string, role: string, content: MinimapMessageLike["content"]): MinimapMessageLike {
  return { id, role, content };
}

test("minimap model tolerates empty input", () => {
  assert.deepEqual(buildMinimapTicks([]), []);
  assert.equal(resolveActiveTickId([], [], 0), undefined);
  assert.equal(previewText(""), "");
  assert.equal(messagePreview(message("empty", "assistant", [])), "");
});

test("minimap roles separate user, assistant, tool-only, and other turns", () => {
  assert.equal(minimapRole(message("u", "user", [{ type: "text", text: "hi" }])), "user");
  assert.equal(minimapRole(message("a", "assistant", [{ type: "text", text: "hello" }])), "assistant");
  assert.equal(minimapRole(message("t", "assistant", [{ type: "tool-call", toolName: "read_file" }])), "tool");
  assert.equal(minimapRole(message("mix", "assistant", [
    { type: "text", text: "checking" },
    { type: "tool-call", toolName: "read_file" },
  ])), "assistant");
  assert.equal(minimapRole(message("native", "tool", [{ type: "text", text: "result" }])), "tool");
  assert.equal(minimapRole(message("system", "system", [{ type: "text", text: "rules" }])), "other");
  assert.equal(minimapRole(message("empty", "assistant", [])), "assistant");
});

test("minimap previews collapse whitespace and truncate deterministically", () => {
  assert.equal(previewText("  a \n\t b   c  "), "a b c");
  assert.equal(previewText("abcdef", 3), "abc…");
  assert.equal(previewText("abc", 3), "abc");
  assert.equal(previewText("anything", 0), "");
  assert.equal(previewText("😀😀😀", 2), "😀😀…");
  assert.equal(previewText("abcdef", -1), "");
});

test("minimap ticks keep message order, ids, roles, and previews", () => {
  const ticks = buildMinimapTicks([
    message("u1", "user", [{ type: "text", text: "  plan the\nwork " }]),
    message("a1", "assistant", [{ type: "reasoning", text: "thinking" }, { type: "text", text: "done" }]),
    message("t1", "assistant", [{ type: "tool-call", toolName: "run_command" }]),
    message("s1", "system", [{ type: "text", text: "system note" }]),
  ], 20);
  assert.deepEqual(ticks, [
    { id: "u1", role: "user", preview: "plan the work" },
    { id: "a1", role: "assistant", preview: "thinking done" },
    { id: "t1", role: "tool", preview: "run_command" },
    { id: "s1", role: "other", preview: "system note" },
  ]);
});

test("minimap active tick follows the first visible message", () => {
  const ticks = ["a", "b", "c"];
  const anchors = [
    { id: "a", top: -200, bottom: 40 },
    { id: "b", top: 40, bottom: 300 },
    { id: "c", top: 300, bottom: 500 },
  ];
  assert.equal(resolveActiveTickId(ticks, anchors, 0), "a");
  assert.equal(resolveActiveTickId(ticks, anchors, 80), "b");
  assert.equal(resolveActiveTickId(ticks, anchors, 310), "c");
  // Scrolled past the final message: keep the last tick rather than inventing one.
  assert.equal(resolveActiveTickId(ticks, anchors, 900), "c");
  // Anchors outside the tick set (e.g. an unmounted prior turn) are ignored.
  assert.equal(resolveActiveTickId(ticks, [{ id: "stale", top: 0, bottom: 200 }, ...anchors], 0), "a");
  assert.equal(resolveActiveTickId([], anchors, 50), undefined);
});
