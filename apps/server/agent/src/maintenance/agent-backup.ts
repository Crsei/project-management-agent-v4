import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync,
  rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { getNativeProviderAdapter } from "../providers/driver-registry.ts";
import { validateHubUrl } from "../usage/hubs.ts";
import { assertPrivatePath, makePrivatePath } from "../../../../../packages/pm-core/private-path.ts";
import { assertCanonicalAbsolute, directoryIdentity, pathContains, safePathComponent, safeRelativePath, sameFileIdentity, samePath } from "../../../../../packages/pm-core/platform.ts";
import { assertNoWindowsReparsePath, cacheWindowsPathAttributes } from "../../../../../packages/pm-core/windows-reparse.ts";
import { getStoreIdentity, initializePersistence, inventoryPersistence, PERSISTENCE_NAMESPACE, preflightPersistence, registerPersistenceWriter, restorePersistenceIdentity, type PersistenceInventory, type StoreIdentity } from "../durable/persistence-schema.ts";
import { EVALUATION_NAMESPACES, fenceEvaluationCopy } from "../evaluation-feedback/persistence.ts";

type SecretPolicy = "include" | "exclude";
type JsonObject = Record<string, unknown>;
type Coverage = { records: number; events: number; threads: number; histories: number; messages: number; settings: number; digest: string };
type BundleFile = { path: string; bytes: number; sha256: string };
type BundleLink = { path: string; target: string };
export type AgentBackupManifest = {
  format: "agent-offline-backup";
  version: 1 | 2;
  createdAt: string;
  secrets: SecretPolicy;
  privateData: true;
  coverage: Coverage;
  providerInstances: number;
  files: BundleFile[];
  links?: BundleLink[];
  exclusions: string[];
  sourceIdentity?: StoreIdentity;
  relationshipVersion?: 1;
  legacyWarnings?: string[];
};
const DATABASE = "workspace.sqlite";
const CONFIG = "provider-instances.json";
const CREDENTIALS = "providers.json";
const USAGE_SOURCES = "usage-sources.json";
const CURSOR_USAGE_CACHE = "cursor-usage-cache.json";
const EXTENSIONS = "cc-switch";
const EXTENSION_REGISTRY = "cc-switch/contexts.json";
// Rebuildable usage-only projections are deliberately not portable history.
const DERIVED_USAGE_CACHES = ["usage-transcript-cache-v1.json", "native-database-usage-cache-v1.json"];
const derivedUsageCache = (name: string) => DERIVED_USAGE_CACHES.includes(name)
  || DERIVED_USAGE_CACHES.some(file => name.startsWith(`${file}.`) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.test(name.slice(file.length + 1)));
