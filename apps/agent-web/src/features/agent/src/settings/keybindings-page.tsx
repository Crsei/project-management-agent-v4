import { useRef, useState } from "react";
import { Button } from "@pm/ui/base/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@pm/ui/base/dialog";
import { useAgentText, type AgentText } from "../i18n";
import {
  COMPOSER_SHORTCUT_ACTIONS, conflictingActions, formatShortcutChord, normalizeShortcutChord, rebindComposerKeymap,
  resetComposerKeymapBinding, resolveComposerKeymap, type ComposerShortcutAction,
} from "../chat/composer-shortcuts";
import { setChatBrowserPreferences, useChatBrowserPreferences } from "./browser-preferences";
import { FIXED_SHORTCUT_ROWS, composerShortcutLabels, useShortcutRecorder } from "./input-preferences";
import {
  KEYBINDINGS_FILE_VERSION, parseKeybindingsText, serializeKeybindingsFile, type KeybindingsImportError,
} from "./keybindings-io";
import { SettingsNotice, SettingsSection } from "./settings-layout";

function actionLabel(action: ComposerShortcutAction, t: AgentText): string {
  return t(...composerShortcutLabels[action]);
}

function describeImportError(error: KeybindingsImportError, t: AgentText): string {
  switch (error.kind) {
    case "not-json":
      return t("文件不是有效的 JSON。", "The file is not valid JSON.");
    case "version":
      return t(
        `不支持的文件版本「${String(error.version)}」；需要版本 ${KEYBINDINGS_FILE_VERSION}。`,
        `Unsupported file version "${String(error.version)}"; expected version ${KEYBINDINGS_FILE_VERSION}.`,
      );
    case "document":
      return t("文件必须是包含 version 与 bindings 的 JSON 对象。", "The file must be a JSON object with version and bindings.");
    case "bindings":
      return t("bindings 必须是快捷键对象。", "bindings must be a shortcut object.");
    case "unknown-action":
      return t(`未知的快捷键动作「${error.action}」。`, `Unknown shortcut action "${error.action}".`);
    case "invalid-chord":
      return t(
        `「${actionLabel(error.action, t)}」的组合键无效：请使用修饰键，或 Tab / Enter / 方向键等不输入字符的键。`,
        `The chord for "${actionLabel(error.action, t)}" is invalid: use a modifier, or a key that types nothing such as Tab, Enter or an arrow key.`,
      );
    case "duplicate-chord":
      return t(
        `快捷键 ${formatShortcutChord(error.chord)} 重复绑定到「${error.actions.map(action => actionLabel(action, t)).join(t("、", ", "))}」。`,
        `Chord ${formatShortcutChord(error.chord)} is bound to more than one action: "${error.actions.map(action => actionLabel(action, t)).join(", ")}".`,
      );
    case "conflict":
      return t(
        `快捷键 ${formatShortcutChord(error.chord)} 与「${error.actions.map(action => actionLabel(action, t)).join(t("、", ", "))}」冲突。`,
        `Chord ${formatShortcutChord(error.chord)} conflicts with "${error.actions.map(action => actionLabel(action, t)).join(", ")}".`,
      );
  }
}

