"use client";
import { frameworkLabel, hasFramework } from "@/lib/frameworks";
import { cut } from "@/lib/search/text";
import { useState } from "react";
import { Plus, Unlink } from "lucide-react";
import { failure, refusal, send, type Reply } from "./board/api";
import { Dropdown } from "./Dropdown";
import { GroupText } from "./GroupText";
import { MultiSelect } from "./MultiSelect";
import { toast } from "./Toaster";
import { connectEach, ConnectionRow, useProjectApps, withWords } from "./project/Connect";
import { DisconnectDialog, type Connected } from "./project/DisconnectDialog";
import { ServicesTable, useServices } from "./ServicesTable";
import { Tooltip } from "./Tooltip";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { Spinner } from "./ui/Spinner";
import { startHere } from "./ui/startHere";
import { useFocusBack } from "./ui/useFocusBack";
import { anyFailed, getJson, useFetched } from "./ui/useFetched";

/*
  Connected projects — the other projects this one shares services with (a backend, a mobile app,
  a cloud service). Members share a group, so from any one of them Claude is handed all the others:
  their roles and their folders. The table shows all of them, this one included (ServicesTable.tsx).

  >>> What they share is ONE text for the whole group, below the table (GroupText.tsx, #card1673). The form that connects
  a project adds a line to it. The note of a single app of a bench stays in the row of that app.

  >>> A bench can take part as SEVERAL of its apps and a group cannot say that (membership is one
  row per project), so each chosen app is also recorded as an app-wise connection from the bench.
  Those are listed here as well: the far end is entitled to see, and to end, what points at it.

  >>> Other projects are taken out in one dialog, with or without their work (project/DisconnectDialog.tsx, #card1716). This
  project leaves with "Leave group", and a single app with the button in its row.
*/

type Group = { id: string; ref: string; name: string; description: string | null; members: Connected[] };
type Proj = { id: string; name: string; framework: string | null };
type AppConn = { id: string; appRef: string; connectedApp: string | null; role: string | null; note: string | null; inbound: boolean; otherName: string; otherRootPath: string | null };

/**
 * `joined`: the project is in the group, and the form stands for what the server did not take of the rest. `group`: the one that this
 * form has made. `why`: what went wrong.
 * >>> RULE: what is sent again is only what is left. A second try made a second group, or closed the form over a note that was
 * refused (#card1796).
 */
const EMPTY = { pick: "", role: "", note: "", apps: [] as string[], group: "", joined: false, why: "" };

/**
 * Adds one line to what the projects of a group share.
 * >>> WHY it is read first, and again when somebody saved it in that moment: this page may be hours old. The text it
 * held went back to the server with the new line, over everything that was written since (#card1673).
 */