const HOME_PREFIX = "agent-backup://";
const object = (value: unknown): JsonObject => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid backup structure.");
  return value as JsonObject;
};
function parseObject(text: string): JsonObject {
  try { return object(JSON.parse(text)); }
  catch { throw new Error("Invalid private JSON data; original content was not logged or changed."); }
}
const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function regular(filename: string): void {
  const info = lstatSync(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !samePath(realpathSync(filename), path.resolve(filename)))
    throw new Error("Backup refuses symlinks, hardlinks and nonregular files.");
  if (process.platform === "win32") assertNoWindowsReparsePath(filename, lstatSync(filename, { bigint: true }));
}
function readJson(filename: string): JsonObject {
  regular(filename);
  if (lstatSync(filename).size > 16 * 1024 * 1024) throw new Error("Backup metadata is too large.");
  return parseObject(readFileSync(filename, "utf8"));
}
function safeRelative(value: unknown): string {
  if (typeof value !== "string" || !safeRelativePath(value)
    || !(value === USAGE_SOURCES || value === CURSOR_USAGE_CACHE || /^(?:workspace\.sqlite|provider-instances\.json|providers\.json|(?:provider-homes|provider-private|provider-attachments|chat-scratch|cc-switch)\/.+)$/.test(value)))
    throw new Error("Unsafe backup member path.");
  return value;
}
/** Resolve existing ancestors without accepting symlinks anywhere in the requested path. */
function safeAbsolute(value: string): string {
  if (!value || value.includes("\0") || value.split(/[\\/]/).includes("..")) throw new Error("Unsafe maintenance path.");
  const absolute = path.resolve(value);
  assertCanonicalAbsolute(absolute);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (existsSync(current) && (lstatSync(current).isSymbolicLink() || !samePath(realpathSync(current), current))) throw new Error("Maintenance paths cannot contain symlinks or reparse aliases.");
    if (process.platform === "win32" && existsSync(current)) assertNoWindowsReparsePath(current, lstatSync(current, { bigint: true }));
  }
  return absolute;
}
function separate(left: string, right: string): void {
  if (pathContains(left, right) || pathContains(right, left)) throw new Error("Source, backup and restore paths must be separate, not nested.");
}
function directory(value: string): string {
  const absolute = safeAbsolute(value);
  if (!lstatSync(absolute).isDirectory()) throw new Error("Expected an existing directory.");
  return realpathSync(absolute);
}
function livePid(value: unknown): boolean {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) throw new Error("Invalid recorded owner PID; refusing maintenance.");
  try { process.kill(Number(value), 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    // EPERM or an uninspectable owner is not evidence that it has stopped.
    throw new Error("Cannot verify recorded owner PID; refusing maintenance.");
  }
}
function assertDatabaseOffline(db: DatabaseSync): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const required of ["records", "run_events", "worker_owner"])
    if (!tables.some((row) => row.name === required)) throw new Error("Unsupported Agent database schema.");
  const owner = db.prepare("SELECT pid FROM worker_owner WHERE singleton = 1").get();
  if (owner && livePid(owner.pid)) throw new Error("Agent database has a live owner. Stop the owning service first; no process was signalled.");
}
function acquireOfflineLock(root: string): () => void {
  const filename = path.join(root, "workspace.lock");
  if (existsSync(filename)) {
    const owner = readJson(filename);
    if (livePid(owner.pid)) throw new Error("Agent is running. Stop the owning service first; no process was signalled.");
    throw new Error("Stale Agent lock found. Verify the stopped owner and remove that stale lock manually; maintenance did not change it.");
  }
  const token = randomUUID();
  const descriptor = openSync(filename, "wx", 0o600);
  try { writeFileSync(descriptor, json({ pid: process.pid, token, kind: "offline-maintenance" })); }
  finally { closeSync(descriptor); }
  const original = lstatSync(filename);
  return () => {
    const actual = lstatSync(filename);
    const owner = readJson(filename);
    if (actual.ino !== original.ino || actual.dev !== original.dev || owner.token !== token || owner.pid !== process.pid)
      throw new Error("Maintenance lock ownership changed; refusing to remove another owner's lock.");
    unlinkSync(filename);
  };
}
function restrictedWrite(filename: string, content: string): void {
  writeFileSync(filename, content, { mode: 0o600, flag: "wx" });
  makePrivatePath(filename);
}
function copyRestricted(source: string, target: string): void {
  regular(source);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  copyFileSync(source, target, constants.COPYFILE_EXCL);
  makePrivatePath(target);
}
function walk(root: string, prefix = "", links: BundleLink[] = []): string[] {
  const result: string[] = [];
  const names = readdirSync(path.join(root, prefix)).sort();
  if (process.platform === "win32") cacheWindowsPathAttributes(names.map(name => path.join(root, prefix, name)));
  for (const name of names) {
    if (!safePathComponent(name)) throw new Error("Unsupported backup file name.");
    const relative = prefix ? `${prefix}/${name}` : name;
    const filename = path.join(root, relative);
    const info = lstatSync(filename);
    if (info.isSymbolicLink()) {
      const link = links.find(entry => entry.path === relative);
      if (!link || !samePath(path.resolve(path.dirname(filename), readlinkSync(filename)), path.join(root, link.target)))
        throw new Error("Backup refuses symbolic links.");
      continue;
    }
    if (process.platform === "win32") assertNoWindowsReparsePath(filename, lstatSync(filename, { bigint: true }));
    if (info.isDirectory()) result.push(...walk(root, relative, links));
    else { regular(filename); result.push(relative); }
  }
  return result;
}
function coverage(db: DatabaseSync, sourceIdentity?: StoreIdentity | null): Coverage {
  const hash = createHash("sha256");
  let records = 0, events = 0, threads = 0, histories = 0, messages = 0, settings = 0;
  for (const row of db.prepare("SELECT namespace, key, value FROM records ORDER BY namespace, key").iterate()) {
    if (row.namespace === PERSISTENCE_NAMESPACE && row.key === "store" && sourceIdentity === null) continue;
    const value = row.namespace === PERSISTENCE_NAMESPACE && row.key === "store" && sourceIdentity ? JSON.stringify(sourceIdentity) : row.value;
    hash.update(JSON.stringify([row.namespace, row.key, value]));
    records++;
    if (row.namespace === "chat:threads") threads++;
    if (row.namespace === "chat:history") {
      histories++;
      const value = parseObject(String(row.value));
      if (!Array.isArray(value.messages)) throw new Error("Invalid durable history.");
      messages += value.messages.length;
    }
    if (String(row.namespace).includes("settings") || String(row.namespace).includes("defaults")) settings++;
  }
  for (const row of db.prepare("SELECT run_id, seq, event FROM run_events ORDER BY run_id, seq").iterate()) {
    hash.update(JSON.stringify([row.run_id, row.seq, row.event])); events++;
  }
  return { records, events, threads, histories, messages, settings, digest: hash.digest("hex") };
}
function inspectDatabase(filename: string, sourceIdentity?: StoreIdentity | null): Coverage {
  regular(filename);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assertDatabaseOffline(db);
    const integrity = db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || Object.values(integrity[0]!)[0] !== "ok") throw new Error("Agent database integrity verification failed.");
    if (db.prepare("SELECT 1 FROM worker_owner").get()) throw new Error("Backup contains an execution owner.");
    preflightPersistence(db);
    const inventory = inventoryPersistence(db);
    if (inventory.blockers.length) throw new Error(`Agent relationship verification failed: ${inventory.blockers.join(", ")}`);
    if (sourceIdentity !== undefined) {
      const identity = getStoreIdentity(db);
      if (sourceIdentity && (identity.sourceStoreId !== sourceIdentity.storeId || identity.restoreEpoch !== sourceIdentity.restoreEpoch + 1 || identity.storeId === sourceIdentity.storeId || !identity.restoredAt))
        throw new Error("Restored Store identity/epoch is not a descendant of this bundle.");
      const threadIds = db.prepare("SELECT key FROM records WHERE namespace='chat:threads' ORDER BY key").all().map(row => String(row.key));
      if (JSON.stringify(Object.keys(identity.restoredThreads ?? {}).sort()) !== JSON.stringify(threadIds))
        throw new Error("Restored history execution fence is incomplete or was rebound.");
    }
    return coverage(db, sourceIdentity);
  } finally { db.close(); }
}
function validateConfiguration(config: JsonObject): JsonObject[] {
  if (config.version !== 1 || !Array.isArray(config.instances)) throw new Error("Unsupported Provider configuration.");
  const ids = new Set<string>();
  return config.instances.map((entry) => {
    const instance = object(entry);
    if (typeof instance.instanceId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(instance.instanceId)
      || ids.has(instance.instanceId) || typeof instance.driver !== "string" || !instance.driver
      || typeof instance.label !== "string" || !Number.isSafeInteger(instance.revision) || Number(instance.revision) < 1)
      throw new Error("Invalid Provider instance configuration.");
    ids.add(instance.instanceId);
    return instance;
  });
}
function normalizedUsageSources(config: JsonObject, secrets: SecretPolicy): JsonObject {
  if (config.version !== 1 || !Number.isSafeInteger(config.revisionClock) || Number(config.revisionClock) < 0 || !Array.isArray(config.sources))
    throw new Error("Invalid usage source configuration.");
  const ids = new Set<string>();
  const sources = config.sources.map((entry) => {
    const source = object(entry);
    if (typeof source.id !== "string" || !source.id || ids.has(source.id) || source.kind !== "cliproxy"
      || typeof source.label !== "string" || typeof source.url !== "string" || typeof source.enabled !== "boolean"
      || !Number.isSafeInteger(source.revision) || Number(source.revision) < 1 || Number(source.revision) > Number(config.revisionClock)
      || (source.managementKey !== undefined && typeof source.managementKey !== "string"))
      throw new Error("Invalid usage source configuration.");
    ids.add(source.id);
    validateHubUrl(source.url);
    return { id: source.id, kind: source.kind, label: source.label, url: source.url,
      enabled: secrets === "exclude" ? false : source.enabled, revision: source.revision,
      ...(secrets === "include" && source.managementKey !== undefined ? { managementKey: source.managementKey } : {}) };
  });
  return { version: 1, revisionClock: config.revisionClock, sources };
}
function excludedConfigField(driver: string, key: string): boolean {
  return /(?:key|token|secret|password|credential|cookie|url|endpoint|path|args|command)/i.test(key)
    || getNativeProviderAdapter(driver)?.definition.fields.some((field) => field.key === key && field.type === "password") === true;
}
function mappedHome(value: unknown, source: string): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.includes("\0")) throw new Error("Provider Home reference must be an absolute path.");
  const absolute = path.resolve(value);
  const relative = path.relative(source, absolute).split(path.sep).join("/");
  // External native homes are references, never owned backup contents.
  if (!relative.startsWith("provider-homes/") || relative.split("/").some((part) => part === ".." || !part)) return absolute;
  return `${HOME_PREFIX}${safeRelative(relative)}`;
}
function normalizedConfiguration(config: JsonObject, source: string, secrets: SecretPolicy): JsonObject {
  const instances = validateConfiguration(config);
  const providerSettings = config.providerSettings === undefined ? undefined : object(config.providerSettings);
  if (providerSettings && (!Number.isSafeInteger(providerSettings.revision) || Number(providerSettings.revision) < 1
    || !Number.isSafeInteger(providerSettings.healthRefreshIntervalSeconds) || Number(providerSettings.healthRefreshIntervalSeconds) < 0
    || Number(providerSettings.healthRefreshIntervalSeconds) > Number.MAX_SAFE_INTEGER / 1000
    || Object.keys(providerSettings).some((key) => key !== "revision" && key !== "healthRefreshIntervalSeconds")))
    throw new Error("Invalid Provider health settings.");
  return { version: config.version, ...(config.revisionClock !== undefined ? { revisionClock: config.revisionClock } : {}),
    ...(providerSettings ? { providerSettings } : {}),
    instances: instances.map((original) => {
      const native = getNativeProviderAdapter(String(original.driver)) !== null;
      const instance: JsonObject = secrets === "exclude" ? {
        instanceId: original.instanceId, driver: original.driver, label: original.label,
        revision: original.revision, env: {}, envSensitivity: {},
        ...(original.customModels !== undefined ? { customModels: original.customModels } : {}),
        ...(original.modelPreferences !== undefined ? { modelPreferences: original.modelPreferences } : {}),
        ...(native ? { enabled: false, ...(original.accentColor !== undefined ? { accentColor: original.accentColor } : {}) } : {}),
      } : { ...original };
      // Observations belong to a past machine/revision and may contain private diagnostic text.
      delete instance.observations;
      delete instance.nativeEnvironmentBinding;
      if (native && original.config !== undefined) {
        const nativeConfig = { ...object(original.config) };
        if (secrets === "exclude") {
          for (const key of Object.keys(nativeConfig)) if (excludedConfigField(String(original.driver), key)) delete nativeConfig[key];
        } else {
          for (const key of ["homePath", "shadowHomePath"])
            if (nativeConfig[key]) nativeConfig[key] = mappedHome(nativeConfig[key], source);
        }
        instance.config = nativeConfig;
      }
      // Legacy native rows remain decodable without introducing unsupported config fields.
      if (native && original.config === undefined && (original.driver === "codex" || original.driver === "claude") && secrets === "include" && original.cliHome !== undefined) {
        instance.cliHome = mappedHome(original.cliHome, source);
      }
      return instance;
    }) };
}
function relocateConfiguration(bytes: Uint8Array, target: string): string {
  const config = parseObject(Buffer.from(bytes).toString("utf8"));
  for (const instance of validateConfiguration(config)) {
    if (!getNativeProviderAdapter(String(instance.driver))) continue;
    const relocate = (value: unknown): string => {
      if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid provider Home reference.");
      if (!value.startsWith(HOME_PREFIX)) {
        if (!path.isAbsolute(value)) throw new Error("Invalid external provider Home reference.");
        return path.resolve(value);
      }
      const relative = safeRelative(value.slice(HOME_PREFIX.length));
      if (!relative.startsWith("provider-homes/")) throw new Error("Invalid provider home mapping.");
      return path.join(target, relative);
    };
    if (instance.cliHome !== undefined) instance.cliHome = relocate(instance.cliHome);
    if (instance.config !== undefined) {
      const nativeConfig = object(instance.config);
      for (const key of ["homePath", "shadowHomePath"]) if (nativeConfig[key]) nativeConfig[key] = relocate(nativeConfig[key]);
    }
  }
  return json(config);
}

