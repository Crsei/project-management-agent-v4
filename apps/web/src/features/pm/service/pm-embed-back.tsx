import { ArrowLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n-provider"
import { isPmEmbedded, postPmEmbed } from "@/lib/embed"

/** Leaves the Paseo container; rendered only inside a same-origin embed. */
export function PmEmbedBack({ compact = false }: { compact?: boolean }) {
  const en = useI18n().locale === "en"
  if (!isPmEmbedded()) return null
  const label = en ? "Back to Paseo" : "返回 Paseo"
  return <Button
    variant="ghost"
    size={compact ? "icon" : "sm"}
    aria-label={label}
    title={label}
    onClick={() => postPmEmbed({ type: "pm:exit" })}
  >
    <ArrowLeft aria-hidden="true" />
    {!compact && <span>{label}</span>}
  </Button>
}
