// Floating card pattern extracted from the PM session sidebar so chips and sessions share one surface.
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useChatBrowserPreferences } from "../settings/browser-preferences";
import { formatChatTimestamp } from "./timestamp-format.ts";

type HoverCardAnchorProps = {
  children: ReactNode;
  content: ReactNode;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** Sidebar rows need a block anchor; inline context chips need a span. */
  element?: "div" | "span";
  /** Space reserved when clamping the card inside the viewport. */
  surfaceWidth?: number;
  surfaceHeight?: number;
};

/** Read-only, pointer-transparent card shown on hover and keyboard focus. */
export function HoverCardAnchor({ children, content, onOpenChange, className = "pm-session-hover-anchor", element = "div", surfaceWidth = 300, surfaceHeight = 160 }: HoverCardAnchorProps) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!position) return;
    const close = () => { setPosition(null); onOpenChange?.(false); };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
  }, [position, onOpenChange]);
  const show = (source: HTMLElement) => {
    const rect = source.getBoundingClientRect();
    setPosition({ left: Math.min(rect.right + 8, Math.max(8, window.innerWidth - surfaceWidth)), top: Math.max(8, Math.min(rect.top, window.innerHeight - surfaceHeight)) });
    onOpenChange?.(true);
  };
  const hide = () => { setPosition(null); onOpenChange?.(false); };
  const body = <>
    {children}
    {position && createPortal(<div className="pm-session-hover-card" role="tooltip" style={{ left: position.left, top: position.top }}>{content}</div>, document.body)}
  </>;
  if (element === "span") return <span className={className} onMouseEnter={event => show(event.currentTarget)} onMouseLeave={hide} onFocusCapture={event => show(event.currentTarget)} onBlurCapture={hide}>{body}</span>;
  return <div className={className} onMouseEnter={event => show(event.currentTarget)} onMouseLeave={hide} onFocusCapture={event => show(event.currentTarget)} onBlurCapture={hide}>{body}</div>;
}

export function SessionHoverCard({ title, scope, path, provider, model, timestamp, children }: {
  title: string; scope?: string; path?: string; provider?: string; model?: string; timestamp?: string; children: ReactNode;
}) {
  const { preferences } = useChatBrowserPreferences();
  const formattedTimestamp = formatChatTimestamp(timestamp, preferences.timestampFormat);
  return <HoverCardAnchor content={<>
    <strong>{title}</strong>
    {scope && <span>{scope}{path ? ` · ${path}` : ""}</span>}
    {provider && <span>{provider}{model ? ` · ${model}` : ""}</span>}
    {formattedTimestamp && <span>{formattedTimestamp}</span>}
  </>}>{children}</HoverCardAnchor>;
}
