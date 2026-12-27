"use client";
import { useState } from "react";
import type { Project } from "@/lib/store/types";
import { AppScopePicker, useBenchApps } from "../AppScope";
import { Badge } from "../ui/Badge";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";
import { NoIndex } from "./NoIndex";

/*
  Features — each part of the codebase with what it is for, its folders, and the open cards
  against it.

  >>> Two halves. The folders and the open cards are DERIVED from the pushed index and the board.
  The purpose, use cases and "how to get there" are prose Claude writes through the features API;
  until it has, a feature shows its folders only — never a placeholder sentence.

  >>> Features are per APP on a bench, like the SOP, docs and notes.
*/

interface Feature {
  name: string; tag: string; dirs: string[]; purpose: string | null; useCases: string[]; navigation: string | null;
  open: { id: string; ref: string | null; kind: string | null; title: string; lane: string }[];
}

export function FeaturesTab({ project: p }: { project: Project }) {
  const apps = useBenchApps(p.id);
  const [app, setApp] = useState(p.frappeApp ?? "");
  // `indexedAt` is in the address so a fresh index from a device re-reads the list.
  const { data, failed } = useFetched<{ features: Feature[] }>(`/api/projects/${p.id}/features?v=${encodeURIComponent(p.indexedAt ?? "")}${app ? `&app=${encodeURIComponent(app)}` : ""}`);
  const features = data?.features;

  return (
    <div className="stack">
      <div className="toolbar">
        <AppScopePicker apps={apps} value={app} onChange={setApp} noun="features" />
        {data === undefined && <Spinner label="Loading features" />}
        {features && features.length > 0 && p.depGraph && !app && (
          <span className="meta">{features.length} features, {p.depGraph.edges.length} links between them, {p.depGraph.sourceFiles.toLocaleString("en-US")} source files read</span>
        )}
      </div>

      {failed && <LoadFailed what="The features" {...failed} />}
      {features && features.length === 0 && (app
        ? <div className="panel"><EmptyState title={`No device has reported features for ${app}.`} body={<>Run <code className="code">{"phd\u00a0index"}</code> in the bench folder.</>} /></div>
        : <NoIndex title={p.indexedAt ? "The last index found no features." : undefined} />)}

      {features && features.length > 0 && (
        <ul className="list card">
          {features.map((f) => (
            <li key={f.tag} className="row is-top">
              <div className="row-main">
                <span className="row-title">{f.name}</span>
                {f.purpose && <p>{f.purpose}</p>}
                {f.useCases.length > 0 && <ul className="phd-rich">{f.useCases.map((u) => <li key={u}>{u}</li>)}</ul>}
                {f.navigation && <p className="meta">Found at: {f.navigation}</p>}
                <span className="row-meta">{f.dirs.map((d) => <span key={d} className="mono">{d}</span>)}</span>
                {f.open.length > 0 && (
                  <span className="cluster">
                    {f.open.map((c) => (
                      <span key={c.id} className="cluster" title={c.title}>
                        <Badge tone={c.kind === "bug" ? "danger" : "neutral"}>{c.kind === "bug" ? "Bug" : "Task"}</Badge>
                        <span className="ref">#{c.ref || c.id.slice(0, 8)}</span>
                      </span>
                    ))}
                  </span>
                )}
              </div>
              <span className="row-end ref">{f.tag}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
