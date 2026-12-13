"use client";
import { ArrowRight, ArrowLeft, Boxes, Server, FolderTree, Unlink } from "lucide-react";
import { ConfirmButton } from "./ConfirmButton";

/*
  The shared vocabulary of BOTH connect panels — the app-wise one on the Frappe tab and the
  project-level one on a non-Frappe Overview.

  >>> WHY shared and not copied: the two panels answer the same question at different grains
  ("which app works with what" vs "which project works with what"), and a person moving between
  them should be looking at one control they already understand. Two copies of the markup would
  drift the first time either side was touched — the same way two copies of a row converter drifted
  until one of them quietly stopped normalizing. One definition, both callers.
*/

/**
 * One numbered, labelled step of a connect form.
 *
 * >>> Every field carries a NUMBER and a QUESTION. Unlabelled inputs of the same colour read as a
 * single undifferentiated block: a person can't tell what is being asked and types the answer into
 * the wrong one.
 */
export function Field({ n, label, hint, children }: { n: number; label: React.ReactNode; hint?: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "grid", gap: ".3rem" }}>
      <span style={{ display: "flex", alignItems: "baseline", gap: ".4rem", flexWrap: "wrap" }}>
        <span className="chip" style={{ fontSize: ".62rem", fontWeight: 700, padding: ".05rem .34rem", background: "color-mix(in srgb,var(--accent) 14%,transparent)", color: "var(--accent)" }}>{n}</span>
        <span style={{ fontSize: ".8rem", fontWeight: 600 }}>{label}</span>
        {hint && <span className="muted" style={{ fontSize: ".7rem" }}>{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** The panel a connect form sits in — a distinct, bounded surface, not more of the same page. */
export function ConnectForm({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gap: ".85rem", padding: ".9rem", background: "var(--sunken)", borderRadius: 10, border: "1px solid var(--line)" }}>
      {children}
    </div>
  );
}

export interface ConnRowProps {
  /** The far end's name and #ref. */
  name: string;
  refLabel?: string | null;
  /** Which app of the far end, when it is a bench. */
  app?: string | null;
  framework?: string | null;
  /** What the far end is to us. */
  role?: string | null;
  /** What the two share. */
  note?: string | null;
  /** The far end's real folder — what the AI is handed. */
  path?: string | null;
  /** Points at us rather than away from us. */
  inbound?: boolean;
  /** For an inbound row: which of THEIR apps is reaching in. */
  viaApp?: string | null;
  /** Where clicking the name goes. */
  href?: string;
  /** Ending the connection. Offered from BOTH ends — see the note below. */
  onRemove?: () => void;
  removeQuestion?: string;
}

/**
 * One connection, in either direction.
 *
 * >>> An inbound row can be disconnected too. The far end owns the WORDING (its role, what they
 * share) and that stays theirs, but a relationship you can see and not end is worse than one you
 * cannot see.
 */
export function ConnRow({
  name, refLabel, app, framework, role, note, path, inbound, viaApp, href, onRemove,
  removeQuestion,
}: ConnRowProps) {
  const title = (
    <>
      <strong style={{ fontSize: ".85rem" }}>{name}</strong>
      {refLabel && <span className="chip muted" style={{ fontSize: ".62rem" }}>{refLabel}</span>}
      {app && <span className="chip" style={{ fontSize: ".62rem", display: "inline-flex", alignItems: "center", gap: ".2rem", color: "var(--accent)" }}><Boxes size={9} /> {app}</span>}
      {role && <span className="muted" style={{ fontSize: ".74rem" }}>— {role}</span>}
      {framework && <span className="chip muted" style={{ fontSize: ".62rem" }}>{framework}</span>}
    </>
  );
  return (
    <div className="card" style={{ padding: ".55rem .7rem", display: "grid", gap: ".25rem", borderLeft: `3px solid ${inbound ? "var(--line)" : "var(--accent)"}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap" }}>
        {inbound ? <ArrowLeft size={13} color="var(--muted)" /> : (framework === "frappe" ? <Server size={13} color="var(--accent)" /> : <ArrowRight size={13} color="var(--accent)" />)}
        {href
          ? <a href={href} style={{ display: "flex", alignItems: "center", gap: ".4rem", flexWrap: "wrap", textDecoration: "none", color: "inherit", minWidth: 0 }}>{title}</a>
          : title}
        {inbound && viaApp && <span className="muted" style={{ fontSize: ".68rem", marginLeft: "auto" }}>via its <strong>{viaApp}</strong></span>}
        {onRemove && (
          <ConfirmButton className="btn btn-ghost" style={{ padding: ".1rem .3rem", ...(inbound && viaApp ? {} : { marginLeft: "auto" }) }}
            question={removeQuestion ?? "Disconnect? It goes to the Bin."} confirmLabel="Disconnect" onConfirm={onRemove}>
            <Unlink size={12} color="var(--danger)" />
          </ConfirmButton>
        )}
      </div>
      {path && (
        <code className="muted" style={{ fontSize: ".68rem", wordBreak: "break-all", display: "flex", alignItems: "center", gap: ".25rem" }}>
          <FolderTree size={10} /> {path}
        </code>
      )}
      {note && <p className="muted" style={{ fontSize: ".74rem", margin: 0 }}>{note.replace(/<[^>]+>/g, " ").trim()}</p>}
    </div>
  );
}

/** The heading above a group of rows ("Connects to this project"). */
export function RowsHeading({ children }: { children: React.ReactNode }) {
  return (
    <span className="muted" style={{ fontSize: ".7rem", fontWeight: 650, letterSpacing: ".04em", textTransform: "uppercase" }}>
      {children}
    </span>
  );
}
