"use client";
import { frameworkLabel, hasFramework } from "@/lib/frameworks";
import { useState } from "react";
import { Plus, Unlink } from "lucide-react";
import type { ServiceRow } from "@/lib/services";
import { refusal, send, type Reply } from "./board/api";
import { ConfirmButton } from "./ConfirmButton";
import { Dropdown } from "./Dropdown";
import { MultiSelect } from "./MultiSelect";
import { toast } from "./Toaster";
import { ConnectionRow, useProjectApps } from "./project/Connect";
import { ServicesTable, useServices } from "./ServicesTable";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { startHere } from "./ui/startHere";
import { anyFailed, useFetched } from "./ui/useFetched";

/*
  Connected projects — the other projects this one shares services with (a backend, a mobile app,
  a cloud service). Members share a group, so from any one of them Claude is handed all the others:
  their roles and their folders. The table shows all of them, this one included (ServicesTable.tsx).

  >>> The role and the shared-services note are asked ONCE, while connecting, because they describe
  one connection. Two places to say the same thing is how they end up disagreeing.

  >>> A bench can take part as SEVERAL of its apps and a group cannot say that (membership is one
  row per project), so each chosen app is also recorded as an app-wise connection from the bench.
  Those are listed here as well: the far end is entitled to see, and to end, what points at it.
*/

type Group = { id: string; ref: string; name: string; description: string | null; members: { id: string }[] };
type Proj = { id: string; name: string; framework: string | null };
type AppConn = { id: string; appRef: string; connectedApp: string | null; role: string | null; note: string | null; inbound: boolean; otherName: string; otherRootPath: string | null };

const EMPTY = { pick: "", role: "", note: "", apps: [] as string[] };

