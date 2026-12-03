import {
  COMPOSER_SHORTCUT_ACTIONS,
  findComposerKeymapConflicts,
  normalizeShortcutChord,
  resolveComposerKeymap,
  type ComposerKeymapOverrides,
  type ComposerShortcutAction,
} from "../chat/composer-shortcuts.ts";

export const KEYBINDINGS_FILE_VERSION = 1;

export type KeybindingsFile = {
  version: typeof KEYBINDINGS_FILE_VERSION;
  /** Only the actions the user explicitly rebound, spelled as canonical chords. */
  bindings: ComposerKeymapOverrides;
};

export type KeybindingsImportError =
  | { kind: "not-json" }
  | { kind: "version"; version: unknown }
  | { kind: "document" }
  | { kind: "bindings" }
  | { kind: "unknown-action"; action: string }
  | { kind: "invalid-chord"; action: ComposerShortcutAction }
  | { kind: "duplicate-chord"; chord: string; actions: ComposerShortcutAction[] }
  | { kind: "conflict"; chord: string; actions: ComposerShortcutAction[] };

export type KeybindingsImportResult =
  | { ok: true; overrides: ComposerKeymapOverrides; actions: ComposerShortcutAction[] }
  | { ok: false; error: KeybindingsImportError };

function isComposerAction(value: string): value is ComposerShortcutAction {
  return (COMPOSER_SHORTCUT_ACTIONS as readonly string[]).includes(value);
}

/** Build the exported document from stored overrides, dropping stale or malformed entries. */
export function buildKeybindingsFile(overrides: ComposerKeymapOverrides | undefined): KeybindingsFile {
  const bindings: ComposerKeymapOverrides = {};
  if (overrides) {
    for (const action of COMPOSER_SHORTCUT_ACTIONS) {
      const chord = normalizeShortcutChord(overrides[action]);
      if (chord) bindings[action] = chord;
    }
  }
  return { version: KEYBINDINGS_FILE_VERSION, bindings };
}

export function serializeKeybindingsFile(overrides: ComposerKeymapOverrides | undefined): string {
  return `${JSON.stringify(buildKeybindingsFile(overrides), null, 2)}\n`;
}

/**
 * Validate and normalize an imported document. Nothing is applied unless every
 * binding is known, canonical, unique, and free of conflicts with the defaults
 * derived from the current send preference.
 */
export function parseKeybindingsFile(input: unknown, sendShortcut: "enter" | "ctrlEnter"): KeybindingsImportResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: { kind: "document" } };
  const file = input as { version?: unknown; bindings?: unknown };
  if (file.version !== KEYBINDINGS_FILE_VERSION) return { ok: false, error: { kind: "version", version: file.version } };
  const { bindings } = file;
  if (typeof bindings !== "object" || bindings === null || Array.isArray(bindings)) return { ok: false, error: { kind: "bindings" } };

  const overrides: ComposerKeymapOverrides = {};
  const actionsByChord = new Map<string, ComposerShortcutAction[]>();
  for (const [rawAction, rawChord] of Object.entries(bindings as Record<string, unknown>)) {
    if (!isComposerAction(rawAction)) return { ok: false, error: { kind: "unknown-action", action: rawAction } };
    const chord = typeof rawChord === "string" ? normalizeShortcutChord(rawChord) : undefined;
    if (!chord) return { ok: false, error: { kind: "invalid-chord", action: rawAction } };
    overrides[rawAction] = chord;
    actionsByChord.set(chord, [...(actionsByChord.get(chord) ?? []), rawAction]);
  }

  const duplicate = [...actionsByChord].find(([, actions]) => actions.length > 1);
  if (duplicate) return { ok: false, error: { kind: "duplicate-chord", chord: duplicate[0], actions: duplicate[1] } };

  const conflict = findComposerKeymapConflicts(resolveComposerKeymap(overrides, sendShortcut))[0];
  if (conflict) return { ok: false, error: { kind: "conflict", chord: conflict.chord, actions: conflict.actions } };

  return {
    ok: true,
    overrides,
    actions: COMPOSER_SHORTCUT_ACTIONS.filter(action => overrides[action] !== undefined),
  };
}

export function parseKeybindingsText(text: string, sendShortcut: "enter" | "ctrlEnter"): KeybindingsImportResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: { kind: "not-json" } };
  }
  return parseKeybindingsFile(value, sendShortcut);
}
