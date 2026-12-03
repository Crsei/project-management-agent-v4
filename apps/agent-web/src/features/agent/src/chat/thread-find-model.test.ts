import assert from "node:assert/strict";
import test from "node:test";
import {
  findMatchKey,
  findMatchRanges,
  findMessageMatches,
  isNearViewport,
  messageMatchCount,
  nextMatchIndex,
  resolveActiveMatch,
  selectDomMatch,
  selectViewportMessages,
} from "./thread-find-model.ts";

test("find matches are case-insensitive, literal, non-overlapping and bounded", () => {
  assert.deepEqual(findMatchRanges([], "x"), []);
  assert.deepEqual(findMatchRanges(["alpha"], "  "), []);
  assert.deepEqual(findMatchRanges(["Abc abc ABC"], "abc").map(r => [r.start, r.end]), [[0, 3], [4, 7], [8, 11]]);
  assert.deepEqual(findMatchRanges(["aaaa"], "aa").map(r => r.start), [0, 2]);
  assert.deepEqual(findMatchRanges(["a.a"], "."), [{ textIndex: 0, start: 1, end: 2 }]);
  assert.equal(findMatchRanges(["aaaa", "aaaa"], "a", 3).length, 3);
  assert.equal(findMatchRanges(["x"], "y").length, 0);
});

test("folded turns stay searchable from message state", () => {
  const messages = [
    { id: "user-1", text: "Deploy the service" },
    { id: "assistant-1", text: "Deployment finished", folded: true },
    { id: "user-2", text: "Thanks" },
  ];
  assert.deepEqual(findMessageMatches(messages, "deploy").map(m => [m.messageId, m.ordinal, m.start, m.end]), [
    ["user-1", 0, 0, 6],
    ["assistant-1", 0, 0, 6],
  ]);
});

test("message matches keep per-message ordinals and a cross-message limit", () => {
  const messages = Array.from({ length: 4 }, (_, index) => ({ id: `m${index}`, text: "aaaa" }));
  assert.deepEqual(findMessageMatches(messages, "aa").map(m => [m.messageId, m.ordinal, m.start]), [
    ["m0", 0, 0], ["m0", 1, 2],
    ["m1", 0, 0], ["m1", 1, 2],
    ["m2", 0, 0], ["m2", 1, 2],
    ["m3", 0, 0], ["m3", 1, 2],
  ]);
  assert.deepEqual(findMessageMatches(messages, "aa", 3).map(m => m.messageId), ["m0", "m0", "m1"]);
  assert.deepEqual(findMessageMatches(messages, "aa", 0), []);
  const dense = Array.from({ length: 60 }, (_, index) => ({ id: `d${index}`, text: "x".repeat(10) }));
  assert.equal(findMessageMatches(dense, "x").length, 500);
});

test("model and rendered text can disagree; DOM selection clamps honestly", () => {
  // Markdown source keeps link targets, while rendered text keeps only labels.
  const model = findMessageMatches(
    [{ id: "m", text: "see [docs](https://example.com/docs) and https://example.com/docs" }],
    "docs",
  );
  const rendered = findMessageMatches([{ id: "m", text: "see docs and https://example.com/docs" }], "docs");
  assert.equal(model.length, 3);
  assert.equal(rendered.length, 2);
  assert.equal(messageMatchCount(model, "m"), 3);
  assert.equal(messageMatchCount(model, "missing"), 0);
  assert.deepEqual(selectDomMatch(0, rendered.length, model.length), { index: 0, exact: false });
  assert.deepEqual(selectDomMatch(1, rendered.length, rendered.length), { index: 1, exact: true });
  assert.deepEqual(selectDomMatch(2, rendered.length, model.length), { index: 1, exact: false });
  assert.deepEqual(selectDomMatch(0, 0), { index: -1, exact: false });
  assert.deepEqual(selectDomMatch(-1, 2), { index: -1, exact: false });
});

test("viewport selection keeps only messages near the viewport", () => {
  const viewport = { top: 1000, bottom: 2000 };
  const items = [
    { id: "above", rect: { top: 0, bottom: 100 } },
    { id: "near-above", rect: { top: 500, bottom: 700 } },
    { id: "visible", rect: { top: 1200, bottom: 1400 } },
    { id: "near-below", rect: { top: 2300, bottom: 2400 } },
    { id: "below", rect: { top: 2400, bottom: 2500 } },
  ];
  assert.deepEqual(selectViewportMessages(items, viewport), ["near-above", "visible", "near-below"]);
  assert.deepEqual(selectViewportMessages(items, viewport, 0), ["visible"]);
  assert.equal(isNearViewport({ top: 2320, bottom: 2330 }, viewport), true);
  assert.equal(isNearViewport({ top: 2321, bottom: 2330 }, viewport), false);
});

test("find navigation wraps and keeps the active occurrence stable", () => {
  assert.equal(nextMatchIndex(-1, 0, 1), -1);
  assert.equal(nextMatchIndex(-1, 3, 1), 0);
  assert.equal(nextMatchIndex(-1, 3, -1), 2);
  assert.equal(nextMatchIndex(2, 3, 1), 0);
  assert.equal(nextMatchIndex(0, 3, -1), 2);

  const before = [
    { messageId: "a", ordinal: 0, start: 0, end: 1 },
    { messageId: "b", ordinal: 0, start: 0, end: 1 },
  ];
  const key = findMatchKey(before[1]!);
  assert.equal(resolveActiveMatch(before, key), 1);
  const after = [{ messageId: "x", ordinal: 0, start: 0, end: 1 }, ...before];
  assert.equal(resolveActiveMatch(after, key), 2);
  assert.equal(resolveActiveMatch(after, "missing"), 0);
  assert.equal(resolveActiveMatch([], key), -1);
});