function mapExtensionRegistry(bytes: Uint8Array, root: string, restoring: boolean): string {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(bytes).toString("utf8")); }
  catch { throw new Error("Invalid private extension registry; content was not logged."); }
  if (!Array.isArray(parsed)) throw new Error("Invalid extension context registry.");
  const ids = new Set<string>();
  const map = (value: unknown): string => {
    if (typeof value !== "string" || value.includes("\0")) throw new Error("Invalid extension binding path.");
    if (restoring && value.startsWith(HOME_PREFIX)) {
      const member = safeRelative(value.slice(HOME_PREFIX.length));
      if (!member.startsWith("provider-homes/") && !member.startsWith("cc-switch/")) throw new Error("Invalid extension owned path mapping.");
      return path.join(root, member);
    }
    if (!path.isAbsolute(value)) throw new Error("Extension binding paths must be absolute.");
    const member = path.relative(root, value).split(path.sep).join("/");
    if (!restoring && (member.startsWith("provider-homes/") || member.startsWith("cc-switch/"))
      && safeRelativePath(member)) return HOME_PREFIX + safeRelative(member);
    return value;
  };
  const contexts = parsed.map(item => {
    const context = { ...object(item) };
    if (typeof context.id !== "string" || !/^(?:[0-9a-f-]{36}|pm-[0-9a-f]{32})$/.test(context.id)
      || ids.has(context.id) || !["native", "project"].includes(String(context.kind))) throw new Error("Invalid extension context metadata.");
    ids.add(context.id);
    if (context.kind === "native") {
      for (const field of ["binding", "providerBinding"]) {
        if (context[field] === undefined && field !== "binding") continue;
        const binding = { ...object(context[field]) };
        for (const key of ["homeDir", "unifiedSkillsRoot"]) binding[key] = map(binding[key]);
        if (binding.claudeMcpFile !== undefined) binding.claudeMcpFile = map(binding.claudeMcpFile);
        binding.appDirs = Object.fromEntries(Object.entries(object(binding.appDirs)).map(([app, value]) => [app, map(value)]));
        if (!Array.isArray(binding.physicalRoots)) throw new Error("Invalid extension ownership roots.");
        binding.physicalRoots = binding.physicalRoots.map(map);
        // Fingerprints attest live Provider authority, not portable path strings.
        // Restoration must require explicit rebind before any native write.
        if (restoring) binding.bindingFingerprint = "";
        context[field] = binding;
      }
      if (context.externalTargets !== undefined) {
        if (!Array.isArray(context.externalTargets)) throw new Error("Invalid external target snapshots.");
        context.externalTargets = context.externalTargets.map(item => {
          const target = { ...object(item) };
          for (const key of ["homeDir", "appDir", "unifiedSkillsRoot", "claudeMcpFile"]) if (target[key] !== undefined) target[key] = map(target[key]);
          if (target.physicalRoots !== undefined) {
            if (!Array.isArray(target.physicalRoots)) throw new Error("Invalid external ownership roots.");
            target.physicalRoots = target.physicalRoots.map(map);
          }
          return target;
        });
      }
    } else if (context.binding !== undefined) throw new Error("Project extension contexts cannot own native targets.");
    return context;
  });
  return json(contexts);
}
function ownedSkillLink(source: string, member: string): BundleLink {
  const filename = path.join(source, member);
  const target = path.resolve(path.dirname(filename), readlinkSync(filename));
  const relativeTarget = path.relative(source, target).split(path.sep).join("/");
  if (!(member.startsWith("cc-switch/") || member.startsWith("provider-homes/"))
    || !(relativeTarget.startsWith("cc-switch/") || relativeTarget.startsWith("provider-homes/")) || !safeRelativePath(relativeTarget)
    || !(member.startsWith("cc-switch/") || member.split("/").includes("skills"))
    || !existsSync(target) || !pathContains(source, realpathSync(target)))
    throw new Error("Backup refuses symbolic links outside owned extension Skills.");
  return { path: safeRelative(member), target: safeRelative(relativeTarget) };
}
async function copyOwnedTree(source: string, staging: string, prefix: string, links: BundleLink[]): Promise<void> {
  const root = path.join(source, prefix);
  directory(root);
  async function visit(member: string): Promise<void> {
    const filename = path.join(source, member), info = lstatSync(filename);
    if (info.isSymbolicLink()) { links.push(ownedSkillLink(source, member)); return; }
    if (process.platform === "win32") assertNoWindowsReparsePath(filename, lstatSync(filename, { bigint: true }));
    if (info.isDirectory()) {
      mkdirSync(path.join(staging, member), { recursive: true, mode: 0o700 });
      for (const name of readdirSync(filename).sort()) {
        if (!safePathComponent(name)) throw new Error("Unsupported backup file name.");
        await visit(`${member}/${name}`);
      }
    } else if (/^cc-switch\/contexts\/[^/]+\/cc-switch\.db-(?:wal|shm)$/.test(member)) {
      // The matching SQLite backup below incorporates WAL state.
    } else if (/^cc-switch\/contexts\/[^/]+\/cc-switch\.db$/.test(member)) {
      regular(filename);
      const destination = path.join(staging, member);
      mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      const db = new DatabaseSync(filename, { readOnly: true });
      try { await backup(db, destination); } finally { db.close(); }
      makePrivatePath(destination);
    } else if (member === EXTENSION_REGISTRY) {
      restrictedWrite(path.join(staging, member), mapExtensionRegistry(readFileSync(filename), source, false));
    } else copyRestricted(filename, path.join(staging, member));
  }
  await visit(prefix);
}
function restoredBytes(bundle: string, member: string, target: string): Uint8Array {
  const bytes = readFileSync(path.join(bundle, member));
  return member === CONFIG ? Buffer.from(relocateConfiguration(bytes, target))
    : member === EXTENSION_REGISTRY ? Buffer.from(mapExtensionRegistry(bytes, target, true)) : bytes;
}
function restoreOwnedLinks(root: string, links: BundleLink[]): void {
  for (const link of links) {
    const filename = path.join(root, safeRelative(link.path));
    const target = path.join(root, safeRelative(link.target));
    mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    symlinkSync(path.relative(path.dirname(filename), target), filename, lstatSync(target).isDirectory() ? "dir" : "file");
  }
}
function excludeNativeSessions(db: DatabaseSync): void {
  // Continuations are executable native resume/fork state, not Chat or PM history.
  // This database is the private export snapshot; the source is read-only.
  db.exec("DELETE FROM records WHERE namespace IN ('provider:t3code:continuations', 'chat:provider-bindings')");
  const update = db.prepare("UPDATE records SET value = ? WHERE namespace = ? AND key = ?");
  for (const row of db.prepare("SELECT namespace, key, value FROM records WHERE namespace IN ('chat:threads', 'chat:generations', 'durable:runs')").all()) {
    const value = parseObject(String(row.value));
    delete value.nativeSession;
    if (row.namespace === "chat:threads") {
      for (const key of ["nativeMessageId", "nativeSystemPrompt", "nativeScope", "nativeEnvironment", "pendingFork", "pendingForkScope", "pendingForkEnvironment"])
        delete value[key];
    }
    if (row.namespace === "durable:runs" && Array.isArray(value.steps)) {
      value.steps = value.steps.map((step) => {
        const portable = { ...object(step) };
        delete portable.nativeSession;
        return portable;
      });
    }
    update.run(JSON.stringify(value), row.namespace!, row.key!);
  }
}
/** A portable copy never revives external access or a nonportable live App context. */
function revokeCopiedMcpAuthority(db: DatabaseSync): void {
  db.exec("DELETE FROM records WHERE namespace IN ('mcp:codes', 'mcp:tokens', 'mcp:consents', 'mcp-app-model-context-v1')");
  const revokedAt = new Date().toISOString();
  const update = db.prepare("UPDATE records SET value = ? WHERE namespace = 'mcp:grants' AND key = ?");
  for (const row of db.prepare("SELECT key, value FROM records WHERE namespace = 'mcp:grants'").all()) {
    const grant = parseObject(String(row.value));
    if (!Number.isSafeInteger(grant.version) || Number(grant.version) < 1 || Number(grant.version) >= Number.MAX_SAFE_INTEGER)
      throw new Error("Invalid MCP grant version; backup refused.");
    update.run(JSON.stringify({ ...grant, revokedAt, version: Number(grant.version) + 1 }), row.key!);
  }
}
function privateBundle(root: string): void {
  assertPrivatePath(root);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const filename = path.join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Backup refuses symbolic links.");
    if (entry.isDirectory()) privateBundle(filename);
    else assertPrivatePath(filename);
  }
}