export default function KeybindingsPage() {
  const t = useAgentText();
  const { preferences, storageError } = useChatBrowserPreferences();
  const keymap = resolveComposerKeymap(preferences.composerKeymap, preferences.sendShortcut);
  const [error, setError] = useState<string>();
  const [conflict, setConflict] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const clearMessages = () => {
    setError(undefined);
    setConflict(undefined);
    setNotice(undefined);
  };

  const applyChord = (action: ComposerShortcutAction, chord: string): boolean => {
    clearMessages();
    const normalized = normalizeShortcutChord(chord);
    if (!normalized) {
      setError(t("这个组合无法绑定：请使用修饰键，或 Tab / Enter / 方向键等不输入字符的键。", "That chord cannot be bound: use a modifier, or a key that types nothing such as Tab, Enter or an arrow key."));
      return false;
    }
    const result = rebindComposerKeymap(preferences.composerKeymap, keymap, action, normalized);
    if ("conflict" in result) {
      const labels = result.conflict.map(other => actionLabel(other, t)).join(t("、", ", "));
      setConflict(t(`与「${labels}」冲突，先改掉那一项。`, `Conflicts with "${labels}"; rebind that one first.`));
      return false;
    }
    setChatBrowserPreferences({ composerKeymap: result.overrides });
    if (result.swapped) setNotice(t(`已与「${actionLabel(result.swapped, t)}」交换快捷键。`, `Swapped shortcuts with "${actionLabel(result.swapped, t)}".`));
    return true;
  };
  const clearChord = (action: ComposerShortcutAction) => {
    setRecording(null);
    clearMessages();
    setChatBrowserPreferences({ composerKeymap: resetComposerKeymapBinding(preferences.composerKeymap, action) });
  };
  const { recording, setRecording } = useShortcutRecorder(applyChord, clearChord);
  const conflicts = new Set(COMPOSER_SHORTCUT_ACTIONS.filter(action => conflictingActions(keymap, action, keymap[action]).length));
  const hasOverrides = COMPOSER_SHORTCUT_ACTIONS.some(action => preferences.composerKeymap[action] !== undefined);

  const exportBindings = () => {
    setRecording(null);
    clearMessages();
    const blob = new Blob([serializeKeybindingsFile(preferences.composerKeymap)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "agent-keybindings.json";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(t("已导出当前快捷键覆盖项。", "Exported the current shortcut overrides."));
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    clearMessages();
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError(t("无法读取所选文件。", "The selected file could not be read."));
      return;
    }
    const result = parseKeybindingsText(text, preferences.sendShortcut);
    if (!result.ok) {
      // Validation is all-or-nothing: the current bindings stay untouched.
      setError(describeImportError(result.error, t));
      return;
    }
    setChatBrowserPreferences({ composerKeymap: result.overrides });
    setNotice(result.actions.length
      ? t(`已导入 ${result.actions.length} 个快捷键绑定。`, `Imported ${result.actions.length} shortcut binding(s).`)
      : t("导入的绑定为空，已恢复全部默认快捷键。", "The imported binding set was empty, so all shortcuts are back to their defaults."));
  };

  const resetAll = () => {
    clearMessages();
    setChatBrowserPreferences({ composerKeymap: {} });
    setConfirmResetAll(false);
    setNotice(t("已恢复全部输入区快捷键的默认绑定。", "All composer shortcuts were restored to their defaults."));
  };

  return <div className="settings-general">
    <SettingsSection title={t("输入区快捷键", "Composer shortcuts")} scope="browser">
      <div className="agent-shortcuts">
        <dl>
          {COMPOSER_SHORTCUT_ACTIONS.map(action => <div key={action} data-setting-key={`input-shortcut-${action}`}>
            <dt>{t(...composerShortcutLabels[action])}</dt>
            <dd className="inline-flex items-center gap-2">
              <kbd>{recording === action ? t("按下新的组合键…", "Press the new chord…") : formatShortcutChord(keymap[action])}</kbd>
              <button type="button" className="text-xs underline" aria-label={t(`更改「${actionLabel(action, t)}」快捷键`, `Change ${actionLabel(action, t)} shortcut`)} onClick={() => { clearMessages(); setRecording(action); }}>{t("更改", "Change")}</button>
              {preferences.composerKeymap[action] && <button type="button" className="text-xs underline" aria-label={t(`将「${actionLabel(action, t)}」恢复默认`, `Reset ${actionLabel(action, t)} to its default`)} onClick={() => clearChord(action)}>{t("恢复默认", "Reset")}</button>}
            </dd>
          </div>)}
        </dl>
        {recording && <p role="status">{t("按 Esc 取消；按 Backspace 恢复默认。", "Press Esc to cancel; press Backspace to restore the default.")}</p>}
        {notice && <SettingsNotice kind="success">{notice}</SettingsNotice>}
        {error && <SettingsNotice kind="error">{error}</SettingsNotice>}
        {conflict && <SettingsNotice kind="error">{conflict}</SettingsNotice>}
        {conflicts.size > 0 && !conflict && <SettingsNotice kind="error">{t("有快捷键重复绑定，编辑器按动作顺序取第一个匹配项。请改掉重复项。", "Two composer shortcuts share a chord; the editor takes the first matching action. Rebind the duplicate.")}</SettingsNotice>}
        {storageError && <SettingsNotice kind="error">{storageError}</SettingsNotice>}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={exportBindings}>{t("导出 JSON", "Export JSON")}</Button>
        <Button variant="outline" size="sm" onClick={() => { setRecording(null); clearMessages(); fileInput.current?.click(); }}>{t("导入 JSON", "Import JSON")}</Button>
        <Button variant="outline" size="sm" disabled={!hasOverrides} onClick={() => { setRecording(null); clearMessages(); setConfirmResetAll(true); }}>{t("全部恢复默认", "Reset all")}</Button>
        <input ref={fileInput} hidden type="file" accept="application/json,.json" onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void importFile(file); }} />
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t("导入文件只包含明确改过的绑定，并会替换当前的自定义绑定；文件必须版本为 1、动作已知、组合键有效且无重复或冲突，否则不会改动当前绑定。", "An import file contains only explicitly rebound actions and replaces the current custom bindings. It must use version 1, known actions, valid chords, and no duplicates or conflicts; otherwise the current bindings are left untouched.")}</p>
    </SettingsSection>

    <SettingsSection title={t("固定快捷键", "Fixed shortcuts")}>
      <div className="agent-shortcuts">
        <dl>
          {FIXED_SHORTCUT_ROWS.map(([zh, en, keys]) => <div key={keys}><dt>{t(zh, en)}</dt><dd><kbd>{keys}</kbd></dd></div>)}
        </dl>
        <p>{t("以下快捷键固定在应用各处，不能在此页修改。", "These shortcuts are fixed across the app and cannot be changed here.")}</p>
      </div>
    </SettingsSection>

    <Dialog open={confirmResetAll} onOpenChange={setConfirmResetAll}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("恢复全部默认快捷键？", "Reset all shortcut bindings?")}</DialogTitle>
          <DialogDescription>{t("这会移除所有自定义输入区快捷键，恢复为默认绑定；固定快捷键不受影响。", "This removes every custom composer keybinding and restores the defaults. Fixed shortcuts are unaffected.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmResetAll(false)}>{t("取消", "Cancel")}</Button>
          <Button onClick={resetAll}>{t("恢复默认", "Reset all")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
