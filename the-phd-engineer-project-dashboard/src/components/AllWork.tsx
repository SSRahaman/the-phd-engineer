"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ListTodo, Bug, Lightbulb } from "lucide-react";
import { Dropdown } from "./Dropdown";

/*
  One place for EVERY project's open work — tasks, bugs and improvements in three columns,
  each item stamped with its project and linking to it. Filter by project. Read-only
  aggregation (the board itself stays per-project + AI-managed).
*/

type WorkItem = { id: string; ref: string; kind: string; title: string; projectId: string; projectName: string };
type Data = { projects: { id: string; name: string }[]; items: WorkItem[] };

const KINDS = [
  { key: "task", label: "Tasks", color: "var(--accent)", Icon: ListTodo },
  { key: "issue", label: "Bugs", color: "var(--danger)", Icon: Bug },
  { key: "improvement", label: "Improvements", color: "var(--ok)", Icon: Lightbulb },
] as const;

export function AllWork() {
  const [data, setData] = useState<Data | null>(null);
  const [project, setProject] = useState("");
  useEffect(() => { fetch("/api/all-work").then((r) => r.json()).then(setData).catch(() => setData({ projects: [], items: [] })); }, []);

  if (!data) return <p className="muted" style={{ fontSize: ".85rem" }}>Gathering work across every project…</p>;
  const items = data.items.filter((it) => !project || it.projectId === project);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: ".6rem", marginBottom: "1rem", flexWrap: "wrap" }}>
        <span className="muted" style={{ fontSize: ".8rem" }}>{items.length} open across {project ? 1 : data.projects.length} project{!project && data.projects.length === 1 ? "" : "s"}</span>
        <div style={{ marginLeft: "auto", width: 240 }}>
          <Dropdown value={project} onChange={setProject} size="sm"
            options={[{ value: "", label: "All projects" }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} />
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "1rem", alignItems: "start" }}>
        {KINDS.map(({ key, label, color, Icon }) => {
          const list = items.filter((it) => it.kind === key);
          return (
            <div key={key} className="card" style={{ padding: ".6rem", background: "var(--surface)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: ".4rem", padding: ".2rem .3rem .5rem", fontWeight: 650 }}>
                <Icon size={15} color={color} /> {label}
                <span className="muted" style={{ fontSize: ".75rem", marginLeft: "auto" }}>{list.length}</span>
              </div>
              <div style={{ display: "grid", gap: ".4rem" }}>
                {list.length === 0 ? <div className="muted" style={{ fontSize: ".75rem", padding: ".4rem .3rem" }}>—</div> : list.map((it) => (
                  <Link key={it.id} href={`/projects/${it.projectId}`} className="card phd-drive-card"
                    style={{ padding: ".55rem .65rem", display: "block", textDecoration: "none", borderLeft: `3px solid ${color}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: ".35rem" }}>
                      <span className="chip" style={{ fontSize: ".64rem" }}>{it.projectName}</span>
                      <span className="muted" style={{ fontFamily: "ui-monospace, monospace", fontSize: ".66rem", marginLeft: "auto" }}>#{it.ref}</span>
                    </div>
                    <div style={{ fontSize: ".82rem", fontWeight: 500, marginTop: ".25rem", color: "var(--ink)" }}>{it.title}</div>
                  </Link>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
