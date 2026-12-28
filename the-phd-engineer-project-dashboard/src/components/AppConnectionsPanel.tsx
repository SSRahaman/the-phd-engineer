"use client";
import type { AllConnections } from "@/lib/connections";
import { frameworkLabel, hasFramework } from "@/lib/frameworks";
import type { AppConnectionView } from "@/lib/store/types";
import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { sentence } from "./auth/api";
import { failure, refusal, send } from "./board/api";
import { Dropdown } from "./Dropdown";
import { MultiSelect } from "./MultiSelect";
import { toast } from "./Toaster";
import { ConnectionRow, GroupRow, useProjectApps, withWords, type ConnectionRowProps } from "./project/Connect";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { startHere } from "./ui/startHere";
import { useFocusBack } from "./ui/useFocusBack";
import { anyFailed, useFetched } from "./ui/useFetched";

/*
  Connections of ONE app of a bench.

  >>> WHY this is separate from the project-level panel: a bench is a container of independent
  apps, and a project group is one membership for the whole project. With groups alone every app
  inherited the same connections. Here the connection belongs to the app, so a bench does
  not show the project-level panel: one panel saying the precise thing (`OverviewTab` has the exceptions).

  >>> Both directions are listed: one of our apps reaching out, and someone else's app reaching in.
  >>> Connecting to a bench names at least one of its apps; "the whole bench" is not a thing to
  depend on. One connection is created per chosen app.
  >>> `phd link --all` connects whole projects and says which app of the bench they build on. They stand here as well, or the
  page says "nothing" while a mobile app calls this very app (#card1718). Overview is the one place to end that.
*/

type Conn = AppConnectionView;
type Proj = { id: string; name: string; framework: string | null };

const EMPTY = { pick: "", apps: [] as string[], role: "", note: "" };