/** Filesystem-only private bundle. Never registered as an HTTP route. */
export async function createAgentBackup(options: { source: string; bundle: string; secrets: SecretPolicy; stopped: boolean }): Promise<AgentBackupManifest> {
  if (!options.stopped) throw new Error("Explicit --stopped maintenance acknowledgement is required.");
  if (options.secrets !== "include" && options.secrets !== "exclude") throw new Error("Explicit --secrets include|exclude policy is required.");
  const source = directory(options.source);
  const bundle = safeAbsolute(options.bundle);
  separate(source, bundle);
  if (existsSync(bundle)) throw new Error("Backup destination must not already exist.");
  regular(path.join(source, DATABASE));
  // Check root classification before reading any credentials/home contents.
  for (const name of readdirSync(source)) {
    if (!derivedUsageCache(name) && ![DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, CONFIG, CREDENTIALS, USAGE_SOURCES, CURSOR_USAGE_CACHE, EXTENSIONS, "provider-homes", "provider-private", "provider-attachments", "chat-scratch", "provider-cache", "workspace.lock", "agent-restore.json"].includes(name))
      throw new Error("Unclassified Agent data file found; backup refuses to silently omit persistent data.");
  }
  const release = acquireOfflineLock(source);
  let staging: string | undefined;
  try {
    const sourceState = stoppedSourceState(source, options.secrets);
    const original = new DatabaseSync(path.join(source, DATABASE), { readOnly: true });
    try {
      assertDatabaseOffline(original);
      preflightPersistence(original);
      const sourceInventory = inventoryPersistence(original);
      if (sourceInventory.blockers.length) throw new Error(`Agent backup relationship blockers: ${sourceInventory.blockers.join(", ")}`);
      staging = mkdtempSync(path.join(path.dirname(bundle), ".agent-backup-"));
      makePrivatePath(staging);
      await backup(original, path.join(staging, DATABASE));
    } finally { original.close(); }
    makePrivatePath(path.join(staging!, DATABASE));
    const snapshot = new DatabaseSync(path.join(staging!, DATABASE));
    let sourceIdentity: StoreIdentity;
    let legacyWarnings: string[] = [];
    try {
      registerPersistenceWriter(snapshot);
      snapshot.exec("PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE; DELETE FROM worker_owner;");
      const inventory = inventoryPersistence(snapshot);
      sourceIdentity = initializePersistence(snapshot, { migrationId: "offline-backup-copy-v1", planHash: inventory.fingerprint });
      legacyWarnings = inventory.legacyWarnings;
      revokeCopiedMcpAuthority(snapshot);
      fenceEvaluationCopy(snapshot, sourceIdentity);
      if (options.secrets === "exclude") excludeNativeSessions(snapshot);
      snapshot.exec("COMMIT;");
    } finally { snapshot.close(); }
    let providerInstances = 0;
    if (existsSync(path.join(source, CONFIG))) {
      const config = normalizedConfiguration(readJson(path.join(source, CONFIG)), source, options.secrets);
      providerInstances = validateConfiguration(config).length;
      restrictedWrite(path.join(staging!, CONFIG), json(config));
    }
    if (existsSync(path.join(source, USAGE_SOURCES))) {
      const sources = normalizedUsageSources(readJson(path.join(source, USAGE_SOURCES)), options.secrets);
      restrictedWrite(path.join(staging!, USAGE_SOURCES), json(sources));
    }
    if (options.secrets === "include") {
      if (existsSync(path.join(source, CREDENTIALS))) copyRestricted(path.join(source, CREDENTIALS), path.join(staging!, CREDENTIALS));
      if (existsSync(path.join(source, CURSOR_USAGE_CACHE))) copyRestricted(path.join(source, CURSOR_USAGE_CACHE), path.join(staging!, CURSOR_USAGE_CACHE));
    }
    // Attachments and chat scratch are durable private conversation data, not
    // credentials. External workspace directories remain references only.
    const links: BundleLink[] = [];
    for (const name of options.secrets === "include"
      ? ["provider-homes", "provider-private", "provider-attachments", "chat-scratch", EXTENSIONS] : ["provider-attachments", "chat-scratch"]) {
      const root = path.join(source, name);
      if (!existsSync(root)) continue;
      await copyOwnedTree(source, staging!, name, links);
    }
    const files = walk(staging!).map((relative) => {
      safeRelative(relative);
      const bytes = readFileSync(path.join(staging!, relative));
      return { path: relative, bytes: bytes.length, sha256: sha256(bytes) };
    });
    const manifest: AgentBackupManifest = {
      format: "agent-offline-backup", version: 2, createdAt: new Date().toISOString(), secrets: options.secrets, privateData: true,
      sourceIdentity: sourceIdentity!, relationshipVersion: 1, legacyWarnings,
      coverage: inspectDatabase(path.join(staging!, DATABASE)), providerInstances, files, ...(links.length ? { links } : {}),
      exclusions: ["PM database, Markdown, PM attachments and user project/source files (use the existing PM backup separately)",
        ".env.agent and all process/global environment, browser cookies/preferences, external/global provider homes",
        "workspace.lock and worker_owner execution ownership; provider probe observations",
        "rebuildable provider-cache probes, transcript/database usage scan caches and interrupted atomic-write temporary files",
        "MCP OAuth codes/tokens/consent challenges and live App context; copied client grants retain audit metadata but are revoked in both secret modes and require fresh consent",
        "Collected evaluation observations and derived denominators are omitted in both modes; minimal deletion/epoch fences remain, sampling policies are OFF and release observation windows invalidated",
        "Extension project decryption key PM_AUTOMATION_INTEGRATIONS_KEY remains deployment-owned and must match the separate PM restore; native context bindings require explicit rebind after restore; external native roots/Unified Skills outside Agent data are references only",
        ...(options.secrets === "exclude" ? ["providers.json, provider-private credential/identity store, all provider home contents, instance env and native config secrets/endpoints/executable/argument overrides; all cc-switch encrypted definitions, native encryption key, registry, Skills and backups are omitted together; native resume/fork references are cleared; providers remain disabled until explicitly reconfigured and enabled; hub management keys are removed and hubs disabled"] : [])],
    };
    if (stoppedSourceState(source, options.secrets).fingerprint !== sourceState.fingerprint)
      throw new Error("Agent source changed inside the stopped backup barrier; no complete bundle was published.");
    restrictedWrite(path.join(staging!, "manifest.json"), json(manifest));
    privateBundle(staging!);
    // Rename only after the bundle has been verified. An existing destination is never replaced.
    if (existsSync(bundle)) throw new Error("Backup destination appeared during maintenance; refusing overwrite.");
    renameSync(staging!, bundle);
    staging = undefined;
    return manifest;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
    release();
  }
}

