import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { useAgentText } from "../i18n";
import {
  MINIMAP_MIN_MESSAGES,
  buildMinimapTicks,
  resolveActiveTickId,
  type MinimapRole,
  type MinimapTick,
} from "./thread-minimap-model";
import "./thread-minimap.css";

const MESSAGE_SLOT = '[data-slot="aui_thread-viewport"]';
const THREAD_ROOT = ".aui-thread-root";

function findViewport(root: HTMLElement): HTMLElement | null {
  const insideViewport = root.closest<HTMLElement>(MESSAGE_SLOT);
  if (insideViewport) return insideViewport;
  const threadRoot = root.closest<HTMLElement>(THREAD_ROOT);
  const scoped = threadRoot?.querySelector<HTMLElement>(MESSAGE_SLOT);
  if (scoped) return scoped;
  // Last resort: only when exactly one thread surface is mounted, so a second
  // chat pane can never be scrolled by this rail.
  const viewports = document.querySelectorAll<HTMLElement>(MESSAGE_SLOT);
  return viewports.length === 1 ? viewports[0]! : null;
}

function findMessage(viewport: HTMLElement, id: string): HTMLElement | undefined {
  return Array.from(viewport.querySelectorAll<HTMLElement>("[data-history-message]"))
    .find((element) => element.dataset.historyMessage === id);
}

/**
 * Subtle per-message navigation rail for the current assistant-ui thread.
 * Ticks come from mounted assistant-ui messages; expensive text subscribers
 * (Markdown, timelines) are never created here.
 */
export function ThreadMinimap() {
  const t = useAgentText();
  const messages = useAuiState((state) => state.thread.messages);
  const ticks = useMemo(() => buildMinimapTicks(messages), [messages]);
  const visible = ticks.length >= MINIMAP_MIN_MESSAGES;
  const [activeId, setActiveId] = useState<string>();
  const [status, setStatus] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const tickIds = useMemo(() => ticks.map((tick) => tick.id), [ticks]);
  const tickIdsRef = useRef(tickIds);
  tickIdsRef.current = tickIds;

  useEffect(() => {
    if (!visible) return;
    const root = rootRef.current;
    if (!root) return;
    const viewport = findViewport(root);
    if (!viewport) return;
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      const viewportTop = viewport.getBoundingClientRect().top;
      const anchors = Array.from(viewport.querySelectorAll<HTMLElement>("[data-history-message]"))
        .map((node) => {
          const rect = node.getBoundingClientRect();
          return { id: node.dataset.historyMessage ?? "", top: rect.top, bottom: rect.bottom };
        })
        .filter((anchor) => anchor.id);
      setActiveId(resolveActiveTickId(tickIdsRef.current, anchors, viewportTop));
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(update);
    };
    schedule();
    viewport.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [visible]);

  const jumpTo = useCallback((tick: MinimapTick) => {
    const root = rootRef.current;
    const viewport = root ? findViewport(root) : null;
    const node = viewport ? findMessage(viewport, tick.id) : undefined;
    if (!viewport || !node || node.dataset.folded) {
      setStatus(t("该消息当前未显示，无法定位。", "This message is not currently shown, so it cannot be located."));
      return;
    }
    setStatus("");
    setActiveId(tick.id);
    const rect = node.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const centered = viewport.scrollTop + (rect.top - viewportRect.top)
      - Math.max(0, (viewport.clientHeight - rect.height) / 2);
    viewport.scrollTo({ top: Math.max(0, centered), behavior: "smooth" });
  }, [t]);

  if (!visible) return null;

  return (
    <div ref={rootRef} className="thread-minimap">
      <nav className="thread-minimap-rail" aria-label={t("消息导航", "Message navigation")}>
        <ol className="thread-minimap-list">
          {ticks.map((tick, index) => {
            const roleName = roleLabel(tick.role, t);
            const detail = tick.preview || roleName;
            return (
              <li key={tick.id} className="thread-minimap-item">
                <button
                  type="button"
                  className="thread-minimap-tick"
                  data-role={tick.role}
                  title={detail}
                  aria-label={t(
                    `第 ${index + 1} 条（共 ${ticks.length} 条），${roleName}：${detail}`,
                    `Message ${index + 1} of ${ticks.length}, ${roleName}: ${detail}`,
                  )}
                  aria-current={activeId === tick.id ? "true" : undefined}
                  onClick={() => jumpTo(tick)}
                />
              </li>
            );
          })}
        </ol>
      </nav>
      <span className="thread-minimap-status" role="status" aria-live="polite">{status}</span>
    </div>
  );
}

function roleLabel(role: MinimapRole, t: (zh: string, en: string) => string): string {
  if (role === "user") return t("用户消息", "User message");
  if (role === "assistant") return t("助手消息", "Assistant message");
  if (role === "tool") return t("工具消息", "Tool message");
  return t("其他消息", "Other message");
}
