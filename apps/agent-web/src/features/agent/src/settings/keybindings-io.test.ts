import assert from "node:assert/strict";
import test from "node:test";
import {
  KEYBINDINGS_FILE_VERSION,
  buildKeybindingsFile,
  parseKeybindingsFile,
  parseKeybindingsText,
  serializeKeybindingsFile,
} from "./keybindings-io.ts";

test("valid overrides round-trip through export and import", () => {
  const overrides = { send: "Mod+K", newline: "Shift+Enter", steer: "Mod+Shift+Enter", togglePlan: "Alt+T" };
  const text = serializeKeybindingsFile(overrides);
  assert.deepEqual(JSON.parse(text), { version: KEYBINDINGS_FILE_VERSION, bindings: overrides });

  const parsed = parseKeybindingsText(text, "enter");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.overrides, overrides);
  assert.deepEqual(parsed.actions, ["send", "newline", "steer", "togglePlan"]);
});

test("export keeps only explicitly overridden, canonical chords", () => {
  const file = buildKeybindingsFile({ togglePlan: "shift+tab", send: "mod+enter" });
  assert.deepEqual(file, { version: 1, bindings: { send: "Mod+Enter", togglePlan: "Shift+Tab" } });
});

test("import normalizes chords and accepts an empty override set", () => {
  const parsed = parseKeybindingsFile({ version: 1, bindings: { newline: "shift + enter" } }, "enter");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.overrides, { newline: "Shift+Enter" });

  const empty = parseKeybindingsFile({ version: 1, bindings: {} }, "ctrlEnter");
  assert.equal(empty.ok, true);
  if (!empty.ok) return;
  assert.deepEqual(empty.overrides, {});
});

test("version mismatch, malformed documents and invalid JSON are rejected", () => {
  assert.deepEqual(parseKeybindingsFile({ version: 2, bindings: {} }, "enter"), { ok: false, error: { kind: "version", version: 2 } });
  assert.deepEqual(parseKeybindingsFile({ version: 1 }, "enter"), { ok: false, error: { kind: "bindings" } });
  assert.deepEqual(parseKeybindingsFile([], "enter"), { ok: false, error: { kind: "document" } });
  assert.deepEqual(parseKeybindingsText("{ nope", "enter"), { ok: false, error: { kind: "not-json" } });
});

test("unknown actions are rejected without applying any binding", () => {
  const parsed = parseKeybindingsFile({ version: 1, bindings: { send: "Mod+K", launch: "Mod+Shift+L" } }, "enter");
  assert.deepEqual(parsed, { ok: false, error: { kind: "unknown-action", action: "launch" } });
});

test("malformed chords are rejected without applying any binding", () => {
  assert.deepEqual(parseKeybindingsFile({ version: 1, bindings: { send: "K" } }, "enter"), {
    ok: false,
    error: { kind: "invalid-chord", action: "send" },
  });
  assert.deepEqual(parseKeybindingsFile({ version: 1, bindings: { steer: "Mod+" } }, "enter"), {
    ok: false,
    error: { kind: "invalid-chord", action: "steer" },
  });
});

test("duplicate imported chords are rejected", () => {
  const parsed = parseKeybindingsFile({ version: 1, bindings: { send: "Mod+K", newline: "mod+k" } }, "enter");
  assert.deepEqual(parsed, {
    ok: false,
    error: { kind: "duplicate-chord", chord: "Mod+K", actions: ["send", "newline"] },
  });
});

test("chords conflicting with the derived defaults are rejected", () => {
  const parsed = parseKeybindingsFile({ version: 1, bindings: { send: "Shift+Enter" } }, "enter");
  assert.deepEqual(parsed, {
    ok: false,
    error: { kind: "conflict", chord: "Shift+Enter", actions: ["send", "newline"] },
  });

  assert.equal(parseKeybindingsFile({ version: 1, bindings: { send: "Shift+Enter" } }, "ctrlEnter").ok, true);
});
