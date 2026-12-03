export type QueuePanelMode = "hidden" | "compact" | "full";

/**
 * An empty queue has nothing to review. A failed background read must not
 * surface the queue panel or its explanatory copy on its own.
 */
export function queuePanelMode(input: { rows: number; syncFailed: boolean }): QueuePanelMode {
  if (input.rows <= 0) return "hidden";
  return input.syncFailed ? "compact" : "full";
}

const internalCode = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const transportMessages: Record<string, true> = {
  "failed to fetch": true,
  "load failed": true,
  "networkerror when attempting to fetch resource.": true,
  "the operation was aborted.": true,
};

/**
 * Gateway transport codes and browser fetch failures are diagnostics, not user
 * copy. They stay in the console; the panel only renders a readable fallback.
 */
export function queueErrorText(message: string | undefined, fallback: string): string | undefined {
  const text = message?.trim();
  if (!text) return undefined;
  if (internalCode.test(text) || transportMessages[text.toLowerCase()]) return fallback;
  return text;
}
