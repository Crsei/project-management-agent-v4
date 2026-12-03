import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useAgentText } from "../i18n";
import { threadMessageText, useThreadFindNavigation } from "./history-navigation";
import {
  findMatchKey,
  findMatchRanges,
  findMessageMatches,
  isNearViewport,
  messageMatchCount,
  nextMatchIndex,
  resolveActiveMatch,
  selectDomMatch,
  selectViewportMessages,
  type MessageFindMatch,
} from "./thread-find-model";
import "./thread-find.css";

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
// CSS Custom Highlight is not in this project's DOM lib; the feature is optional.
const cssWithHighlights = CSS as unknown as { highlights?: HighlightRegistry };
const highlightRegistry = cssWithHighlights.highlights;
const globalWithHighlight = globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown };
const HighlightCtor = globalWithHighlight.Highlight;
const MAX_PAINTED_RANGES = 500;
const SETTLE_FRAMES = 30;
const NO_MATCHES: readonly MessageFindMatch[] = [];
const NO_SEARCHABLE: readonly { id: string; text: string }[] = [];

function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest("script, style, textarea, input, select, [contenteditable=true], [data-thread-find-ignore], .sr-only")) return NodeFilter.FILTER_REJECT;
      if (parent.getClientRects().length === 0) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

function domMatches(element: HTMLElement, query: string, limit: number): Range[] {
  const nodes = textNodes(element);
  const ranges = findMatchRanges(nodes.map((node) => node.nodeValue ?? ""), query, limit);
  const matches: Range[] = [];
  for (const entry of ranges) {
    const node = nodes[entry.textIndex];
    if (!node) continue;
    const range = document.createRange();
    range.setStart(node, entry.start);
    range.setEnd(node, entry.end);
    matches.push(range);
  }
  return matches;
}

/** Message body only; timestamps, action bars, and attachments are chrome. */
function messageContent(element: HTMLElement): HTMLElement {
  return element.querySelector<HTMLElement>('[data-slot="aui_assistant-message-content"], .aui-user-message-content') ?? element;
}

function paint(ranges: readonly Range[], active: Range | undefined) {
  if (!highlightRegistry || !HighlightCtor) return;
  highlightRegistry.delete("thread-find");
  highlightRegistry.delete("thread-find-active");
  if (ranges.length) highlightRegistry.set("thread-find", new HighlightCtor(...ranges));
  if (active) highlightRegistry.set("thread-find-active", new HighlightCtor(active));
}

