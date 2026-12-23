import type { CardInfo } from "@/lib/store/types";
import { Badge } from "../ui/Badge";
import { KIND_LABEL, PRIORITY_LABEL } from "./model";

/**
 * What a card shows on the board: its title, then ONE meta line —
 * `#ref` · kind · priority (only when set) · app (on a bench) · tags.
 *
 * >>> RULE: nothing here is coloured for decoration. A bug is a card with a "Bug" badge that SAYS
 * bug — no tinted background, no colour bar, no halo. Priority is text.
 * >>> Rendered with spans only: it sits inside the tile's <button>.
 */
export function CardFace({ card }: { card: CardInfo }) {
  return (
    <>
      <span className="card-title">{card.title}</span>
      <span className="card-meta">
        <span className="ref">#{card.ref || card.id.slice(0, 8)}</span>
        {card.kind && <Badge tone={card.kind === "bug" ? "danger" : "neutral"}>{KIND_LABEL[card.kind]}</Badge>}
        {card.priority && PRIORITY_LABEL[card.priority] && <span>{PRIORITY_LABEL[card.priority]} priority</span>}
        {card.appRef && <span className="mono">{card.appRef}</span>}
        {card.tags.map((t) => <span key={t} className="tag">{t}</span>)}
      </span>
    </>
  );
}
