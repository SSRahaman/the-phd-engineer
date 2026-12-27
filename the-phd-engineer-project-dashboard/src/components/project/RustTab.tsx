"use client";
import type { RustFacet } from "@/lib/deviceData";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  Rust — the Cargo workspace as a device reported it: toolchain and edition, then every crate with
  its kind, version, features and the OTHER workspace crates it depends on (the internal graph).

  >>> Read-only and dated. The server has no workspace to inspect; `phd index` in the project
  folder is what sends this, so the header says which device did and how long ago.
*/

export function RustTab({ projectId }: { projectId: string }) {
  const { data, failed } = useFetched<{ facet: RustFacet | null }>(`/api/projects/${projectId}/facets/rust`);
  if (!data) return failed ? <LoadFailed what="The workspace" {...failed} /> : <Spinner label="Loading the workspace" />;
  const { facet } = data;
  if (!facet) {
    return (
      <div className="panel">
        <EmptyState title="No device has reported this workspace yet." body={<>Run <code className="code">{"phd\u00a0index"}</code> in the project folder.</>} />
      </div>
    );
  }
  const list = (items: string[]) => (items.length ? items.join(", ") : <span className="muted">None</span>);

  return (
    <div className="stack">
      {failed && <LoadFailed what="The workspace" {...failed} />}
      <section className="panel" aria-labelledby="rust-workspace">
        <header className="panel-header">
          <h2 id="rust-workspace" className="section-title">Workspace</h2>
          <span className="meta">Reported <RelativeTime iso={facet.at} /> by {facet.deviceName ?? "a device"}</span>
        </header>
        <dl className="facts">
          <dt>Toolchain</dt><dd>{facet.toolchain ?? <span className="muted">Not pinned</span>}</dd>
          <dt>Edition</dt><dd>{facet.edition ?? <span className="muted">Not set</span>}</dd>
          <dt>Minimum Rust version</dt><dd>{facet.msrv ?? <span className="muted">Not set</span>}</dd>
          {facet.profiles.length > 0 && <><dt>Profiles</dt><dd>{facet.profiles.join(", ")}</dd></>}
          {facet.workspaceRoot && <><dt>Folder on that device</dt><dd className="mono">{facet.workspaceRoot}</dd></>}
        </dl>
      </section>

      <section className="panel" aria-labelledby="rust-crates">
        <header className="panel-header">
          <h2 id="rust-crates" className="section-title">Crates</h2>
          <span className="count" aria-label={`${facet.crates.length} crates`}>{facet.crates.length}</span>
        </header>
        {facet.crates.length === 0 ? <p className="muted">The workspace has no member crates.</p> : (
          <div className="scroll-x">
            <table className="table">
              <thead><tr><th>Crate</th><th>Kind</th><th>Version</th><th>Features</th><th>Uses (in this workspace)</th></tr></thead>
              <tbody>
                {facet.crates.map((c) => (
                  <tr key={c.path || c.name}>
                    <td data-label="Crate"><span className="mono">{c.name}</span>{c.path && <div className="meta">{c.path === "." ? "repository root" : c.path}</div>}</td>
                    <td data-label="Kind">{list(c.kinds)}</td>
                    <td data-label="Version">{c.version ?? <span className="muted">None</span>}</td>
                    <td data-label="Features">{list(c.features)}</td>
                    <td data-label="Uses">{list(c.uses)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {facet.dependencies.length > 0 && (
        <section className="panel" aria-labelledby="rust-deps">
          <header className="panel-header">
            <h2 id="rust-deps" className="section-title">Direct dependencies</h2>
            <span className="count" aria-label={`${facet.dependencies.length} dependencies`}>{facet.dependencies.length}</span>
          </header>
          <ul className="cluster">
            {facet.dependencies.map((d) => <li key={d.name} className="tag"><span>{d.name}</span>{d.version && <span className="muted">{d.version}</span>}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
