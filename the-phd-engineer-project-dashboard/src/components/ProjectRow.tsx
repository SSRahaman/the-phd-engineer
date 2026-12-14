"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Ellipsis, Trash2 } from "lucide-react";
import { toast } from "./Toaster";
import { Dialog } from "./ui/Dialog";
import { MenuButton } from "./ui/Menu";
import { RelativeTime } from "./ui/RelativeTime";
import { Swatch } from "./ui/Swatch";

/*
  One project on the Projects list: the row opens the project; its menu holds Delete.

  >>> RULE: deleting a project removes it from the DASHBOARD. Its rows (board, cards, notes) go to
  the Bin and can be restored; the code on your machines is never touched — the server cannot
  reach it. The confirmation says so, so nobody fears for their files.
  >>> Delete is two steps and sits in a menu, apart from the row's main action.
*/

export interface ProjectRowData {
  id: string;
  name: string;
  /** e.g. "proj7" — shown as #proj7. */
  projectRef: string;
  brandColor: string | null;
  /** The framework's label ("Next.js"), or null. */
  framework: string | null;
  /** "github.com/acme/checkout", or null. */
  repo: string | null;
  updatedAt: string;
}

export function ProjectRow({ project: p }: { project: ProjectRowData }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  async function remove() {
    setBusy(true);
    const res = await fetch(`/api/projects/${p.id}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
      toast(why || "The project was not deleted. Check the connection and try again.", "error");
      return;
    }
    setAsking(false);
    toast(`${p.name} moved to the Bin.`, "success");
    router.refresh();
  }

  return (
    <li className="row">
      <Swatch color={p.brandColor} />
      <span className="row-main">
        <Link href={`/projects/${p.id}`} className="row-title row-link">{p.name}</Link>
        <span className="row-meta">
          <span className="ref">#{p.projectRef}</span>
          {p.framework && <span>{p.framework}</span>}
          {p.repo && <span className="truncate">{p.repo}</span>}
        </span>
      </span>
      <span className="row-end is-inline">
        <RelativeTime iso={p.updatedAt} className="hide-phone" />
        <MenuButton label={`Options for ${p.name}`}
          items={[{ id: "delete", label: "Delete project", icon: <Trash2 size={14} aria-hidden />, danger: true, onSelect: () => setAsking(true) }]}>
          <Ellipsis size={16} aria-hidden />
        </MenuButton>
      </span>
      <Dialog open={asking} onClose={() => setAsking(false)} title={`Delete ${p.name}?`}
        footer={<>
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void remove()}>Delete project</button>
          <button type="button" className="btn" data-autofocus onClick={() => setAsking(false)}>Cancel</button>
        </>}>
        <p>The project, its board and its cards move to the Bin, where they can be restored. The code on your machines is not touched.</p>
      </Dialog>
    </li>
  );
}
