import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Hono } from "hono";
import { chatOnlyExecutionSelection, type RemoteThread } from "@agent-workspace/contracts/chat";
import { UNSELECTED_THREAD_SETTINGS, type ChatDefaultsResponse } from "@agent-workspace/contracts/settings";
import { chatRoutes } from "../chat.ts";
import { closeStore, writeRecord } from "../durable/store.ts";
import { ensureThread, forkThreadHistory, getThread, listThreads, updateThread } from "../durable/threads.ts";
import { createProviderInstance, deleteProviderInstance, getStoredInstance, updateProviderInstance } from "../providers/instances.ts";
import { getNativeProviderAdapter } from "../providers/driver-registry.ts";
import { resolveProviderRuntime } from "../providers/runtime.ts";
import { getChatDefaults } from "./chat-defaults.ts";
import { settingsRoutes } from "./routes.ts";
import { chatOnlyEnvironment } from "../durable/execution.testkit.ts";

let directory: string;
const originalDirectory = process.env.AGENT_WORKSPACE_DATA_DIR;
const app = new Hono().route("/api", settingsRoutes).route("/api", chatRoutes);
const adapter = getNativeProviderAdapter("codex")!;
const originalCheck = adapter.check;
function seedThread(id: string) { return ensureThread(id, undefined, chatOnlyExecutionSelection(), chatOnlyEnvironment()); }
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "agent-chat-defaults-"));
  process.env.AGENT_WORKSPACE_DATA_DIR = directory;
  adapter.check = async () => ({ installation: { status: "installed" }, authentication: "authenticated", nativeSessionReady: true, models: [], methods: [], canLogout: false });
  createProviderInstance({ instanceId: "only-codex", driver: "codex", label: "Controlled native catalog", customModels: [{ id: "native-fixture-a", label: "A" }, { id: "native-fixture-b", label: "B" }] });
  for (const id of ["codex", "claude"]) deleteProviderInstance(id);
});
afterEach(async () => {
  closeStore();
  adapter.check = originalCheck;
  if (originalDirectory === undefined) delete process.env.AGENT_WORKSPACE_DATA_DIR;
  else process.env.AGENT_WORKSPACE_DATA_DIR = originalDirectory;
  await rm(directory, { recursive: true, force: true });
});
const pair = { providerInstanceId: "only-codex", model: "native-fixture-a" };
const saved = (selection: { providerInstanceId: string; model: string; modelOptions?: { id: string; value: string | boolean }[]; interactionMode?: "default" | "plan" }) =>
  ({ ...selection, systemPrompt: "", temperature: 1 });
