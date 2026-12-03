/**
 * Pure helpers for the thread minimap. They accept a structural message shape
 * so the model stays testable under `node --test` without React or
 * assistant-ui runtime imports.
 */

export type MinimapPartLike = {
  readonly type: string;
  readonly text?: unknown;
  readonly toolName?: unknown;
};

export type MinimapMessageLike = {
  readonly id: string;
  readonly role: string;
  readonly content: readonly MinimapPartLike[];
};

export type MinimapRole = "user" | "assistant" | "tool" | "other";

export type MinimapTick = {
  readonly id: string;
  readonly role: MinimapRole;
  readonly preview: string;
};

export type MinimapAnchor = {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
};

export const MINIMAP_MIN_MESSAGES = 4;
export const MINIMAP_PREVIEW_LENGTH = 80;

function partText(part: MinimapPartLike): string | undefined {
  if (part.type !== "text" && part.type !== "reasoning" && part.type !== "tool-call") return undefined;
  if (part.type === "tool-call") return typeof part.toolName === "string" ? part.toolName : undefined;
  return typeof part.text === "string" ? part.text : undefined;
}

/** Collapse whitespace without changing word order, then truncate on code points. */
export function previewText(text: string, maxLength = MINIMAP_PREVIEW_LENGTH): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (maxLength <= 0) return "";
  const characters = Array.from(normalized);
  if (characters.length <= maxLength) return normalized;
  return `${characters.slice(0, maxLength).join("")}…`;
}

/**
 * `tool` marks tool-only assistant turns and native tool messages; everything
 * that is not a user, assistant, or tool turn stays in `other`.
 */
export function minimapRole(message: Pick<MinimapMessageLike, "role" | "content">): MinimapRole {
  if (message.role === "user") return "user";
  if (message.role === "tool") return "tool";
  if (message.role === "assistant") {
    return message.content.length > 0 && message.content.every((part) => part.type === "tool-call")
      ? "tool"
      : "assistant";
  }
  return "other";
}

export function messagePreview(message: MinimapMessageLike): string {
  const parts: string[] = [];
  for (const part of message.content) {
    const text = partText(part);
    if (text?.trim()) parts.push(text);
  }
  return parts.join("\n");
}

/** One compact tick per message, in conversation order. */
export function buildMinimapTicks(
  messages: readonly MinimapMessageLike[],
  previewLength = MINIMAP_PREVIEW_LENGTH,
): MinimapTick[] {
  return messages.map((message) => ({
    id: message.id,
    role: minimapRole(message),
    preview: previewText(messagePreview(message), previewLength),
  }));
}

/**
 * The first visible message is the first anchored message whose bottom edge is
 * below the viewport's top edge. When nothing qualifies (e.g. scrolled past the
 * end), the final tick stays active.
 */
export function resolveActiveTickId(
  tickIds: readonly string[],
  anchors: readonly MinimapAnchor[],
  viewportTop: number,
): string | undefined {
  if (tickIds.length === 0) return undefined;
  const ticks = new Set(tickIds);
  for (const anchor of anchors) {
    if (!ticks.has(anchor.id)) continue;
    if (anchor.bottom > viewportTop + 1) return anchor.id;
  }
  return tickIds[tickIds.length - 1];
}