/** In-thread literal search over loaded assistant-ui messages, folded turns included. */
export function ThreadFind() {
  const t = useAgentText();
  const messages = useAuiState((state) => state.thread.messages);
  const navigation = useThreadFindNavigation();
  const folded = navigation?.folded;
  const deferredMessages = useDeferredValue(messages);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const paintFrame = useRef<number | undefined>(undefined);
  const settleFrame = useRef<number | undefined>(undefined);
  const pendingScroll = useRef<MessageFindMatch | null>(null);

  const searchable = useMemo(
    () => open ? deferredMessages.map((message) => ({ id: message.id, text: threadMessageText(message) })) : NO_SEARCHABLE,
    [deferredMessages, open],
  );
  const matches = useMemo(
    () => open && query.trim() ? findMessageMatches(searchable, query) : NO_MATCHES,
    [open, query, searchable],
  );
  const activeIndex = useMemo(() => resolveActiveMatch(matches, activeKey), [activeKey, matches]);

  const matchesRef = useRef<readonly MessageFindMatch[]>(matches);
  matchesRef.current = matches;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const queryRef = useRef(query);
  queryRef.current = query;
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;

  const paintVisible = useCallback(() => {
    const root = rootRef.current;
    const viewport = root?.querySelector<HTMLElement>("[data-slot='aui_thread-viewport']");
    const nextQuery = queryRef.current;
    if (!root || !viewport || !nextQuery.trim()) {
      paint([], undefined);
      return;
    }
    const viewportRect = viewport.getBoundingClientRect();
    const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-history-message]")).filter((element) => element.dataset.folded === undefined);
    const visible = new Set(selectViewportMessages(
      elements.map((element) => ({ id: element.dataset.historyMessage ?? "", rect: element.getBoundingClientRect() })),
      viewportRect,
    ));
    const active = matchesRef.current[activeIndexRef.current];
    const activeModelCount = active !== undefined ? messageMatchCount(matchesRef.current, active.messageId) : 0;
    const ranges: Range[] = [];
    let activeRange: Range | undefined;
    for (const element of elements) {
      const id = element.dataset.historyMessage;
      if (!id) continue;
      const near = visible.has(id);
      const isActiveMessage = active !== undefined && active.messageId === id;
      if (!near && !isActiveMessage) continue;
      // The count comes from message source text; map the active occurrence to
      // rendered text and only mark it when both sides agree.
      const dom = domMatches(messageContent(element), nextQuery, MAX_PAINTED_RANGES);
      const selected = isActiveMessage ? selectDomMatch(active.ordinal, dom.length, activeModelCount) : undefined;
      if (!near) {
        if (selected?.exact && selected.index >= 0) {
          activeRange = dom[selected.index]!;
          ranges.push(activeRange);
        }
        continue;
      }
      for (let ordinal = 0; ordinal < dom.length; ordinal++) {
        const range = dom[ordinal]!;
        const isActive = selected?.exact === true && selected.index === ordinal;
        if (isActive) activeRange = range;
        if (isActive || isNearViewport(range.getBoundingClientRect(), viewportRect)) ranges.push(range);
        if (ranges.length >= MAX_PAINTED_RANGES) break;
      }
      if (ranges.length >= MAX_PAINTED_RANGES) break;
    }
    paint(ranges, activeRange);
  }, []);

  const schedulePaint = useCallback(() => {
    if (paintFrame.current !== undefined) return;
    paintFrame.current = requestAnimationFrame(() => {
      paintFrame.current = undefined;
      paintVisible();
    });
  }, [paintVisible]);

  const stopSettling = useCallback(() => {
    if (settleFrame.current !== undefined) {
      cancelAnimationFrame(settleFrame.current);
      settleFrame.current = undefined;
    }
  }, []);

  useEffect(() => {
    rootRef.current = wrapperRef.current?.closest<HTMLElement>(".aui-thread-root") ?? null;
  }, []);

  useEffect(() => {
    if (!open) {
      pendingScroll.current = null;
      stopSettling();
      if (paintFrame.current !== undefined) {
        cancelAnimationFrame(paintFrame.current);
        paintFrame.current = undefined;
      }
      paint([], undefined);
      return;
    }
    schedulePaint();
  }, [activeIndex, matches, open, query, schedulePaint, stopSettling]);

  useEffect(() => {
    const viewport = rootRef.current?.querySelector<HTMLElement>("[data-slot='aui_thread-viewport']");
    if (!viewport || !open) return;
    const onScroll = () => schedulePaint();
    viewport.addEventListener("scroll", onScroll, { passive: true });
    schedulePaint();
    return () => viewport.removeEventListener("scroll", onScroll);
  }, [open, schedulePaint]);

  useEffect(() => {
    if (open) schedulePaint();
  }, [folded, open, schedulePaint]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setOpen(true);
        return;
      }
      if (event.key === "Escape" && open) {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => () => {
    stopSettling();
    if (paintFrame.current !== undefined) cancelAnimationFrame(paintFrame.current);
    paint([], undefined);
  }, [stopSettling]);

  const settleOnMatch = useCallback((target: MessageFindMatch) => {
    stopSettling();
    let attempts = 0;
    const tick = () => {
      if (pendingScroll.current !== target) return;
      const element = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-history-message]") ?? [])
        .find((item) => item.dataset.historyMessage === target.messageId);
      if (element && element.dataset.folded === undefined) {
        const dom = domMatches(messageContent(element), queryRef.current, MAX_PAINTED_RANGES);
        const selected = selectDomMatch(target.ordinal, dom.length, messageMatchCount(matchesRef.current, target.messageId));
        const range = selected.index >= 0 ? dom[selected.index] : undefined;
        (range?.startContainer.parentElement ?? element).scrollIntoView({ block: "center", inline: "nearest" });
        pendingScroll.current = null;
        settleFrame.current = undefined;
        schedulePaint();
        return;
      }
      if (attempts++ < SETTLE_FRAMES) settleFrame.current = requestAnimationFrame(tick);
      else {
        pendingScroll.current = null;
        settleFrame.current = undefined;
      }
    };
    settleFrame.current = requestAnimationFrame(tick);
  }, [schedulePaint, stopSettling]);

  const scrollToMatch = useCallback((match: MessageFindMatch) => {
    const element = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-history-message]") ?? [])
      .find((item) => item.dataset.historyMessage === match.messageId);
    if (element && element.dataset.folded === undefined) {
      pendingScroll.current = null;
      stopSettling();
      const dom = domMatches(messageContent(element), queryRef.current, MAX_PAINTED_RANGES);
      const selected = selectDomMatch(match.ordinal, dom.length, messageMatchCount(matchesRef.current, match.messageId));
      const range = selected.index >= 0 ? dom[selected.index] : undefined;
      (range?.startContainer.parentElement ?? element).scrollIntoView({ block: "center", inline: "nearest" });
      schedulePaint();
      return;
    }
    pendingScroll.current = match;
    const history = navigationRef.current;
    const location = history?.locations.get(match.messageId);
    if (location && history?.folded.includes(location.turn.id)) history.toggleFold(location.turn.id);
    history?.jump(match.messageId);
    settleOnMatch(match);
  }, [schedulePaint, settleOnMatch, stopSettling]);

  useEffect(() => {
    if (!open || !query.trim()) return;
    const first = matchesRef.current[0];
    if (!first) return;
    const element = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-history-message]") ?? [])
      .find((item) => item.dataset.historyMessage === first.messageId);
    // Typing follows the first already-mounted match; folded turns expand only
    // when the user explicitly navigates to one.
    if (element && element.dataset.folded === undefined) scrollToMatch(first);
  }, [open, query, scrollToMatch]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setActiveKey(null);
    setAnnouncement("");
    pendingScroll.current = null;
    stopSettling();
    paint([], undefined);
  };

  const move = (delta: 1 | -1) => {
    const index = nextMatchIndex(activeIndex, matches.length, delta);
    const match = matches[index];
    if (!match) return;
    setActiveKey(findMatchKey(match));
    setAnnouncement(`${index + 1}/${matches.length}`);
    scrollToMatch(match);
  };

  const count = matches.length;
  const position = activeIndex >= 0 ? activeIndex + 1 : 0;

  return <div ref={wrapperRef}>{open && <div className="thread-find" role="search" aria-label={t("在会话中查找", "Find in conversation")} data-thread-find-ignore>
    <Search aria-hidden="true" className="thread-find-icon" />
    <input ref={inputRef} value={query} onChange={event => { setQuery(event.target.value); setActiveKey(null); }} placeholder={t("查找消息", "Find in messages")} aria-label={t("查找消息", "Find in messages")}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Enter") { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
        if (event.key === "Escape") { event.preventDefault(); close(); }
      }} />
    <span className="thread-find-count" title={t("按消息原文计数，格式化内容可能显示更少", "Counts use message source; formatted content may show fewer")}>{count ? `${position}/${count}` : `0/${count}`}</span>
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    <span className="sr-only">{t("匹配数按消息原文统计，格式化内容可能更少。", "Match counts use message source text; formatted content may show fewer.")}</span>
    <button type="button" disabled={!count} aria-label={t("上一个匹配", "Previous match")} onClick={() => move(-1)}><ChevronUp aria-hidden="true" /></button>
    <button type="button" disabled={!count} aria-label={t("下一个匹配", "Next match")} onClick={() => move(1)}><ChevronDown aria-hidden="true" /></button>
    <button type="button" aria-label={t("关闭查找", "Close find")} onClick={close}><X aria-hidden="true" /></button>
  </div>}</div>;
}