function loadBundle(value: string): { root: string; manifest: AgentBackupManifest } {
  const root = directory(value);
  privateBundle(root);
  const parsed = readJson(path.join(root, "manifest.json"));
  if (parsed.format !== "agent-offline-backup" || parsed.version !== 1 && parsed.version !== 2 || parsed.privateData !== true
    || !["include", "exclude"].includes(String(parsed.secrets)) || !Array.isArray(parsed.files)
    || !Array.isArray(parsed.exclusions) || !Number.isSafeInteger(parsed.providerInstances)) throw new Error("Unsupported Agent backup manifest.");
  const manifest = parsed as AgentBackupManifest;
  if (manifest.version === 2 && (!manifest.sourceIdentity || manifest.relationshipVersion !== 1)) throw new Error("Backup is missing its persistence relationship contract.");
  const paths = new Set<string>();
  for (const entry of manifest.files) {
    const member = object(entry);
    const relative = safeRelative(member.path);
    if (paths.has(relative) || !Number.isSafeInteger(member.bytes) || Number(member.bytes) < 0
      || typeof member.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(member.sha256)) throw new Error("Invalid backup member.");
    paths.add(relative);
    const bytes = readFileSync(path.join(root, relative));
    if (bytes.length !== member.bytes || sha256(bytes) !== member.sha256) throw new Error("Backup file checksum verification failed.");
    if (manifest.secrets === "exclude" && (relative === CREDENTIALS || relative === CURSOR_USAGE_CACHE || relative.startsWith("provider-homes/") || relative.startsWith("provider-private/") || relative.startsWith("cc-switch/")))
      throw new Error("Credential-excluded bundle contains credential files.");
  }
  if (manifest.links !== undefined && !Array.isArray(manifest.links)) throw new Error("Invalid owned Skills link inventory.");
  const linkPaths = new Set<string>();
  for (const raw of manifest.links ?? []) {
    const link = object(raw), member = safeRelative(link.path), target = safeRelative(link.target);
    const ownedMember = member.startsWith("cc-switch/") || member.startsWith("provider-homes/") && member.split("/").includes("skills");
    if (manifest.secrets !== "include" || !ownedMember || !(target.startsWith("cc-switch/") || target.startsWith("provider-homes/"))
      || member === target || paths.has(member) || linkPaths.has(member)
      || [...linkPaths].some(other => member.startsWith(other + "/") || other.startsWith(member + "/"))
      || [...paths].some(file => file.startsWith(member + "/"))
      || ![...paths].some(file => file === target || file.startsWith(target + "/"))) throw new Error("Unsafe owned Skills link inventory.");
    linkPaths.add(member);
  }
  if (paths.has(EXTENSION_REGISTRY)) mapExtensionRegistry(readFileSync(path.join(root, EXTENSION_REGISTRY)), path.join(os.tmpdir(), "agent-restore-verification-only"), true);
  if (!paths.has(DATABASE)) throw new Error("Backup is missing its database.");
  const actual = walk(root).filter((relative) => relative !== "manifest.json");
  if (actual.length !== paths.size || actual.some((relative) => !paths.has(relative))) throw new Error("Backup contains unlisted files.");
  const actualCoverage = inspectDatabase(path.join(root, DATABASE));
  const copied = new DatabaseSync(path.join(root, DATABASE), { readOnly: true });
  try {
    if (manifest.sourceIdentity && JSON.stringify(getStoreIdentity(copied)) !== JSON.stringify(manifest.sourceIdentity)) throw new Error("Backup Store identity differs from manifest.");
    if (copied.prepare("SELECT 1 FROM records WHERE namespace IN ('mcp:codes','mcp:tokens','mcp:consents','mcp-app-model-context-v1') LIMIT 1").get())
      throw new Error("Backup contains live nonportable MCP/App authority.");
    for (const row of copied.prepare("SELECT value FROM records WHERE namespace='mcp:grants'").iterate())
      if (!parseObject(String(row.value)).revokedAt) throw new Error("Copied MCP grants must be revoked.");
    if (copied.prepare("SELECT 1 FROM records WHERE namespace=? LIMIT 1").get(EVALUATION_NAMESPACES.admissions))
      throw new Error("Portable backups must not retain collected evaluation observations.");
    for (const row of copied.prepare("SELECT value FROM records WHERE namespace=?").iterate(EVALUATION_NAMESPACES.policies))
      if (parseObject(String(row.value)).enabled !== false) throw new Error("Copied sampling policies must be OFF.");
    if (manifest.secrets === "exclude") {
      if (copied.prepare("SELECT 1 FROM records WHERE namespace IN ('provider:t3code:continuations','chat:provider-bindings') LIMIT 1").get())
        throw new Error("Credential-excluded backup retains executable native continuations or provider bindings.");
      for (const row of copied.prepare("SELECT namespace,value FROM records WHERE namespace IN ('chat:threads','chat:generations','durable:runs')").iterate()) {
        const value = parseObject(String(row.value));
        if ("nativeSession" in value || row.namespace === "chat:threads" && ["nativeMessageId", "nativeSystemPrompt", "nativeScope", "nativeEnvironment", "pendingFork", "pendingForkScope", "pendingForkEnvironment"].some(field => field in value) ||
            row.namespace === "durable:runs" && Array.isArray(value.steps) && value.steps.some(step => "nativeSession" in object(step)))
          throw new Error("Credential-excluded backup retains native execution references.");
      }
    }
  } finally { copied.close(); }
  if (JSON.stringify(actualCoverage) !== JSON.stringify(manifest.coverage)) throw new Error("Backup durable data coverage verification failed.");
  const config = paths.has(CONFIG) ? readJson(path.join(root, CONFIG)) : null;
  if ((config ? validateConfiguration(config).length : 0) !== manifest.providerInstances) throw new Error("Backup Provider configuration verification failed.");
  if (paths.has(USAGE_SOURCES)) {
    const sources = readJson(path.join(root, USAGE_SOURCES));
    const normalized = normalizedUsageSources(sources, manifest.secrets);
    if (manifest.secrets === "exclude" && JSON.stringify(sources) !== JSON.stringify(normalized))
      throw new Error("Credential-excluded usage sources contain secrets or enabled hubs.");
  }
  if (config) {
    relocateConfiguration(readFileSync(path.join(root, CONFIG)), path.join(os.tmpdir(), "agent-restore-verification-only"));
    if (manifest.secrets === "exclude") {
      for (const instance of validateConfiguration(config)) {
        if (Object.keys(object(instance.env)).length
          || (instance.envSensitivity !== undefined && Object.keys(object(instance.envSensitivity)).length)
          || ["environment", "apiKeyEnv", "baseUrl", "executable", "observations", "cliHome"].some((key) => key in instance))
          throw new Error("Credential-excluded configuration contains excluded fields.");
        if (getNativeProviderAdapter(String(instance.driver)) && instance.enabled !== false)
          throw new Error("Credential-excluded native providers must remain explicitly disabled.");
        if (instance.config !== undefined && Object.keys(object(instance.config)).some((key) => excludedConfigField(String(instance.driver), key)))
          throw new Error("Credential-excluded native configuration contains excluded fields.");
      }
    }
  }
  return { root, manifest };
}
function compareTarget(bundle: string, target: string, manifest: AgentBackupManifest): Coverage {
  const expected = new Set(manifest.files.map((entry) => entry.path));
  assertPrivatePath(target);
  for (const relative of walk(target, "", manifest.links ?? [])) {
    if (relative === "workspace.lock" || relative === "agent-restore.json") continue;
    if (!expected.has(relative)) throw new Error("Restore target contains unverified files.");
  }
  for (const entry of manifest.files) {
    const filename = path.join(target, safeRelative(entry.path));
    regular(filename);
    assertPrivatePath(filename);
    if (entry.path === DATABASE) continue; // SQLite physical pages change when the restored identity is allocated; records are checked below.
    const bytes = readFileSync(filename);
    const expectedHash = sha256(restoredBytes(bundle, entry.path, target));
    if (sha256(bytes) !== expectedHash) throw new Error("Restored file verification failed.");
  }
  for (const link of manifest.links ?? []) {
    const filename = path.join(target, link.path);
    if (!lstatSync(filename).isSymbolicLink() || !samePath(path.resolve(path.dirname(filename), readlinkSync(filename)), path.join(target, link.target)))
      throw new Error("Restored owned Skills link verification failed.");
  }
  const result = inspectDatabase(path.join(target, DATABASE), manifest.sourceIdentity ?? null);
  if (JSON.stringify(result) !== JSON.stringify(manifest.coverage)) throw new Error("Restored histories/settings verification failed.");
  return result;
}

