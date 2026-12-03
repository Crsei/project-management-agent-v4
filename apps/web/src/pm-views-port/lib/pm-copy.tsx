import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  pmCopyMessages,
  type PmCopyLocale,
  type PmCopyMessage,
  type PmCopyValues,
} from "./pm-messages"

export type { PmCopyLocale, PmCopyMessage, PmCopyValues } from "./pm-messages"

export const pmCopyLocales = ["zh-CN", "en"] as const
export const defaultLocale: PmCopyLocale = "zh-CN"

type MessageValue = string | { one: string; other: string }
const messages = pmCopyMessages as unknown as Record<
  PmCopyLocale,
  Record<string, MessageValue>
>

export function translateCopy(
  locale: PmCopyLocale,
  key: string,
  values: PmCopyValues = {},
): string {
  return translate(locale, key, values)
}

/** Reverse index for library-owned source strings; never used for caller data. */
let builtInKeys: Map<string, string> | null = null
function lookupBuiltIn(source: string) {
  if (!builtInKeys) {
    builtInKeys = new Map()
    for (const [key, value] of Object.entries(messages[defaultLocale]))
      if (typeof value === "string")
        builtInKeys.set(value.replace(/\s+/g, " ").trim(), key)
  }
  return builtInKeys.get(source.replace(/\s+/g, " ").trim())
}

function translate(
  locale: PmCopyLocale,
  key: string,
  values: PmCopyValues = {},
): string {
  const value =
    messages[locale][key] ?? messages[defaultLocale][key] ?? key
  const template =
    typeof value === "string"
      ? value
      : value[
          new Intl.PluralRules(locale).select(
            Number(values.count ?? values.value0 ?? 0),
          ) === "one"
            ? "one"
            : "other"
        ]
  return template.replace(/\{([\w]+)\}/g, (placeholder, name: string) => {
    if (!Object.hasOwn(values, name)) return placeholder
    const value = values[name]
    return typeof value === "object"
      ? translate(locale, value.key, value.values)
      : String(value)
  })
}

/** Library-owned presentation copy; business strings stay literal in contracts. */
export type PmCopy = {
  locale: PmCopyLocale
  setLocale: (locale: PmCopyLocale) => void
  /** Bilingual literal for view-owned copy: `text("项目", "Projects")`. */
  text: (zh: string, en: string) => string
  /** Keyed copy for the exported UI kit. Unknown keys render as the key. */
  t: (key: string, values?: PmCopyValues) => string
  builtIn: (source: string) => string
  resolve: (message: PmCopyMessage | undefined, fallback?: string) => string
  number: (value: number, options?: Intl.NumberFormatOptions) => string
  date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => string
}

type PmCopyContextValue = Pick<PmCopy, "locale" | "setLocale">
const PmCopyContext = createContext<PmCopyContextValue>({
  locale: defaultLocale,
  setLocale: () => {},
})

export type PmCopyProviderProps = {
  children: ReactNode
  locale?: PmCopyLocale
  defaultLocale?: PmCopyLocale
  onLocaleChange?: (locale: PmCopyLocale) => void
}

/** Scope-only provider: no storage, document, routing, network or host state. */
export function PmCopyProvider({
  children,
  locale: controlled,
  defaultLocale: initial = defaultLocale,
  onLocaleChange,
}: PmCopyProviderProps) {
  const [internal, setInternal] = useState<PmCopyLocale>(initial)
  const locale = controlled ?? internal
  const setLocale = useCallback(
    (next: PmCopyLocale) => {
      if (next === locale) return
      if (controlled === undefined) setInternal(next)
      onLocaleChange?.(next)
    },
    [controlled, locale, onLocaleChange],
  )
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale])
  return (
    <PmCopyContext.Provider value={value}>{children}</PmCopyContext.Provider>
  )
}

export function usePmCopy(): PmCopy {
  const { locale, setLocale } = useContext(PmCopyContext)
  return useMemo(
    () => ({
      locale,
      setLocale,
      text: (zh: string, en: string) => (locale === "en" ? en : zh),
      t: (key: string, values?: PmCopyValues) => translate(locale, key, values),
      builtIn: (source: string) => {
        const key = lookupBuiltIn(source)
        return key ? translate(locale, key) : source
      },
      resolve: (message?: PmCopyMessage, fallback = "") =>
        message ? translate(locale, message.key, message.values) : fallback,
      number: (value: number, options?: Intl.NumberFormatOptions) =>
        new Intl.NumberFormat(locale, options).format(value),
      date: (value: Date | number, options?: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(locale, options).format(value),
    }),
    [locale, setLocale],
  )
}

/** Only pass library-owned presentation metadata, never document or caller data. */
export function localizeStaticData<T>(data: T, locale: PmCopyLocale): T {
  if (typeof data === "string") {
    const key = lookupBuiltIn(data)
    return (key ? translate(locale, key) : data) as T
  }
  if (Array.isArray(data))
    return data.map((value) => localizeStaticData(value, locale)) as T
  if (data && typeof data === "object" && !("$$typeof" in data))
    return Object.fromEntries(
      Object.entries(data).map(([key, value]) => [
        key,
        localizeStaticData(value, locale),
      ]),
    ) as T
  return data
}
