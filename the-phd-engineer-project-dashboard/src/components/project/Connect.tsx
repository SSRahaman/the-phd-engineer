"use client";
import Link from "next/link";
import { Unlink } from "lucide-react";
import { stripTags } from "@/lib/longText";
import { ConfirmButton } from "../ConfirmButton";
import { Badge } from "../ui/Badge";
import { useFetched, type Failed } from "../ui/useFetched";

/*
  What both connection panels share: one row, and the apps of a picked bench.

  >>> A connection can be ended from EITHER end. The far end owns the wording (its role, what the
  two share), but a relationship you can see and cannot end is worse than one you cannot see.
*/

export interface ConnectionRowProps {
  name: string;
  refLabel?: string | null;
  /** Which app of the far end, when it is a bench. */
  app?: string | null;
  framework?: string | null;
  role?: string | null;
  note?: string | null;
  /** The far end's folder, as its device reported it. */
  path?: string | null;
  /** It points at this project instead of away from it; `viaApp` is the app of theirs doing so. */
  inbound?: boolean;
  viaApp?: string | null;
  href?: string;
  onRemove: () => void;
  removeQuestion?: string;
}

export function ConnectionRow({ name, refLabel, app, framework, role, note, path, inbound, viaApp, href, onRemove, removeQuestion }: ConnectionRowProps) {
  return (
    <li className="row">
      <span className="row-main">
        <span className="cluster">
          {href ? <Link className="row-title link" href={href}>{name}</Link> : <span className="row-title">{name}</span>}
          {app && <Badge tone="accent">{app}</Badge>}
          {inbound && <Badge tone="neutral">Incoming{viaApp ? ` from ${viaApp}` : ""}</Badge>}
        </span>
        <span className="row-meta">
          {refLabel && <span className="ref">{refLabel}</span>}
          {role && <span>{role}</span>}
          {framework && <span>{framework}</span>}
          {path && <span className="mono">{path}</span>}
        </span>
        {note && <span className="row-meta">{stripTags(note).trim()}</span>}
      </span>
      <span className="row-end is-inline">
        <ConfirmButton className="icon-btn" aria-label={`Disconnect ${name}`} question={removeQuestion ?? "Disconnect? It moves to the bin."} confirmLabel="Disconnect" onConfirm={onRemove}>
          <Unlink size={14} />
        </ConfirmButton>
      </span>
    </li>
  );
}

/**
 * The apps of a bench project, as its device reported them. `undefined` until an answer for THIS
 * project is in; an empty list for a project that is not a bench or has not reported.
 */
export function useProjectApps(projectId: string | null): { apps: string[] | undefined; failed: Failed | null } {
  const { data, failed } = useFetched<{ facet: { apps?: { name: string }[] } | null }>(projectId ? `/api/projects/${projectId}/facets/frappe` : null);
  return { apps: !projectId ? [] : data ? (data.facet?.apps ?? []).map((a) => a.name).filter(Boolean) : undefined, failed };
}
