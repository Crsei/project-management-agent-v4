import { isMacPlatform } from "../../../../../lib/platform.ts";

const WORD_BACKWARD = "\u001bb";
const WORD_FORWARD = "\u001bf";
const LINE_START = "\u0001";
const LINE_END = "\u0005";
const DELETE_TO_LINE_START = "\u0015";
const CLEAR_SCREEN = "\u000c";

type TerminalShortcutEvent = Pick<
  KeyboardEvent,
  "type" | "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/**
 * Keys the browser or the native text field would consume before the Ghostty
 * encoder sees them. Everything else returns `handled: false` so the surface
 * encodes normal typing, Backspace and Delete itself.
 */
export function terminalBeforeKey(
  event: TerminalShortcutEvent,
  platform = navigator.platform,
): { handled: boolean; data?: string } {
  if (event.type !== "keydown") return { handled: false };
  const mac = isMacPlatform(platform);
  const key = event.key.toLowerCase();

  if (key === "l" && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    return { handled: true, data: CLEAR_SCREEN };
  }
  if (
    mac &&
    key === "k" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    return { handled: true, data: CLEAR_SCREEN };
  }
  if (
    mac &&
    key === "backspace" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    return { handled: true, data: DELETE_TO_LINE_START };
  }
  if (event.shiftKey || (key !== "arrowleft" && key !== "arrowright")) {
    return { handled: false };
  }

  const word = key === "arrowleft" ? WORD_BACKWARD : WORD_FORWARD;
  const line = key === "arrowleft" ? LINE_START : LINE_END;
  if (mac) {
    if (event.altKey && !event.metaKey && !event.ctrlKey) return { handled: true, data: word };
    if (event.metaKey && !event.altKey && !event.ctrlKey) return { handled: true, data: line };
    return { handled: false };
  }
  if (event.ctrlKey && !event.metaKey && !event.altKey) return { handled: true, data: word };
  if (event.altKey && !event.metaKey && !event.ctrlKey) return { handled: true, data: word };
  return { handled: false };
}
