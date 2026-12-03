/** User-selectable timestamp rendering for chat surfaces. */
export type ChatTimestampFormat = "locale" | "12-hour" | "24-hour";

export const CHAT_TIMESTAMP_FORMATS: readonly ChatTimestampFormat[] = ["locale", "12-hour", "24-hour"];

export function isChatTimestampFormat(value: unknown): value is ChatTimestampFormat {
  return value === "locale" || value === "12-hour" || value === "24-hour";
}

/**
 * Formats a persisted timestamp, or returns undefined when the value is absent
 * or unparseable so callers keep their own "not reported" fallback instead of
 * rendering "Invalid Date". `locale` mode follows the system/browser locale.
 */
export function formatChatTimestamp(
  value: string | number | Date | null | undefined,
  format: ChatTimestampFormat = "locale",
  locale?: string,
): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  if (format === "12-hour") options.hourCycle = "h12";
  else if (format === "24-hour") options.hourCycle = "h23";
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return undefined;
  }
}
