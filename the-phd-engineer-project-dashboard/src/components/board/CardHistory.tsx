import { MarkdownViewer } from "../MarkdownViewer";
import { ArrowRight } from "lucide-react";
import type { CardMove } from "@/lib/store/types";
import { LoadFailed } from "../ui/LoadFailed";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import type { Failed } from "../ui/useFetched";
import { actorName } from "./model";

/**
 * A card's whole life, newest first: created, edited, moved (with the remark that came with the
 * move) and feedback — each with who did it and when. Claude's moves and yours are one list.
 *
 * No `moves` means "not loaded": it is on its way, or it `failed`.
 */
export function CardHistory({ moves, failed }: { moves: CardMove[] | undefined; failed: Failed | null }) {
  if (failed) return <><LoadFailed what="The history" line {...failed} />{moves && <CardHistory moves={moves} failed={null} />}</>;
  if (!moves) return <p className="muted row"><Spinner label="Loading history" /> Loading history</p>;
  if (moves.length === 0) return <p className="muted">No history yet.</p>;
  return (
    <ol className="history">
      {moves.map((m) => (
        <li key={m.id}>
          <div className="history-head">
            <span className="history-what">
              {m.kind === "move" ? (
                <span className="cluster">{m.fromCol || "Unknown lane"} <ArrowRight size={14} className="muted" aria-label="to" /> {m.toCol || "Unknown lane"}</span>
              ) : m.kind === "create" ? `Created${m.toCol ? ` in ${m.toCol}` : ""}`
                : m.kind === "edit" ? m.note || "Edited"
                : "Feedback"}
            </span>
            <span className="meta">{actorName(m.by, m.person)} · <RelativeTime iso={m.createdAt} /></span>
          </div>
          {/* A move's remark and a piece of feedback are rich text; an edit's note IS its heading. */}
          {m.note && (m.kind === "move" || m.kind === "feedback") && (
            <MarkdownViewer value={m.note} rich title="Card history" className="history-note" />
          )}
        </li>
      ))}
    </ol>
  );
}