async function addToText(groupId: string, line: string, tries = 5): Promise<Reply> {
  const group = await getJson<Group>(`/api/groups/${groupId}`);
  if (!group.data) return { ok: false, status: group.status, data: null, error: group.error };
  const was = group.data.description ?? "", text = was.trimEnd();
  // The server has the line, and only the answer to the last try was lost. It stood there twice.
  if (text === line || text.endsWith(`\n${line}`)) return { ok: true, status: 200, data: group.data, error: null };
  const reply = await send("PATCH", `/api/groups/${groupId}`, { description: text ? `${text}\n${line}` : line, was: { description: was } });
  return reply.status === 409 && tries > 1 ? addToText(groupId, line, tries - 1) : reply;
}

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
  const [panel, openButton, closing] = useFocusBack();
  const [busy, setBusy] = useState(false);
  /** The project whose button opened the dialog, or "" for the one above the table. Null: it is closed. */
  const [taking, setTaking] = useState<string | null>(null);

  const picked = projects.data?.find((p) => p.id === form?.pick) ?? null;
  const { apps: pickApps = [], failed: appsFailed } = useProjectApps(picked && hasFramework(picked.framework, "frappe") ? picked.id : null);
  const current = groups.data?.find((g) => g.id === project.groupId) ?? null;
  const siblings = current ? current.members.filter((m) => m.id !== project.id) : [];
  // The table is read again while the page is open, so it knows them best.
  const others = services.data?.rows.filter((r) => !r.own).map((r): Connected => ({ id: r.projectId, name: r.name, ref: r.ref, role: r.role })) ?? siblings;
  const connections = appConns.data?.connections ?? [];
  const connectable = (projects.data ?? [])
    .filter((p) => p.id !== project.id && !siblings.some((m) => m.id === p.id))
    .map((p) => ({ value: p.id, label: p.framework ? `${p.name} (${frameworkLabel(p.framework)})` : p.name }));

  function reloadAll() { groups.reload(); appConns.reload(); services.reload(); }
  function close() { closing(); setForm(null); }

  async function connect() {
    if (!form || !picked) return;
    setBusy(true);
    const left = (rest: Partial<typeof EMPTY>) => { setBusy(false); setForm((now) => now && { ...now, ...rest }); };
    const role = form.role.trim(), note = form.note.trim();
    // >>> RULE: the project PATCH reads "" as "clear" — always send strings, never null.
    let groupId = project.groupId || form.group;
    if (!form.joined) {
      const stop = (reply: Reply) => left({ group: groupId, why: refusal("The projects were not connected.", reply) });
      if (!groupId) {
        // A project from before there was a limit can have a longer name than a group takes.
        const made = await send<{ id: string }>("POST", "/api/groups", { name: cut(project.name, 200) });
        if (!made.data) return stop(made);
        groupId = made.data.id;
      }
      if (!project.groupId) {
        const own = await send("PATCH", `/api/projects/${project.id}`, { groupId, groupRole: "" });
        if (!own.ok) return stop(own);
        onUpdate();
      }
      const joined = await send("PATCH", `/api/projects/${picked.id}`, { groupId, groupRole: role, groupAppRef: form.apps.length === 1 ? form.apps[0] : "" });
      if (!joined.ok) return stop(joined);
    }
    const { left: apps, why } = await connectEach(form.apps, (app) => app, (app) =>
      send("POST", `/api/projects/${picked.id}/connections`, { app, connectedId: project.id, role: project.groupRole || undefined, appRole: role || undefined, note: note || undefined }));
    // >>> With no app chosen there is no app row to carry the note, so it becomes a line in the text of the group.
    const text = form.apps.length === 0 && note ? await addToText(groupId, `- **${picked.name}**: ${note}`) : null;
    reloadAll();
    if (apps.length) return left({ group: groupId, joined: true, apps, why: `The projects are connected, but not every app of the bench. ${why}` });
    if (text && !text.ok) return left({ group: groupId, joined: true, why: failure("The projects are connected, but what they share was not saved.", text) });
    setBusy(false);
    close();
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
  // Nothing can be connected before all three are here: the form offers the projects that are not connected yet.
  const known = !!(groups.data && projects.data && appConns.data);
  return (
    <section ref={panel} className="panel" aria-labelledby="connections-title">
      <header className="panel-header">
        <h2 id="connections-title" className="section-title">Connected projects</h2>
        <span className="cluster">
          {current && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void leave()}>Leave group</button>}
          {project.groupId && others.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setTaking("")}><Unlink size={13} aria-hidden /> Disconnect projects</button>}
          {!form && known && <button ref={openButton} type="button" className="btn btn-sm" onClick={() => setForm(EMPTY)}><Plus size={13} aria-hidden /> Connect a project</button>}
        </span>
      </header>
      <div className="stack">
        {!known && !failed && <Spinner label="Loading connections" />}
        {failed && <LoadFailed what="The connected projects" line {...failed} />}
        {current && <p className="meta">Group {current.name} <span className="ref">#{current.ref}</span>{project.groupRole ? `, this project is the ${project.groupRole}` : ""}</p>}
        {known && siblings.length === 0 && connections.length === 0 && !form && <p className="muted">Not connected to any other project.</p>}

        {project.groupId && (
          <ServicesTable services={services} action={(m) => !m.own && (
            <Tooltip label={`Disconnect ${m.name}`}>
              <button type="button" className="icon-btn" aria-label={`Disconnect ${m.name}`} onClick={() => setTaking(m.projectId)}><Unlink size={14} aria-hidden /></button>
            </Tooltip>
          )} />
        )}
        {project.groupId && taking !== null && (
          <DisconnectDialog groupId={project.groupId} projects={others} first={taking || null} onClose={() => setTaking(null)}
            onChanged={(deleted) => { reloadAll(); if (deleted) projects.reload(); }} />
        )}

        {current && (
          <GroupText key={current.id} group={current} projectId={project.id} onStale={groups.reload}
            onSaved={(description) => groups.setData((all) => (all ?? []).map((g) => (g.id === current.id ? { ...g, description } : g)))} />
        )}

        {connections.length > 0 && (
          <div className="stack-sm">
            <h3 className="label">Single apps of a bench</h3>
            <ul className="list">
              {connections.map((c) => (
                <ConnectionRow key={c.id} id={c.id} projectId={project.id} name={c.otherName} app={c.inbound ? c.appRef : c.connectedApp} role={c.role} note={c.note} path={c.otherRootPath} inbound={c.inbound}
                  onStale={appConns.reload} onSaved={(saved) => appConns.setData((now) => ({ ...now, connections: withWords(now?.connections ?? [], c.id, saved) }))}
                  removeQuestion="Disconnect this app? That ends it for both projects. It moves to the bin." onRemove={() => void disconnectApp(c)} />
              ))}
            </ul>
          </div>
        )}

        {form && (
          <form ref={startHere} className="stack form-narrow" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
            <Field label="Project">
              {form.joined ? <p>{picked?.name}</p> : connectable.length === 0 ? <p className="muted">There is no other project to connect.</p> : (
                <Dropdown value={form.pick} onChange={(pick) => setForm({ ...form, pick, apps: [] })} placeholder="Choose a project" options={connectable} width="100%" />
              )}
            </Field>
            {appsFailed && <LoadFailed what="The apps of that bench" line {...appsFailed} />}
            {pickApps.length > 0 && (
              <Field label={`Apps of ${picked?.name ?? "the bench"}`} hint="Leave empty to connect the whole project.">
                <MultiSelect values={form.apps} onChange={(apps) => setForm({ ...form, apps })} noun="apps" placeholder="The whole project" ariaLabel="Apps of the connected bench" options={pickApps.map((a) => ({ value: a, label: a }))} />
              </Field>
            )}
            {!form.joined && (
              <Field label="Its role" hint="Optional. What the project you choose is. For example: backend, mobile app, cloud service.">
                <input className="input" maxLength={200} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
              </Field>
            )}
            <Field label="What they share" hint="Optional. Claude reads this before changing anything that crosses the boundary.">
              <input className="input" maxLength={4000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </Field>
            {form.why && !busy && <p className="error-text" role="alert">{form.why}</p>}
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={busy || !form.pick || !!appsFailed}>{form.joined && form.apps.length === 0 ? "Save what they share" : "Connect"}</button>
              <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
