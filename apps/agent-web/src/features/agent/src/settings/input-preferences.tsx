import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAgentText } from "../i18n";
import { SettingsNotice, SettingsSection } from "./settings-layout";
import { setChatBrowserPreferences, useChatBrowserPreferences } from "./browser-preferences";
import { RadixSelect } from "@pm/ui/radix/radix-select"
import {
  COMPOSER_SHORTCUT_ACTIONS, formatShortcutChord, resolveComposerKeymap, shortcutChordFromEvent, type ComposerShortcutAction,
} from "../chat/composer-shortcuts";

export const composerShortcutLabels: Record<ComposerShortcutAction, [string, string]> = {
  send: ["发送消息", "Send message"],
  newline: ["输入换行", "Insert line break"],
  steer: ["发送并引导当前回合", "Send and steer the running turn"],
  togglePlan: ["切换计划模式", "Toggle Plan mode"],
};

export const FIXED_SHORTCUT_ROWS: Array<[string, string, string]> = [
  ["当前作用域新建会话", "New session in current scope", "Ctrl / ⌘ + Shift + O"],
  ["搜索已保存会话", "Search saved sessions", "Ctrl / ⌘ + K"],
  ["请求停止当前生成", "Stop current generation", "Ctrl / ⌘ + ."],
  ["切换会话详情", "Toggle session details", "Ctrl / ⌘ + Shift + B"],
  ["切换终端抽屉", "Toggle terminal drawer", "Ctrl / ⌘ + J"],
  ["切换右侧面板", "Toggle right panel", "Ctrl / ⌘ + Alt + B"],
  ["打开快捷键帮助", "Open shortcut help", "?"],
];

/** One press is captured; Escape cancels, Backspace restores the default, and a saved chord closes the recorder. */
export function useShortcutRecorder(onChord: (action: ComposerShortcutAction, chord: string) => boolean, onClear: (action: ComposerShortcutAction) => void) {
  const [recording, setRecording] = useState<ComposerShortcutAction | null>(null);
  useEffect(() => {
    if (!recording) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        setRecording(null);
        return;
      }
      if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        onClear(recording);
        setRecording(null);
        return;
      }
      const chord = shortcutChordFromEvent(event);
      if (!chord) return;
      // Never let a half-recorded chord reach the global shortcut handlers.
      event.preventDefault();
      event.stopPropagation();
      if (onChord(recording, chord)) setRecording(null);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recording, onChord, onClear]);
  return { recording, setRecording };
}

/** Read-only list used by the in-chat shortcut help dialog. */
export function ShortcutCatalog() {
  const t = useAgentText();
  const { preferences } = useChatBrowserPreferences();
  const keymap = resolveComposerKeymap(preferences.composerKeymap, preferences.sendShortcut);
  return <div className="agent-shortcuts">
    <dl>
      {COMPOSER_SHORTCUT_ACTIONS.map(action => <div key={action}><dt>{t(...composerShortcutLabels[action])}</dt><dd><kbd>{formatShortcutChord(keymap[action])}</kbd></dd></div>)}
      {FIXED_SHORTCUT_ROWS.map(([zh, en, keys]) => <div key={keys}><dt>{t(zh, en)}</dt><dd><kbd>{keys}</kbd></dd></div>)}
    </dl>
    <p>{t("输入区的四个快捷键可在设置的「快捷键」页面重新绑定；其余快捷键固定。", "The four composer shortcuts can be rebound on the Keybindings page; the rest are fixed.")}</p>
  </div>;
}

/** The General page keeps the send preference; binding rows live on the Keybindings page. */
export default function InputPreferences() {
  const t = useAgentText();
  const location = useLocation();
  const { preferences, storageError } = useChatBrowserPreferences();

  return <SettingsSection title={t("输入", "Input")} scope="browser">
    <div className="agent-preference-row" data-setting-key="input-send-shortcut"><label htmlFor="agent-send-shortcut">{t("发送方式", "Send with")}</label><RadixSelect id="agent-send-shortcut" value={preferences.sendShortcut} onChange={(event) => setChatBrowserPreferences({ sendShortcut: event.target.value as "enter" | "ctrlEnter" })}><option value="enter">{t("Enter 发送 · Shift+Enter 换行", "Enter to send · Shift+Enter for a line break")}</option><option value="ctrlEnter">{t("Ctrl / ⌘+Enter 发送 · Enter 换行", "Ctrl / ⌘+Enter to send · Enter for a line break")}</option></RadixSelect></div>
    <p className="mt-4 text-xs text-muted-foreground">
      {t("发送消息、换行、引导与计划模式的快捷键已移至", "Send, newline, steer and Plan mode shortcuts moved to the ")}
      <Link className="underline" to={{ pathname: "/agent/settings/keybindings", search: location.search }}>{t("快捷键", "Keybindings")}</Link>
      {t("页面，可在那里重新绑定或导入导出。", " page, where they can be rebound or imported and exported.")}
    </p>
    {storageError && <SettingsNotice kind="error">{storageError}</SettingsNotice>}
  </SettingsSection>;
}
