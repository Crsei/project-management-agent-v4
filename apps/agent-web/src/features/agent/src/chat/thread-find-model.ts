export type FindRange = { textIndex: number; start: number; end: number };
export type FindMessage = { id: string; text: string; folded?: boolean };
export type MessageFindMatch = { messageId: string; ordinal: number; start: number; end: number };
export type FindRect = { top: number; bottom: number };

/** Matches painted before the viewport reaches the rest of a long transcript. */
export const FIND_OVERSCAN_PX = 320;

/** Case-insensitive, non-overlapping literal matches limited per query. */
export function findMatchRanges(texts: readonly string[], query: string, limit = 500): FindRange[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const ranges: FindRange[] = [];
  for (let textIndex = 0; textIndex < texts.length && ranges.length < limit; textIndex++) {
    const haystack = texts[textIndex]!.toLocaleLowerCase();
    let from = 0;
    while (ranges.length < limit) {
      const start = haystack.indexOf(needle, from);
      if (start < 0) break;
      ranges.push({ textIndex, start, end: start + needle.length });
      from = start + Math.max(1, needle.length);
    }
  }
  return ranges;
}

/**
 * Searches every loaded message, including turns folded out of the DOM and
 * messages from earlier history pages. `ordinal` identifies the occurrence
 * inside its message so navigation survives re-renders and streaming.
 */
export function findMessageMatches(messages: readonly FindMessage[], query: string, limit = 500): MessageFindMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle || limit <= 0) return [];
  const matches: MessageFindMatch[] = [];
  for (const message of messages) {
    if (matches.length >= limit) break;
    const ranges = findMatchRanges([message.text], needle, limit - matches.length);
    for (let ordinal = 0; ordinal < ranges.length; ordinal++) {
      const range = ranges[ordinal]!;
      matches.push({ messageId: message.id, ordinal, start: range.start, end: range.end });
    }
  }
  return matches;
}

/** Stable identity for the active match while streamed text keeps growing. */
export function findMatchKey(match: MessageFindMatch): string {
  return `${match.messageId}:${match.ordinal}`;
}

/** Keeps the same occurrence active after matches are inserted or removed. */
export function resolveActiveMatch(matches: readonly MessageFindMatch[], key: string | null): number {
  if (!matches.length) return -1;
  if (key) {
    const index = matches.findIndex((match) => findMatchKey(match) === key);
    if (index >= 0) return index;
  }
  return 0;
}

export type DomMatchSelection = { index: number; exact: boolean };

export function messageMatchCount(matches: readonly MessageFindMatch[], messageId: string): number {
  let count = 0;
  for (const match of matches) if (match.messageId === messageId) count += 1;
  return count;
}

/**
 * Maps a model-text occurrence to a rendered-text occurrence. Rendered
 * Markdown can contain fewer or differently ordered matches than its source
 * (link targets, code fences, citations), so mismatched counts report
 * `exact: false` and out-of-range ordinals clamp to the nearest rendered match.
 */
export function selectDomMatch(ordinal: number, domCount: number, modelCount = domCount): DomMatchSelection {
  if (ordinal < 0 || domCount <= 0) return { index: -1, exact: false };
  if (ordinal >= domCount) return { index: domCount - 1, exact: false };
  return { index: ordinal, exact: modelCount === domCount };
}

/** Wrap-around navigation keeps Enter/Shift+Enter predictable at both ends. */
export function nextMatchIndex(index: number, count: number, delta: 1 | -1): number {
  if (count <= 0) return -1;
  if (index < 0) return delta > 0 ? 0 : count - 1;
  return (index + delta + count) % count;
}

export function isNearViewport(rect: FindRect, viewport: FindRect, overscan = FIND_OVERSCAN_PX): boolean {
  return rect.bottom >= viewport.top - overscan && rect.top <= viewport.bottom + overscan;
}

/** Message elements worth scanning when painting highlights, in document order. */
export function selectViewportMessages(
  items: readonly { id: string; rect: FindRect }[],
  viewport: FindRect,
  overscan = FIND_OVERSCAN_PX,
): string[] {
  return items.filter((item) => isNearViewport(item.rect, viewport, overscan)).map((item) => item.id);
}
