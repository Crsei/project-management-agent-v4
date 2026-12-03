import assert from "node:assert/strict";
import test from "node:test";
import { terminalBeforeKey } from "./terminal-shortcuts.ts";

const key = (overrides: Partial<KeyboardEvent>) => ({
  type: "keydown",
  key: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
}) as KeyboardEvent;

test("normal typing and Backspace stay with the Ghostty key encoder", () => {
  assert.deepEqual(terminalBeforeKey(key({ key: "a" }), "Linux"), { handled: false });
  assert.deepEqual(terminalBeforeKey(key({ key: "Backspace" }), "Linux"), { handled: false });
  assert.deepEqual(terminalBeforeKey(key({ key: "Delete" }), "Linux"), { handled: false });
});

test("browser-owned terminal shortcuts are sent explicitly", () => {
  assert.deepEqual(terminalBeforeKey(key({ key: "l", ctrlKey: true }), "Linux"), {
    handled: true,
    data: "\u000c",
  });
  assert.deepEqual(terminalBeforeKey(key({ key: "Backspace", metaKey: true }), "MacIntel"), {
    handled: true,
    data: "\u0015",
  });
  assert.deepEqual(terminalBeforeKey(key({ key: "ArrowLeft", metaKey: true }), "MacIntel"), {
    handled: true,
    data: "\u0001",
  });
  assert.deepEqual(terminalBeforeKey(key({ key: "ArrowRight", altKey: true }), "MacIntel"), {
    handled: true,
    data: "\u001bf",
  });
  assert.deepEqual(terminalBeforeKey(key({ key: "ArrowLeft", ctrlKey: true }), "Linux"), {
    handled: true,
    data: "\u001bb",
  });
});
