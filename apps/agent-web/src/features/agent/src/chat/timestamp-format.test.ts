import assert from "node:assert/strict";
import test from "node:test";
import { formatChatTimestamp, isChatTimestampFormat } from "./timestamp-format.ts";

const localAfternoon = new Date(2026, 10, 18, 15, 30, 0, 0);

test("missing or invalid timestamps never invent a date", () => {
  for (const value of [undefined, null, "", "not-a-date", Number.NaN, new Date("invalid")] as const) {
    assert.equal(formatChatTimestamp(value), undefined);
  }
});

test("locale mode follows the runtime locale and default hour cycle", () => {
  const expected = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(localAfternoon);
  assert.equal(formatChatTimestamp(localAfternoon, "locale", "en-US"), expected);
  // Date instances and ISO strings resolve to the same instant.
  assert.equal(
    formatChatTimestamp(localAfternoon.toISOString(), "locale", "en-US"),
    formatChatTimestamp(localAfternoon, "locale", "en-US"),
  );
});

test("12-hour mode forces a 12-hour clock", () => {
  const formatted = formatChatTimestamp(localAfternoon, "12-hour", "en-US");
  assert.ok(formatted);
  assert.match(formatted, /3:30\s?PM/u);
});

test("24-hour mode forces a 24-hour clock", () => {
  const formatted = formatChatTimestamp(localAfternoon, "24-hour", "en-US");
  assert.ok(formatted);
  assert.match(formatted, /15:30/u);
});

test("format guard only accepts known formats", () => {
  assert.equal(isChatTimestampFormat("locale"), true);
  assert.equal(isChatTimestampFormat("12-hour"), true);
  assert.equal(isChatTimestampFormat("24-hour"), true);
  assert.equal(isChatTimestampFormat("h12"), false);
  assert.equal(isChatTimestampFormat(undefined), false);
});
