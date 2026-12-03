import { useCallback, useEffect, useState } from "react";
import type { ResponseStreamingMode } from "@agent-workspace/contracts/output";
import { Button } from "@pm/ui/base/button";
import { setResponseStreamingMode, useResponseStreamingMode } from "../chat/response-streaming";
import { notificationSoundSupported, unlockNotificationSound } from "../chat/thread-notifications";
import { useAgentText } from "../i18n";
import { setChatBrowserPreferences, useChatBrowserPreferences, resetChatBrowserPreferences, type ChatBrowserPreferences, type ChatNotificationMode } from "./browser-preferences";
import { SettingsNotice, SettingsSection } from "./settings-layout";
import { RadixSelect } from "@pm/ui/radix/radix-select"

type NotificationPermissionState = NotificationPermission | "unsupported";

export default function ChatBehaviorSettings() {
  const t = useAgentText();
  const { preferences, storageError } = useChatBrowserPreferences();
  const streamingMode = useResponseStreamingMode();
  const [permission, setPermission] = useState<NotificationPermissionState>(() => typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const [requestError, setRequestError] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const soundSupported = notificationSoundSupported();
  const secureContext = typeof window === "undefined" || window.isSecureContext;
  const notificationsMode = preferences.notificationMode === "notifications" || preferences.notificationMode === "notifications-and-sound";
  const soundMode = preferences.notificationMode === "sound" || preferences.notificationMode === "notifications-and-sound";

  // A permission granted from site settings applies without a second prompt.
  useEffect(() => {
    const sync = () => setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  const requestNotifications = useCallback(async () => {
    setRequestError(false);
    if (typeof Notification === "undefined") {
      setPermission("unsupported");
      setRequestError(true);
      return;
    }
    if (!window.isSecureContext) return;
    if (Notification.permission !== "default") {
      setPermission(Notification.permission);
      return;
    }
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setRequestError(true);
    }
  }, []);

  const applyNotificationMode = (mode: ChatNotificationMode) => {
    setChatBrowserPreferences({ notificationMode: mode });
    setRequestError(false);
    if (mode === "sound" || mode === "notifications-and-sound") unlockNotificationSound();
    if (mode === "notifications" || mode === "notifications-and-sound") void requestNotifications();
  };

  return <>
    <SettingsSection title={t("会话与回复", "Sessions & replies")} scope="browser">
      <div className="agent-preference-row" data-setting-key="chat-response-display"><label htmlFor="agent-response-streaming">{t("回复显示方式", "Response display")}</label><RadixSelect id="agent-response-streaming" value={streamingMode} onChange={(event) => setResponseStreamingMode(event.target.value as ResponseStreamingMode)}><option value="paragraph">{t("逐段显示 · 完成一段显示一段", "Paragraph · show each completed paragraph")}</option><option value="turn">{t("整轮显示 · 等完整回复后显示", "Turn · show after the full reply")}</option></RadixSelect></div>
      <div className="agent-preference-row" data-setting-key="chat-session-order"><label htmlFor="agent-thread-sort">{t("会话排序", "Session order")}</label><RadixSelect id="agent-thread-sort" value={preferences.threadSortOrder} onChange={(event) => setChatBrowserPreferences({ threadSortOrder: event.target.value as "updated_at" | "created_at" })}><option value="updated_at">{t("按最近更新", "Recently updated")}</option><option value="created_at">{t("按创建时间", "Recently created")}</option></RadixSelect></div>
      <div className="agent-preference-row" data-setting-key="chat-archive-confirm"><label htmlFor="agent-confirm-archive">{t("归档前确认", "Confirm before archiving")}</label><input id="agent-confirm-archive" type="checkbox" checked={preferences.confirmThreadArchive} onChange={(event) => setChatBrowserPreferences({ confirmThreadArchive: event.target.checked })} /></div>
      <div className="agent-preference-row" data-setting-key="chat-timestamp-format"><label htmlFor="agent-timestamp-format">{t("时间格式", "Timestamp format")}</label><RadixSelect id="agent-timestamp-format" value={preferences.timestampFormat} onChange={(event) => setChatBrowserPreferences({ timestampFormat: event.target.value as ChatBrowserPreferences["timestampFormat"] })}><option value="locale">{t("跟随系统", "Follow system")}</option><option value="12-hour">{t("12 小时", "12-hour")}</option><option value="24-hour">{t("24 小时", "24-hour")}</option></RadixSelect></div>
      <div className="agent-preference-row" data-setting-key="chat-unpin-confirm"><label htmlFor="agent-confirm-unpin">{t("取消置顶前确认", "Confirm before unpinning")}</label><input id="agent-confirm-unpin" type="checkbox" checked={preferences.confirmThreadUnpin} onChange={(event) => setChatBrowserPreferences({ confirmThreadUnpin: event.target.checked })} /></div>
      {storageError && <SettingsNotice kind="error">{storageError}</SettingsNotice>}
    </SettingsSection>
    <SettingsSection title={t("通知", "Notifications")} scope="browser">
      <div className="agent-preference-row" data-setting-key="chat-notification-mode">
        <label htmlFor="agent-notification-mode">{t("会话通知方式", "Session notifications")}</label>
        <RadixSelect id="agent-notification-mode" value={preferences.notificationMode} onChange={(event) => applyNotificationMode(event.target.value as ChatNotificationMode)}>
          <option value="off">{t("关闭", "Off")}</option>
          <option value="notifications">{t("系统通知", "System notifications")}</option>
          <option value="sound">{t("提示音", "Sound only")}</option>
          <option value="notifications-and-sound">{t("系统通知与提示音", "Notifications and sound")}</option>
        </RadixSelect>
      </div>
      <div className="agent-preference-row" data-setting-key="chat-in-app-notifications">
        <label htmlFor="agent-in-app-notifications">{t("应用内通知", "In-app notifications")}</label>
        <input id="agent-in-app-notifications" type="checkbox" checked={preferences.inAppNotificationsEnabled} onChange={(event) => setChatBrowserPreferences({ inAppNotificationsEnabled: event.target.checked })} />
      </div>
      <p className="agent-chat-lane-hint">{t("会话完成、失败或等待你处理时提醒；你正在查看且窗口处于前台的会话不会重复提醒。系统通知与提示音只在你选择后启用。", "Get notified when a Session completes, fails, or needs you. The Session you are viewing in a focused window is not announced again. System notifications and sound start only after you opt in.")}</p>
      {notificationsMode && !secureContext && <SettingsNotice kind="error">{t("系统通知需要 HTTPS 或 localhost 安全上下文；当前页面无法请求权限。", "System notifications require a secure HTTPS or localhost context. This page cannot request permission.")}</SettingsNotice>}
      {notificationsMode && secureContext && permission === "unsupported" && <SettingsNotice kind="error">{t("此浏览器不支持系统通知；应用内通知和提示音仍可单独开启。", "This browser does not support system notifications. In-app notices and sound can still be enabled separately.")}</SettingsNotice>}
      {notificationsMode && secureContext && permission === "denied" && <SettingsNotice kind="error">{t("系统通知权限已被拒绝。请在浏览器的站点设置中允许通知，返回本页后状态会自动更新；我们不会反复弹出授权提示。", "Notification permission was denied. Allow notifications in the browser's site settings; this page updates when you return. We do not repeatedly prompt.")}</SettingsNotice>}
      {notificationsMode && secureContext && permission === "default" && <SettingsNotice kind="info">
        {requestError
          ? t("浏览器拒绝了通知授权请求。应用内通知和提示音仍可单独开启。", "The browser rejected the permission request. In-app notices and sound can still be enabled separately.")
          : t("系统通知权限尚未授予。允许后，会话完成或需要你处理时才会显示系统通知。", "Notification permission has not been granted. Allow it to receive system notifications when a Session completes or needs you.")}
        <Button variant="outline" size="sm" onClick={() => void requestNotifications()}>{t("请求通知权限", "Request permission")}</Button>
      </SettingsNotice>}
      {soundMode && !soundSupported && <SettingsNotice kind="error">{t("当前浏览器不支持 Web Audio，无法播放提示音。", "This browser does not support Web Audio, so the alert sound cannot play.")}</SettingsNotice>}
    </SettingsSection>
    <SettingsSection title={t("本浏览器默认值", "Browser defaults")} scope="browser">
      <div className="agent-preference-row" data-setting-key="chat-browser-defaults">
        <div>
          <span className="provider-setting-label">{t("恢复 Agent Chat 默认设置", "Restore Agent Chat defaults")}</span>
          <p>{t("只清除此浏览器的 Agent Chat 偏好（输入、显示、通知等），不修改语言、Provider、会话、工作区或 PM 主题。", "Clears only this browser's Agent Chat preferences (input, display, notifications). Language, Providers, Sessions, workspaces, and the PM theme are untouched.")}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => {
          if (!window.confirm(t("恢复此浏览器全部 Agent Chat 默认设置？当前自定义偏好会被清除。", "Restore all Agent Chat defaults for this browser? Current custom preferences will be cleared."))) return;
          resetChatBrowserPreferences();
          setResetNotice(true);
        }}>{t("恢复默认", "Restore defaults")}</Button>
      </div>
      {resetNotice && <SettingsNotice kind="success">{t("已恢复此浏览器的 Agent Chat 默认设置。", "Agent Chat defaults were restored for this browser.")}</SettingsNotice>}
    </SettingsSection>
  </>;
}