export function restoreAgentBackup(options: { bundle: string; target: string; stopped: boolean }): Coverage {
  if (!options.stopped) throw new Error("Explicit --stopped maintenance acknowledgement is required.");
  const { root, manifest } = loadBundle(options.bundle);
  const target = safeAbsolute(options.target);
  separate(root, target);
  if (existsSync(target)) {
    directory(target);
    if (readdirSync(target).length !== 0) throw new Error("Restore target must be a separate empty directory. Existing data was not changed.");
  } else { mkdirSync(target, { mode: 0o700 }); makePrivatePath(target); }
  const targetIdentity = directoryIdentity(target);
  const release = acquireOfflineLock(target);
  let locked = true;
  let staging: string | undefined;
  try {
    staging = mkdtempSync(path.join(path.dirname(target), ".agent-restore-"));
    makePrivatePath(staging);
    for (const entry of manifest.files) {
      const relative = safeRelative(entry.path);
      if (relative === CONFIG || relative === EXTENSION_REGISTRY) {
        mkdirSync(path.dirname(path.join(staging, relative)), { recursive: true, mode: 0o700 });
        restrictedWrite(path.join(staging, relative), Buffer.from(restoredBytes(root, relative, target)).toString("utf8"));
      } else copyRestricted(path.join(root, relative), path.join(staging, relative));
    }
    // Create only application-owned directories. External native homes remain untouched.
    if (existsSync(path.join(staging, CONFIG))) {
      for (const instance of validateConfiguration(readJson(path.join(staging, CONFIG)))) {
        if (!getNativeProviderAdapter(String(instance.driver))) continue;
        const nativeConfig = instance.config === undefined ? {} : object(instance.config);
        const homes = [path.join(target, "provider-homes", String(instance.instanceId)), instance.cliHome, nativeConfig.homePath, nativeConfig.shadowHomePath];
        for (const home of homes) {
          if (typeof home !== "string" || !home) continue;
          const relative = path.relative(target, home);
          if (!relative.startsWith(`provider-homes${path.sep}`) || relative.split(path.sep).includes("..")) continue;
          mkdirSync(path.join(staging, relative), { recursive: true, mode: 0o700 });
        }
      }
    }
    // Staging config is already mapped to final target; compare it against that explicit mapping.
    for (const entry of manifest.files) {
      const bytes = readFileSync(path.join(staging, entry.path));
      const expectedHash = sha256(restoredBytes(root, entry.path, target));
      if (sha256(bytes) !== expectedHash) throw new Error("Isolated restore verification failed.");
    }
    const restored = inspectDatabase(path.join(staging, DATABASE));
    if (JSON.stringify(restored) !== JSON.stringify(manifest.coverage)) throw new Error("Restored histories/settings verification failed.");
    const restoredDb = new DatabaseSync(path.join(staging, DATABASE));
    let restoredIdentity: StoreIdentity;
    try {
      restoredDb.exec("BEGIN IMMEDIATE");
      restoredIdentity = restorePersistenceIdentity(restoredDb);
      restoredDb.exec("COMMIT");
    } finally { restoredDb.close(); }
    const restoredCoverage = inspectDatabase(path.join(staging, DATABASE), manifest.sourceIdentity ?? null);
    if (JSON.stringify(restoredCoverage) !== JSON.stringify(manifest.coverage)) throw new Error("Restore identity allocation changed historical records.");
    restrictedWrite(path.join(staging, "agent-restore.json"), json({ format: "agent-isolated-restore", version: 1,
      restoredAt: restoredIdentity!.restoredAt, storeId: restoredIdentity!.storeId, sourceStoreId: restoredIdentity!.sourceStoreId,
      restoreEpoch: restoredIdentity!.restoreEpoch, executionFenced: true, secrets: manifest.secrets, requiresLogin: manifest.secrets === "exclude",
      backupManifestSha256: sha256(readFileSync(path.join(root, "manifest.json"))), exclusions: manifest.exclusions }));
    privateBundle(staging);
    restoreOwnedLinks(staging, manifest.links ?? []);
    release(); locked = false;
    if (readdirSync(target).length !== 0) throw new Error("Restore target changed during maintenance; refusing overwrite.");
    if (!sameFileIdentity(targetIdentity, directoryIdentity(target))) throw new Error("Restore target directory was replaced during maintenance.");
    // Windows rename cannot replace even an empty directory. rmdir is deliberately
    // nonrecursive: concurrent content is never removed, and rename refuses any
    // destination created after the empty-directory removal.
    if (process.platform === "win32") rmdirSync(target);
    renameSync(staging, target); staging = undefined;
    return restored;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
    if (locked) release();
  }
}

