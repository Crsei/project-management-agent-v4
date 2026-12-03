import type { ReactNode } from "react"
import { Bot } from "lucide-react"
import { Avatar } from "@/components/ui/avatar"
import presentation from "@/components/blocks/work-items.module.css"
import styles from "./agent-run-card.module.css"

type AgentRunCardProps = {
  id: string
  title: string
  agent?: string
  agentLogo?: ReactNode
  provider: string
  model: string
  folder: string
  projectLabel?: string
  projectNumber?: number
  branch?: string
  metadata: string
  metadataLabel: string
  metadataDateTime?: string
  step: string
  previewLabel: string
  onOpen: (trigger: HTMLButtonElement) => void
}

export function AgentRunCard({
  id,
  title,
  agent,
  agentLogo,
  provider,
  model,
  folder,
  projectLabel,
  projectNumber,
  branch,
  metadata,
  metadataLabel,
  metadataDateTime,
  step,
  previewLabel,
  onOpen,
}: AgentRunCardProps) {
  const runLocation = projectLabel ?? [folder, branch].filter(Boolean).join(" · ")
  const agentTitle = [agent, provider, model].filter(Boolean).join(" · ")
  const projectInitial = Array.from(folder.trim()).find(character => /[\p{L}\p{N}]/u.test(character))?.toLocaleUpperCase() ?? "?"

  return (
    <button
      type="button"
      className={`${presentation.card} ${styles.card}`}
      data-agent-run={id}
      aria-label={previewLabel}
      title={previewLabel}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <span className={presentation.cardIdentity}>
        <span className={`${presentation.cardTitle} ${styles.title}`} title={title}>{title}</span>
        {projectNumber !== undefined && <span className={styles.projectNumber} title={runLocation}>#{projectNumber}</span>}
      </span>
      <span className={presentation.cardProgress} title={step}>
        <span className={styles.truncate}>{step}</span>
      </span>
      <span className={presentation.cardMeta}>
        <span className={styles.agentMeta} title={agentTitle}>
          <span className={styles.agentLogo} aria-hidden="true">
            {agentLogo ?? (agent ? <Avatar name={agent} size={20} /> : <Bot size={15} />)}
          </span>
          {metadataDateTime
            ? <time className={styles.time} dateTime={metadataDateTime} title={metadataLabel} aria-label={metadataLabel}>{metadata}</time>
            : <span className={styles.time} title={metadataLabel} aria-label={metadataLabel}>{metadata}</span>}
        </span>
        <span className={presentation.cardMetaSpacer} />
        <span className={styles.projectMark} title={runLocation} role="img" aria-label={runLocation}>
          {projectInitial}
        </span>
      </span>
    </button>
  )
}