export function ConnectionsPanel({ project, onUpdate }: {
  project: { id: string; name: string; groupId: string | null; groupRole: string | null };
  /** This project joined or left a group: the page should read it again. */
  onUpdate: () => void;
}) {
  const groups = useFetched<Group[]>("/api/groups");
  const projects = useFetched<Proj[]>("/api/projects");
  const appConns = useFetched<{ connections: AppConn[] }>(`/api/projects/${project.id}/connections`);
  const services = useServices(project.id, project.groupId ? "group" : null);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [busy, setBusy] = useState(false);

  const picked = projects.data?.find((p) => p.id === form?.pick) ?? null;
  const { apps: pickApps = [], failed: appsFailed } = useProjectApps(picked && hasFramework(picked.framework, "frappe") ? picked.id : null);
  const current = groups.data?.find((g) => g.id === project.groupId) ?? null;
  const siblings = current ? current.members.filter((m) => m.id !== project.id) : [];
  const connections = appConns.data?.connections ?? [];
  const connectable = (projects.data ?? [])
    .filter((p) => p.id !== project.id && !siblings.some((m) => m.id === p.id))
    .map((p) => ({ value: p.id, label: p.framework ? `${p.name} (${frameworkLabel(p.framework)})` : p.name }));

  function reloadAll() { groups.reload(); appConns.reload(); services.reload(); }

  async function connect() {
    if (!form || !picked) return;
    setBusy(true);
    const stop = (reply: Reply) => { setBusy(false); toast(refusal("The projects were not connected.", reply), "error"); };
    const role = form.role.trim(), note = form.note.trim();
    // >>> RULE: the project PATCH reads "" as "clear" — always send strings, never null.
    let groupId = project.groupId;
    if (!groupId) {
      const made = await send<{ id: string }>("POST", "/api/groups", { name: project.name });
      if (!made.data) return stop(made);
      groupId = made.data.id;
      const own = await send("PATCH", `/api/projects/${project.id}`, { groupId, groupRole: "" });
      if (!own.ok) return stop(own);
      onUpdate();
    }
    const joined = await send("PATCH", `/api/projects/${picked.id}`, { groupId, groupRole: role, groupAppRef: form.apps.length === 1 ? form.apps[0] : "" });
    if (!joined.ok) return stop(joined);
    const more: Reply[] = [];
    for (const app of form.apps) {
      more.push(await send("POST", `/api/projects/${picked.id}/connections`, { app, connectedId: project.id, role: role || undefined, note: note || undefined }));
    }
    // >>> With no app chosen there is no app row to carry the note, so it is appended to the
    // group's description, never written over what earlier connections said.
    if (form.apps.length === 0 && note && groupId) {
      const existing = (current?.description ?? "").trim();
      const line = `**${picked.name}**: ${note}`;
      more.push(await send("PATCH", `/api/groups/${groupId}`, { description: existing ? `${existing}\n${line}` : line }));
    }
    const lost = more.find((reply) => !reply.ok);
    if (lost) toast(refusal(form.apps.length ? "The projects are connected, but not every app of the bench." : "The projects are connected, but what they share was not saved.", lost), "error");
    setBusy(false);
    setForm(null);
    reloadAll();
  }
  async function disconnect(m: ServiceRow) {
    setBusy(true);
    const reply = await send("PATCH", `/api/projects/${m.projectId}`, { groupId: "", groupRole: "", groupAppRef: "" });
    setBusy(false);
    if (!reply.ok) { toast(refusal("That project was not disconnected.", reply), "error"); return; }
    reloadAll();
  }
  async function disconnectApp(c: AppConn) {
    const reply = await send("DELETE", `/api/connections/${c.id}`);
    if (!reply.ok) { toast(refusal("That app was not disconnected.", reply), "error"); return; }
    appConns.reload();
  }
  async function leave() {
    setBusy(true);
    const reply = await send("PATCH", `/api/projects/${project.id}`, { groupId: "", groupRole: "" });
    setBusy(false);
    if (!reply.ok) { toast(refusal("This project is still in the group.", reply), "error"); return; }
    onUpdate();
    reloadAll();
  }

  const failed = anyFailed(groups, projects, appConns);
  // >>> RULE: nothing can be connected before all three are here. The note is added to the group's description,
  // and one that is not known would be written over.
  const known = !!(groups.data && projects.data && appConns.data);
  return (
    <section className="panel" aria-labelledby="connections-title">
      <header className="panel-header">
        <h2 id="connections-title" className="section-title">Connected projects</h2>
        <span className="cluster">
          {current && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void leave()}>Leave group</button>}
          {!form && known && <button type="button" className="btn btn-sm" onClick={() => setForm(EMPTY)}><Plus size={13} aria-hidden /> Connect a project</button>}
        </span>
      </header>
      <div className="stack">
        {!known && !failed && <Spinner label="Loading connections" />}
        {failed && <LoadFailed what="The connected projects" line {...failed} />}
        {current && <p className="meta">Group {current.name} <span className="ref">#{current.ref}</span>{project.groupRole ? `, this project is the ${project.groupRole}` : ""}</p>}
        {known && siblings.length === 0 && connections.length === 0 && !form && <p className="muted">Not connected to any other project.</p>}

        {project.groupId && (
          <ServicesTable services={services} action={(m) => !m.own && (
            <ConfirmButton className="icon-btn" aria-label={`Disconnect ${m.name}`} question={`Disconnect ${m.name}? The other connections stay.`} confirmLabel="Disconnect" onConfirm={() => void disconnect(m)}>
              <Unlink size={14} />
            </ConfirmButton>
          )} />
        )}

        {connections.length > 0 && (
          <div className="stack-sm">
            <h3 className="label">Single apps of a bench</h3>
            <ul className="list">
              {connections.map((c) => (
                <ConnectionRow key={c.id} name={c.otherName} app={c.inbound ? c.appRef : c.connectedApp} role={c.role} note={c.note} path={c.otherRootPath} inbound={c.inbound}
                  removeQuestion="Disconnect this app? That ends it for both projects. It moves to the bin." onRemove={() => void disconnectApp(c)} />
              ))}
            </ul>
          </div>
        )}

        {form && (
          <form ref={startHere} className="stack form-narrow" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
            <Field label="Project">
              {connectable.length === 0 ? <p className="muted">There is no other project to connect.</p> : (
                <Dropdown value={form.pick} onChange={(pick) => setForm({ ...form, pick, apps: [] })} placeholder="Choose a project" options={connectable} width="100%" />
              )}
            </Field>
            {appsFailed && <LoadFailed what="The apps of that bench" line {...appsFailed} />}
            {pickApps.length > 0 && (
              <Field label={`Apps of ${picked?.name ?? "the bench"}`} hint="Leave empty to connect the whole project.">
                <MultiSelect values={form.apps} onChange={(apps) => setForm({ ...form, apps })} noun="apps" placeholder="The whole project" ariaLabel="Apps of the connected bench" options={pickApps.map((a) => ({ value: a, label: a }))} />
              </Field>
            )}
            <Field label="Its role" hint="Optional. For example: backend, mobile app, cloud service.">
              <input className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
            </Field>
            <Field label="What they share" hint="Optional. Claude reads this before changing anything that crosses the boundary.">
              <input className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </Field>
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={busy || !form.pick || !!appsFailed}>Connect</button>
              <button type="button" className="btn" disabled={busy} onClick={() => setForm(null)}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