export function verifyAgentBackup(options: { bundle: string; target?: string; stopped: boolean }): Coverage {
  if (!options.stopped) throw new Error("Explicit --stopped maintenance acknowledgement is required.");
  const { root, manifest } = loadBundle(options.bundle);
  if (!options.target) return manifest.coverage;
  const target = directory(options.target);
  separate(root, target);
  const release = acquireOfflineLock(target);
  try { return compareTarget(root, target, manifest); }
  finally { release(); }
}

export type AgentStoppedState = { fingerprint: string; storeId: string | null; restoreEpoch: number | null };
function stoppedSourceState(root: string, secrets: SecretPolicy): AgentStoppedState {
  const db = new DatabaseSync(path.join(root, DATABASE), { readOnly: true });
  let inventory: PersistenceInventory;
  try {
    assertDatabaseOffline(db); preflightPersistence(db); inventory = inventoryPersistence(db);
    if (inventory.blockers.length) throw new Error(`Stopped Agent inventory is blocked: ${inventory.blockers.join(", ")}`);
  } finally { db.close(); }
  const hash = createHash("sha256").update(inventory.fingerprint);
  function visit(relative: string): void {
    const filename = path.join(root, relative), info = lstatSync(filename);
    if (info.isSymbolicLink()) { const link = ownedSkillLink(root, relative); hash.update(JSON.stringify(link)); return; }
    if (info.isDirectory()) {
      hash.update(JSON.stringify(["directory", relative]));
      for (const name of readdirSync(filename).sort()) {
        if (!safePathComponent(name)) throw new Error("Unsafe stopped Agent data member.");
        visit(relative ? `${relative}/${name}` : name);
      }
    } else {
      regular(filename);
      hash.update(JSON.stringify([relative, info.size])).update(readFileSync(filename));
    }
  }
  for (const name of readdirSync(root).sort()) {
    if ([DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, "workspace.lock", "provider-cache"].includes(name) || derivedUsageCache(name)) continue;
    if (![CONFIG, CREDENTIALS, USAGE_SOURCES, CURSOR_USAGE_CACHE, EXTENSIONS, "provider-homes", "provider-private", "provider-attachments", "chat-scratch", "agent-restore.json"].includes(name))
      throw new Error("Unclassified Agent data blocks a complete stopped recovery set.");
    if (secrets === "exclude" && [CREDENTIALS, CURSOR_USAGE_CACHE, EXTENSIONS, "provider-homes", "provider-private"].includes(name)) continue;
    visit(name);
  }
  return { fingerprint: hash.digest("hex"), storeId: inventory.store?.storeId ?? null, restoreEpoch: inventory.store?.restoreEpoch ?? null };
}
/** The caller must attest that every included writer remains stopped for the entire enclosing barrier. */
export function captureAgentStoppedState(source: string, stopped: boolean, secrets: SecretPolicy = "include"): AgentStoppedState {
  if (!stopped) throw new Error("Explicit stopped acknowledgement is required.");
  const root = directory(source), release = acquireOfflineLock(root);
  try { return stoppedSourceState(root, secrets); } finally { release(); }
}
