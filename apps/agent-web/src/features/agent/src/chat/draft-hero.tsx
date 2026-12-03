import "./draft-hero.css";

/**
 * Empty-session hero: only the headline. Project/folder selection stays in the
 * session details and composer reference action, so the hero does not repeat
 * the workspace name or execution target below the title.
 */
export function DraftHero({ title, alternateLabel, onAlternate }: { title: string; alternateLabel?: string; onAlternate?: () => void }) {
  return (
    <div className="draft-hero" data-draft-hero>
      <h1 className="draft-hero-title">{title}</h1>
      {alternateLabel && onAlternate && (
        <button type="button" className="draft-hero-alternate" onClick={onAlternate}>
          {alternateLabel}
        </button>
      )}
    </div>
  );
}
