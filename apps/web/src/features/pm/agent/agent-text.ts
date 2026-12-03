import { useI18n } from "@pm/ui/lib/i18n-provider"

/** PM's local copy of the Agent bilingual text helper. */
export function useAgentText() {
  const { locale } = useI18n()
  return (zh: string, en: string) => locale === "en" ? en : zh
}
