import { usePmCopy } from "../../lib/pm-copy"
import type { CanvasNoteRecord } from "../../lib/canvas-model"
import { redactText } from "../../lib/redact"
import styles from "./canvas-annotations.module.css"

/** An annotation, with no discussion thread or execution semantics. */
export function CanvasNote({
  note,
  selected,
}: {
  note: CanvasNoteRecord
  selected?: boolean
}) {
  const { t } = usePmCopy()

  return (
    <section
      className={styles.note}
      data-selected={selected || undefined}
      data-canvas-note={note.id}
    >
      <strong>{t("canvasNote.workflowNote")}</strong>
      <p>{redactText(note.text)}</p>
    </section>
  )
}
