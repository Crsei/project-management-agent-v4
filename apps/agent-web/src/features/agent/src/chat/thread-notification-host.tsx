import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { X } from "lucide-react";
import { useAgentText } from "../i18n";
import { usePmChatState } from "../pm/state";
import { useChatBrowserPreferences } from "../settings/browser-preferences";
import { refreshThreadList } from "./remote-adapter";
import {
  classifyThreadTransition,
  createThreadNotificationDeduper,
  playNotificationSound,
  shouldSuppressThreadNotification,
  threadActivitySnapshot,
  type ThreadActivitySnapshot,
  type ThreadNotificationDeduper,
  type ThreadNotificationKind,
  type ThreadNotificationSignal,
} from "./thread-notifications";
import "./thread-notifications.css";

/** Matches the runtime's persisted selection key in assistant.tsx. */
const ACTIVE_THREAD_KEY = "pm-v4:agent-active-thread:execution-v2";
const HIDDEN_REFRESH_INTERVAL_MS = 30_000;
const NOTICE_LIFETIME_MS = 20_000;
const MAX_NOTICES = 4;

const kindText: Record<ThreadNotificationKind, [zh: string, en: string]> = {
  completed: ["会话已完成", "Session completed"],
  failed: ["会话失败", "Session failed"],
  cancelled: ["会话已取消", "Session cancelled"],
  interrupted: ["会话已中断", "Session interrupted"],
  waiting_input: ["等待你的输入", "Waiting for your input"],
  waiting_approval: ["等待你的批准", "Waiting for your approval"],
};

type ThreadNotice = {
  id: string;
  threadId: string;
  kind: ThreadNotificationKind;
  title: string;
  body: string;
};

function readActiveThreadId(): string | undefined {
  try {
    return localStorage.getItem(ACTIVE_THREAD_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function showSystemNotification(signal: ThreadNotificationSignal, title: string, body: string, openThread: (remoteId: string) => void) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const notification = new Notification(title, { body, tag: signal.dedupeKey });
    notification.onclick = () => {
      window.focus();
      openThread(signal.remoteId);
      notification.close();
    };
  } catch {
    // Some platforms only allow a service worker to construct system notifications.
  }
}

/**
 * Runs alongside an already-loaded Session runtime. Its own timer covers the
 * hidden tab, where the surface's fast visible polling deliberately stops.
 */
export function ThreadNotificationHost() {
  const t = useAgentText();
  const state = usePmChatState();
  const { preferences } = useChatBrowserPreferences();
  const location = useLocation();
  const navigate = useNavigate();
  const previous = useRef<Map<string, ThreadActivitySnapshot> | null>(null);
  const deduper = useRef<ThreadNotificationDeduper | null>(null);
  const [notices, setNotices] = useState<ThreadNotice[]>([]);
  const timers = useRef<Map<string, number> | null>(null);

  const dismiss = useCallback((id: string) => {
    const timer = timers.current?.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current?.delete(id);
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const openThread = useCallback((remoteId: string) => {
    const current = new URLSearchParams(location.search);
    const next = new URLSearchParams();
    // Keep the surrounding product selection; `thread` identifies the Session.
    for (const key of ["workspace", "project"]) {
      const value = current.get(key);
      if (value) next.set(key, value);
    }
    next.set("thread", remoteId);
    navigate(`/agent/workspace?${next.toString()}`);
  }, [location.search, navigate]);

  const addNotice = useCallback((notice: ThreadNotice) => {
    setNotices((current) => [...current.filter((item) => item.id !== notice.id), notice].slice(-MAX_NOTICES));
    const timer = window.setTimeout(() => dismiss(notice.id), NOTICE_LIFETIME_MS);
    (timers.current ??= new Map<string, number>()).set(notice.id, timer);
  }, [dismiss]);

  useEffect(() => () => {
    if (!timers.current) return;
    for (const timer of timers.current.values()) window.clearTimeout(timer);
    timers.current.clear();
  }, []);

  const systemEnabled = preferences.notificationMode === "notifications" || preferences.notificationMode === "notifications-and-sound";
  const soundEnabled = preferences.notificationMode === "sound" || preferences.notificationMode === "notifications-and-sound";
  const enabled = preferences.notificationMode !== "off" || preferences.inAppNotificationsEnabled;

  useEffect(() => {
    const before = previous.current;
    const nextSnapshots = new Map<string, ThreadActivitySnapshot>();
    for (const thread of state.threads.values()) nextSnapshots.set(thread.remoteId, threadActivitySnapshot(thread));
    // Always advance the baseline, even while notifications are off, so enabling
    // a mode later cannot replay transitions the user already saw.
    previous.current = nextSnapshots;
    if (!before) return;
    if (!enabled) return;
    const visible = document.visibilityState === "visible";
    const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
    const activeThreadId = readActiveThreadId();
    for (const thread of state.threads.values()) {
      const signal = classifyThreadTransition(before.get(thread.remoteId), nextSnapshots.get(thread.remoteId)!);
      if (!signal) continue;
      // Consume the identity even when silenced, so a stale republish cannot
      // notify later for the same generation outcome.
      if (!(deduper.current ??= createThreadNotificationDeduper()).accept(signal)) continue;
      if (shouldSuppressThreadNotification({ remoteId: thread.remoteId, activeThreadId, documentVisible: visible, documentFocused: focused })) continue;
      const title = thread.title?.trim() || t("Agent 会话", "Agent session");
      const body = t(kindText[signal.kind][0], kindText[signal.kind][1]);
      if (preferences.inAppNotificationsEnabled) addNotice({ id: signal.dedupeKey, threadId: thread.remoteId, kind: signal.kind, title, body });
      if (soundEnabled) playNotificationSound();
      if (systemEnabled) showSystemNotification(signal, title, body, openThread);
    }
  }, [state.threads, enabled, systemEnabled, soundEnabled, preferences.inAppNotificationsEnabled, t, addNotice, openThread]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: number | undefined;
    const refresh = () => { void refreshThreadList().catch(() => {}); };
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (stopped) return;
        // Visible tabs are refreshed by the surface's own fast loop.
        if (document.visibilityState === "hidden") refresh();
        schedule();
      }, HIDDEN_REFRESH_INTERVAL_MS);
    };
    const onVisibility = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled]);

  if (!notices.length || typeof document === "undefined") return null;
  return createPortal(
    <div className="agent-thread-notices" role="region" aria-label={t("会话通知", "Session notifications")} aria-live="polite">
      {notices.map((notice) => <div className="agent-thread-notice" data-kind={notice.kind} key={notice.id}>
        <div className="agent-thread-notice-copy">
          <strong>{notice.title}</strong>
          <span>{notice.body}</span>
        </div>
        <div className="agent-thread-notice-actions">
          <button type="button" onClick={() => { dismiss(notice.id); openThread(notice.threadId); }}>{t("打开", "Open")}</button>
          <button type="button" className="agent-thread-notice-dismiss" aria-label={t("关闭通知", "Dismiss notification")} onClick={() => dismiss(notice.id)}><X aria-hidden="true" /></button>
        </div>
      </div>)}
    </div>,
    document.body,
  );
}
