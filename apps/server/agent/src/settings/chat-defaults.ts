import {
  UNSELECTED_THREAD_SETTINGS,
  type ChatDefaultSelection,
  type ChatDefaultsResponse,
} from "@agent-workspace/contracts/settings";
import { resolveCatalogModel, resolveProviderModelOptions } from "../providers/catalog.ts";
import { getStoredInstance } from "../providers/instances.ts";
import { listRecords } from "../durable/store.ts";
import type { ThreadMetadata } from "../durable/threads.ts";

/** Most recent thread that still resolves against an enabled Provider model catalog. */
export function readLastUsedSelection(): ChatDefaultSelection | null {
  const threads = listRecords<ThreadMetadata>("chat:threads")
    .filter((thread) => !thread.deleted && !thread.sessionCutover
      && thread.settings.providerInstanceId.trim() && thread.settings.model.trim())
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  for (const thread of threads) {
    const { providerInstanceId, model, modelOptions, interactionMode } = thread.settings;
    const instance = getStoredInstance(providerInstanceId);
    if (!instance?.enabled) continue;
    try {
      resolveCatalogModel(providerInstanceId, model);
      resolveProviderModelOptions(providerInstanceId, model, modelOptions);
    } catch {
      continue;
    }
    return {
      providerInstanceId,
      model,
      ...(modelOptions ? { modelOptions } : {}),
      ...(interactionMode ? { interactionMode } : {}),
    };
  }
  return null;
}

/** New sessions always derive their seed from the most recent valid Session. */
export function getChatDefaults(): ChatDefaultsResponse {
  return { selection: readLastUsedSelection() };
}

/** Copy once at thread creation; later Session changes never rewrite saved threads. */
export function newThreadSettingsSnapshot() {
  return { settings: { ...UNSELECTED_THREAD_SETTINGS, ...readLastUsedSelection() } };
}
