import {
  defaultLocale,
  localizeStaticData as localizeCopyData,
  translateCopy,
  type PmCopyLocale,
  type PmCopyMessage,
  type PmCopyValues,
} from "./pm-copy"

/** Compatibility surface for copied canvas/view code that still constructs
 * library-owned messages. The host may replace it together with the UI kit. */
export type UiMessage = PmCopyMessage
export type UiText = string | UiMessage
export { defaultLocale }
export type { PmCopyLocale, PmCopyValues }

export function uiMessage(key: string, values?: PmCopyValues): UiMessage {
  return { key, values }
}

export function resolveUiMessage(
  locale: PmCopyLocale,
  message: UiMessage | undefined,
  fallback = "",
): string {
  return message ? translateCopy(locale, message.key, message.values) : fallback
}

export function resolveUiText(
  locale: PmCopyLocale,
  value: UiText | undefined,
): string {
  return typeof value === "string"
    ? value
    : resolveUiMessage(locale, value)
}

export function uiTextFields(value: UiText): {
  message: string
  messageI18n?: UiMessage
} {
  return {
    message: resolveUiText(defaultLocale, value),
    messageI18n: typeof value === "string" ? undefined : value,
  }
}

export function uiTextError(value: UiText): Error {
  return typeof value === "string"
    ? new Error(value)
    : Object.assign(new Error(value.key), { messageI18n: value })
}

export function localizeStaticData<T>(data: T, locale: PmCopyLocale): T {
  return localizeCopyData(data, locale)
}
