import assert from "node:assert/strict";
import test from "node:test";
import {
  SETTINGS_SEARCH_ENTRIES,
  SETTINGS_SEARCH_PAGES,
  searchSettings,
  settingsSearchPath,
} from "./settings-search.ts";

const ids = (query: string) => searchSettings(query).map((entry) => entry.id);

test("an empty or whitespace-only query shows no search results", () => {
  assert.deepEqual(searchSettings(""), []);
  assert.deepEqual(searchSettings("   "), []);
  assert.deepEqual(searchSettings("\t\n"), []);
});

test("Chinese labels match their settings", () => {
  assert.deepEqual(ids("字号"), [
    "appearance.message-font-size",
    "appearance.composer-font-size",
    "appearance.code-font-size",
    "appearance.terminal-font-size",
  ]);
  assert.deepEqual(ids("归档"), ["chat.archive-confirm", "history.archived"]);
  assert.deepEqual(ids("模型价格"), ["usage.pricing"]);
});

test("English labels match their settings", () => {
  assert.deepEqual(ids("pricing"), ["usage.pricing"]);
  assert.deepEqual(ids("wrap code"), ["appearance.code-wrap"]);
  assert.deepEqual(ids("Archived sessions"), ["history.archived"]);
});

test("keywords match without repeating the visible label", () => {
  assert.deepEqual(ids("diff"), ["appearance.diff-layout"]);
  assert.deepEqual(ids("keychain"), ["usage.cursor-keychain"]);
  assert.deepEqual(ids("cliproxyapi"), ["usage.hubs"]);
  assert.deepEqual(ids("通知"), ["chat.notification-mode", "chat.in-app-notifications"]);
});

test("tokens combine and matching is case/diacritic insensitive", () => {
  assert.deepEqual(ids("代码 字号"), ["appearance.code-font-size"]);
  assert.deepEqual(ids("CODE FONT"), ["appearance.code-font-size"]);
  assert.deepEqual(ids("cursor USAGE"), ["usage.cursor-keychain"]);
  assert.deepEqual(ids("DIAGNOSTICS"), ["diagnostics.page"]);
});

test("results are deterministic and preserve catalog order", () => {
  assert.deepEqual(ids("快捷键"), ids("快捷键"));
  assert.deepEqual(ids("font"), [
    "appearance.message-font-size",
    "appearance.composer-font-size",
    "appearance.code-font-size",
    "appearance.terminal-font-size",
  ]);
});

test("catalog ids, destinations and anchors are valid and unique per page", () => {
  const entryIds = new Set<string>();
  const anchors = new Set<string>();
  for (const entry of SETTINGS_SEARCH_ENTRIES) {
    assert.ok(!entryIds.has(entry.id), `duplicate entry id: ${entry.id}`);
    entryIds.add(entry.id);
    assert.ok(entry.title[0].length > 0 && entry.title[1].length > 0, `missing label: ${entry.id}`);
    assert.ok(entry.page in SETTINGS_SEARCH_PAGES, `unknown page: ${entry.page}`);
    assert.match(settingsSearchPath(entry.page), /^\/agent\/settings\/[a-z-]+(?:\/[a-z-]+)?$/);
    if (entry.anchor) {
      const key = `${entry.page}:${entry.anchor}`;
      assert.ok(!anchors.has(key), `duplicate anchor on page: ${key}`);
      anchors.add(key);
    }
  }
  for (const page of Object.keys(SETTINGS_SEARCH_PAGES)) {
    assert.ok(SETTINGS_SEARCH_ENTRIES.some((entry) => entry.page === page), `page has no searchable entry: ${page}`);
  }
});