/** `only`: the bench has no other app of its own. Undefined as long as nobody knows. */
export function AppConnectionsPanel({ projectId, app, only }: { projectId: string; app: string; only: boolean | undefined }) {
  const conns = useFetched<AllConnections>(`/api/projects/${projectId}/connections?app=${encodeURIComponent(app)}&all=1`);
  const projects = useFetched<Proj[]>("/api/projects");
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [panel, openButton, closing] = useFocusBack();
  const [busy, setBusy] = useState(false);

  const picked = projects.data?.find((p) => p.id === form?.pick) ?? null;
  const toBench = !!picked && hasFramework(picked.framework, "frappe");
  const { apps: farApps, failed: appsFailed } = useProjectApps(toBench && picked ? picked.id : null);
  // An app cannot connect to itself, so this bench's own app is never on offer.
  const offered = (farApps ?? []).filter((a) => !(picked?.id === projectId && a === app));

  function close() { closing(); setForm(null); }
  async function connect() {
    if (!form || !picked) return;
    if (toBench && offered.length > 0 && form.apps.length === 0) { toast(`Choose which apps of ${picked.name} this connects to.`, "warning"); return; }
    setBusy(true);
    const targets: (string | undefined)[] = toBench && form.apps.length ? form.apps : [undefined];
    const failed: string[] = [];
    for (const far of targets) {
      const reply = await send("POST", `/api/projects/${projectId}/connections`, { app, connectedId: picked.id, connectedApp: far, role: form.role.trim() || undefined, note: form.note.trim() || undefined });
      if (reply.ok) continue;
      // The next app would get the same answer. What is connected by now shows in the list.
      if (reply.status === 0 || reply.status === 401) { setBusy(false); toast(failure(`${far ?? picked.name} was not connected.`, reply), "error"); conns.reload(); return; }
      failed.push(sentence(`${far ?? picked.name}: ${refusal("It was not connected.", reply)}`));
    }
    setBusy(false);
    if (failed.length > 0) toast(failed.join(" "), failed.length === targets.length ? "error" : "warning");
    if (failed.length === targets.length) return;
    close();
    conns.reload();
  }
  async function remove(c: Conn) {
    const reply = await send("DELETE", `/api/connections/${c.id}`);
    if (!reply.ok) { toast(failure("That was not disconnected.", reply), "error"); return; }
    conns.reload();
  }

  const words = (c: Conn): Pick<ConnectionRowProps, "id" | "projectId" | "role" | "note" | "onSaved" | "onStale"> => ({
    id: c.id, projectId, role: c.role, note: c.note, onStale: conns.reload,
    onSaved: (saved) => conns.setData((now) => ({ ...now!, connections: withWords(now?.connections ?? [], c.id, saved) })),
  });

  const all = conns.data?.connections ?? [];
  const outgoing = all.filter((c) => !c.inbound);
  const incoming = all.filter((c) => c.inbound);
  const group = conns.data?.group, inGroup = conns.data?.connected.filter((r) => r.source === "group") ?? [], here = group?.app === app || only;
  const overview = (text: string) => <Link className="link" href={`/projects/${projectId}`}>{text}</Link>;
  const failed = anyFailed(conns, projects);

  return (
    <section ref={panel} className="panel" aria-labelledby="app-connections-title">
      <header className="panel-header">
        <h2 id="app-connections-title" className="section-title">Connections of {app}</h2>
        {!form && <button ref={openButton} type="button" className="btn btn-sm" disabled={!projects.data} onClick={() => setForm(EMPTY)}><Plus size={13} aria-hidden /> Connect a project</button>}
      </header>
      <div className="stack">
        {conns.data === undefined && <Spinner label="Loading connections" />}
        {failed && <LoadFailed what="The connected projects" line {...failed} />}
        {conns.data && all.length === 0 && inGroup.length === 0 && !form && <p className="muted">Nothing is connected to this app.</p>}

        {outgoing.length > 0 && (
          <ul className="list">
            {outgoing.map((c) => (
              <ConnectionRow key={c.id} {...words(c)} name={c.otherName} refLabel={c.otherRef} app={c.connectedApp} path={c.otherRootPath}
                href={`/projects/${c.connectedId}`} onRemove={() => void remove(c)} />
            ))}
          </ul>
        )}
        {incoming.length > 0 && (
          <ul className="list">
            {incoming.map((c) => (
              <ConnectionRow key={c.id} {...words(c)} name={c.otherName} refLabel={c.otherRef} path={c.otherRootPath} inbound viaApp={c.appRef}
                href={`/projects/${c.projectId}`} onRemove={() => void remove(c)} removeQuestion="Disconnect? That ends it for both projects. It moves to the bin." />
            ))}
          </ul>
        )}
        {group && inGroup.length > 0 && here !== undefined && (here ? (
          <div className="stack-sm">
            <h3 className="label">Connected through {group.name}</h3>
            <ul className="list">
              {inGroup.map((r) => <GroupRow key={r.projectId} name={r.name} refLabel={r.ref} app={r.app} role={r.role} path={r.path} href={`/projects/${r.projectId}`} />)}
            </ul>
            <p className="hint">These projects are connected as a whole. You change that under {overview("Overview → Connected projects")}.</p>
          </div>
        ) : <p className="muted">The projects of its group are on {overview("Overview")}.</p>)}

        {form && (
          <form ref={startHere} className="stack form-narrow" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
            <Field label="Project">
              <Dropdown value={form.pick} onChange={(pick) => setForm({ ...form, pick, apps: [] })} placeholder="Choose a project" width="100%"
                options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.id === projectId ? `${p.name} (another app of this bench)` : p.framework ? `${p.name} (${frameworkLabel(p.framework)})` : p.name }))} />
            </Field>
            {toBench && (
              <Field label={`Apps of ${picked?.name ?? "the bench"}`}>
                {farApps === undefined ? (appsFailed ? <LoadFailed what="The apps of that bench" line {...appsFailed} /> : <Spinner label="Reading its apps" />)
                  : offered.length === 0 ? <p className="muted">No device has reported the apps of that bench.</p>
                  : <MultiSelect values={form.apps} onChange={(apps) => setForm({ ...form, apps })} noun="apps" placeholder="Choose apps" ariaLabel={`Apps of ${picked?.name ?? "the bench"}`} options={offered.map((a) => ({ value: a, label: a }))} />}
              </Field>
            )}
            <Field label="Its role" hint="Optional. What the project you choose is to this app. For example: cloud service, mobile app, shared backend.">
              <input className="input" maxLength={80} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
            </Field>
            <Field label="What they share" hint="Optional. Claude reads this before changing anything that crosses the boundary.">
              <input className="input" maxLength={4000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </Field>
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={busy || !form.pick || !!appsFailed}>Connect</button>
              <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