async function put(path: string, body: unknown): Promise<Response> {
  return app.request(`http://localhost/api${path}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

test("no last-used selection: never invent a model, create a thread, or honor legacy explicit defaults", async () => {
  const response = await app.request("http://localhost/api/settings/chat-defaults");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { selection: null });
  assert.equal(listThreads().length, 0);
  writeRecord("settings:chat-defaults", "default", { revision: 9, selection: pair });
  assert.deepEqual(getChatDefaults(), { selection: null });
  seedThread("unselected");
  assert.deepEqual(getThread("unselected")!.settings, UNSELECTED_THREAD_SETTINGS);
});

test("new threads copy the most recent valid thread selection", async () => {
  seedThread("used");
  updateThread("used", { settings: saved(pair) });
  assert.deepEqual(getChatDefaults(), { selection: pair });
  seedThread("next");
  assert.deepEqual(getThread("next")!.settings, saved(pair));
});

test("thinking/effort options and interaction mode follow the latest valid selection into new threads", async () => {
  updateProviderInstance(pair.providerInstanceId, { customModels: [{
    id: pair.model, label: "A",
    capabilities: { optionDescriptors: [{ id: "effort", label: "Effort", type: "select",
      options: [{ id: "high", label: "High" }, { id: "xhigh", label: "Extra high" }] }] },
  }] });
  const extraHigh = { ...pair, modelOptions: [{ id: "effort", value: "xhigh" }], interactionMode: "plan" as const };
  seedThread("selected");
  updateThread("selected", { settings: saved(extraHigh) });
  seedThread("copied");
  assert.deepEqual(getThread("copied")!.settings, saved(extraHigh));
  updateThread("selected", { settings: saved({ ...extraHigh, modelOptions: [{ id: "effort", value: "high" }] }) });
  seedThread("later");
  assert.deepEqual(getThread("later")!.settings, saved({ ...extraHigh, modelOptions: [{ id: "effort", value: "high" }] }));
  updateThread("selected", { settings: saved({ ...extraHigh, modelOptions: [] }) });
  seedThread("cleared");
  assert.deepEqual(getThread("cleared")!.settings, saved({ ...extraHigh, modelOptions: [] }));
  updateThread("selected", { settings: saved({ ...extraHigh, modelOptions: [{ id: "effort", value: "high" }] }) });
  forkThreadHistory("selected", "fork");
  assert.deepEqual(getThread("fork")!.settings, saved({ ...extraHigh, modelOptions: [{ id: "effort", value: "high" }] }));
  assert.deepEqual(getThread("copied")!.settings, saved(extraHigh));
  closeStore();
  assert.deepEqual(getThread("copied")!.settings, saved(extraHigh));
});

test("invalid, removed, disabled, or deleted selections are skipped without rewriting saved sessions", async () => {
  seedThread("valid");
  updateThread("valid", { settings: saved(pair) });
  const originalModels = getStoredInstance(pair.providerInstanceId)!.customModels!;
  updateProviderInstance(pair.providerInstanceId, { customModels: [...originalModels, { id: "removed-custom", label: "Custom" }] });
  seedThread("removed");
  updateThread("removed", { settings: saved({ ...pair, model: "removed-custom" }) });
  updateProviderInstance(pair.providerInstanceId, { customModels: originalModels });
  assert.deepEqual(getChatDefaults().selection, pair);
  assert.equal(getThread("removed")!.settings.model, "removed-custom");
  await assert.rejects(resolveProviderRuntime({ providerInstanceId: pair.providerInstanceId, modelName: "removed-custom" }), { code: "invalid_model" });
  updateProviderInstance(pair.providerInstanceId, { enabled: false });
  assert.equal(getChatDefaults().selection, null);
  seedThread("after-disable");
  assert.deepEqual(getThread("after-disable")!.settings, UNSELECTED_THREAD_SETTINGS);
  deleteProviderInstance(pair.providerInstanceId);
  assert.equal(getChatDefaults().selection, null);
  assert.equal(getThread("valid")!.settings.model, pair.model);
});

test("the read-only endpoint ignores legacy explicit defaults and rejects writes", async () => {
  writeRecord("settings:chat-defaults", "default", { revision: 5, selection: { providerInstanceId: "missing", model: "legacy" } });
  seedThread("ignored");
  assert.deepEqual(getThread("ignored")!.settings, UNSELECTED_THREAD_SETTINGS);
  seedThread("used");
  updateThread("used", { settings: saved(pair) });
  seedThread("next");
  assert.deepEqual(getThread("next")!.settings, saved(pair));
  const response = await app.request("http://localhost/api/settings/chat-defaults");
  assert.deepEqual(await response.json() as ChatDefaultsResponse, { selection: pair });
  assert.equal((await put("/settings/chat-defaults", { revision: 0, selection: pair })).status, 404);
});

test("session settings update provider/model atomically and reject stale or invalid pairs", async () => {
  seedThread("session");
  const initial = getThread("session")!;
  const selected = { ...pair, systemPrompt: "Keep the saved instruction.", temperature: 0.3 };
  const response = await put("/chat/threads/session", { revision: initial.revision, settings: selected });
  assert.equal(response.status, 200);
  const publicSaved = (await response.json() as { thread: RemoteThread }).thread;
  assert.deepEqual(publicSaved.settings, selected);
  assert.equal(publicSaved.revision, initial.revision + 1);
  const invalid = await put("/chat/threads/session", { revision: publicSaved.revision, settings: { ...selected, model: "not-registered" } });
  assert.equal(invalid.status, 400);
  assert.deepEqual(getThread("session")!.settings, selected);
  assert.equal(getThread("session")!.revision, publicSaved.revision);
  const stale = await put("/chat/threads/session", { revision: initial.revision, settings: { ...selected, model: "native-fixture-b" } });
  assert.equal(stale.status, 409);
  assert.deepEqual(getThread("session")!.settings, selected);
});

test("model switches persist exact compatible options and cross-provider selections", async () => {
  updateProviderInstance(pair.providerInstanceId, { customModels: [
    { id: pair.model, label: "A", capabilities: { optionDescriptors: [
      { id: "effort", label: "Effort", type: "select", options: [{ id: "high", label: "High" }] },
    ] } },
    { id: "native-fixture-b", label: "B", capabilities: { optionDescriptors: [
      { id: "variant", label: "Variant", type: "select", options: [{ id: "fast", label: "Fast" }] },
    ] } },
  ] });
  const initial = saved({ ...pair, modelOptions: [{ id: "effort", value: "high" }] });
  seedThread("existing-switch");
  updateThread("existing-switch", { settings: initial });
  seedThread("new-switch");
  assert.deepEqual(getThread("new-switch")!.settings, initial);
  for (const id of ["existing-switch", "new-switch"]) {
    const before = getThread(id)!;
    const incompatible = await put(`/chat/threads/${id}`, {
      revision: before.revision, settings: { ...before.settings, model: "native-fixture-b" },
    });
    assert.equal(incompatible.status, 400);
    assert.deepEqual(getThread(id)!.settings, before.settings);
    assert.equal(getThread(id)!.revision, before.revision);
    const settings = { ...before.settings, model: "native-fixture-b", modelOptions: [{ id: "variant", value: "fast" }] };
    const response = await put(`/chat/threads/${id}`, { revision: before.revision, settings });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json() as { thread: RemoteThread }).thread.settings, settings);
  }
  createProviderInstance({ instanceId: "other-provider", driver: "codex", enabled: true, customModels: [{ id: "other-model", label: "Other" }] });
  const current = getThread("new-switch")!;
  const crossProvider = { ...current.settings, providerInstanceId: "other-provider", model: "other-model", modelOptions: [] };
  const response = await put("/chat/threads/new-switch", { revision: current.revision, settings: crossProvider });
  assert.equal(response.status, 200);
  const existingSettings = getThread("existing-switch")!.settings;
  closeStore();
  for (const [id, expected] of [["new-switch", crossProvider], ["existing-switch", existingSettings]] as const) {
    const refreshed = await app.request(`http://localhost/api/chat/threads/${id}`);
    assert.equal(refreshed.status, 200);
    assert.deepEqual((await refreshed.json() as { thread: RemoteThread }).thread.settings, expected);
  }
});
