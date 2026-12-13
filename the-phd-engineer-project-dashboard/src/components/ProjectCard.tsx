"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FolderGit2, ArrowRight, Trash2 } from "lucide-react";
import { humanBytes } from "@/lib/fmt";
import { toast } from "./Toaster";
import { ConfirmButton } from "./ConfirmButton";

/*
  One project on the Projects list. The card body is a Link into the project; a footer
  carries the Delete control as a SIBLING of the Link (never inside it) so confirming a
  delete can't also navigate — the same shape MindmapTab uses for its map cards.

  >>> RULE: deleting a project is DATABASE-ONLY. `DELETE /api/projects/{id}` snapshots the
  project's rows to the Bin (restorable) and removes them; it NEVER touches the folder on
  disk — the dashboard only ever reads/indexes a rootPath, it does not own it. The confirm
  copy states that promise so no one fears for their files.
*/

export interface ProjectCardData {
  id: string; name: string; rootPath: string | null; sizeBytes: number | null; fileCount: number | null; techCount: number;
}

export function ProjectCard({ p }: { p: ProjectCardData }) {
  const router = useRouter();
  async function remove() {
    const res = await fetch(`/api/projects/${p.id}`, { method: "DELETE" });
    if (res.ok) { toast(`Removed “${p.name}” from the dashboard — your folder is untouched.`, "success"); router.refresh(); }
    else toast((await res.json().catch(() => ({}))).error || "Could not delete the project.", "error");
  }
  return (
    <div className="card" style={{ padding: "1rem", display: "flex", flexDirection: "column" }}>
      <Link href={`/projects/${p.id}`} style={{ display: "block" }}>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
          <FolderGit2 size={18} color="var(--accent)" /> <span style={{ fontWeight: 600 }}>{p.name}</span>
          <ArrowRight size={14} className="muted" style={{ marginLeft: "auto" }} />
        </div>
        {p.rootPath && <div className="muted" style={{ fontSize: ".72rem", marginTop: ".4rem", fontFamily: "ui-monospace, monospace", wordBreak: "break-all" }}>{p.rootPath}</div>}
        {p.sizeBytes != null && <div className="muted" style={{ fontSize: ".72rem", marginTop: ".3rem" }}>{humanBytes(p.sizeBytes)} · {p.fileCount?.toLocaleString()} files · {p.techCount} tech</div>}
      </Link>
      <div style={{ marginTop: ".7rem", paddingTop: ".6rem", borderTop: "1px solid var(--line)", display: "flex", justifyContent: "flex-end" }}>
        <ConfirmButton className="btn btn-ghost" style={{ padding: ".2rem .45rem", fontSize: ".74rem", color: "var(--muted)" }}
          title="Remove from the dashboard (your folder is not touched)"
          question="Remove from dashboard? Folder untouched · restore from Bin." confirmLabel="Delete" onConfirm={remove}>
          <Trash2 size={13} color="var(--danger)" /> Delete
        </ConfirmButton>
      </div>
    </div>
  );
}
