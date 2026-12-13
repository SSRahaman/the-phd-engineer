"use client";
import { useEffect, useState } from "react";
import { Link2, X, Users, Plus } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { MultiSelect } from "./MultiSelect";
import { Field, ConnectForm, ConnRow, RowsHeading } from "./ConnectUI";
import { toast } from "./Toaster";

/*
  Connect a project to other projects that share services with it — e.g. a Frappe backend +
  a React-Native app + a Node.js cloud service. The connection is symmetric: members share a
  "group", so from any one project the AI sees all its siblings. It's purely a REFERENCE FOR
  THE AI — /context surfaces the siblings, their roles and their real folder paths so it
  understands the cross-project picture. See lib/store project_groups + /api/groups.

  >>> ASKED ONCE, WHERE IT IS ANSWERED (user directive). The role and the shared-services note are
  asked while CONNECTING — they describe one connection — so there are no separate always-on
  "this project's role" and "how these projects share services" fields sitting under the list.
  Two places to say the same thing is how they end up disagreeing.

  >>> The form and rows come from ConnectUI, shared with the app-wise panel on the Frappe tab, so
  the two grains of the same idea look and behave identically.
*/

type Member = { id: string; name: string; ref: string; role: string | null; framework: string | null; app: string | null };
type Group = { id: string; ref: string; name: string; description: string | null; members: Member[] };
type Proj = { id: string; name: string; rootPath: string | null; framework: string | null; frappeApp: string | null };
type AppConn = { id: string; appRef: string; connectedApp: string | null; role: string | null; note: string | null; inbound: boolean; otherName: string; otherRootPath: string | null };

export function ConnectionsPanel({ project, onUpdate }: {
  project: { id: string; name: string; groupId: string | null; groupRole: string | null };
  onUpdate: (patch: { groupId: string | null; groupRole: string | null }) => void;
}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [projects, setProjects] = useState<Proj[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  /*
    >>> The app-wise connections this project takes part in are shown HERE too. They are created
    from the bench's side, but the far end is just as entitled to see them — and to disconnect. A
    relationship you can see but not end is worse than one you cannot see.
  */
  const [appConns, setAppConns] = useState<AppConn[]>([]);
  // add-a-connection form
  const [addOpen, setAddOpen] = useState(false);
  const [addPick, setAddPick] = useState("");
  const [addRole, setAddRole] = useState("");
  const [addNote, setAddNote] = useState("");
  const [addApps, setAddApps] = useState<string[]>([]);   // which apps of the connected bench participate
  const [addMsg, setAddMsg] = useState("");

  const load = () => Promise.all([
    fetch("/api/groups").then((r) => r.json()),
    fetch("/api/projects").then((r) => r.json()),
    fetch(`/api/projects/${project.id}/connections`).then((r) => (r.ok ? r.json() : { connections: [] })).catch(() => ({ connections: [] })),
  ]).then(([g, p, c]: [Group[], Proj[], { connections: AppConn[] }]) => { setGroups(g); setProjects(p); setAppConns(c.connections ?? []); setLoading(false); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);

  /*
    When the project being connected is a Frappe bench, offer ITS apps. The answer remembers which
    project it is for, so a slow reply for the project you just moved off can never be shown as the
    app list of the one you just picked — and nothing has to be cleared on the way in.
  */
  const [benchApps, setBenchApps] = useState<{ for: string; apps: string[] }>({ for: "", apps: [] });
  useEffect(() => {
    const m = projects.find((p) => p.id === addPick);
    if (!m || m.framework !== "frappe") return;
    let alive = true;
    fetch(`/api/projects/${m.id}/frappe`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setBenchApps({ for: m.id, apps: d?.isBench && Array.isArray(d.apps) ? d.apps.map((a: { name: string }) => a.name) : [] }); })
      .catch(() => { if (alive) setBenchApps({ for: m.id, apps: [] }); });
    return () => { alive = false; };
  }, [addPick, projects]);
  const pickApps = benchApps.for === addPick ? benchApps.apps : [];

  const current = groups.find((g) => g.id === project.groupId) || null;
  const siblings = current ? current.members.filter((m) => m.id !== project.id) : [];

  async function patchProject(id: string, body: { groupId: string; groupRole: string }) {
    // NOTE: the project PATCH maps "" -> null (clear); always send strings, never null.
    const res = await fetch(`/api/projects/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.ok ? await res.json() : null;
  }
  async function patchProjectFull(id: string, body: { groupId: string; groupRole: string; groupAppRef: string }) {
    const res = await fetch(`/api/projects/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.ok ? await res.json() : null;
  }


  async function addConnection() {
    setAddMsg("");
    const match = projects.find((p) => p.id === addPick);
    if (!match) { setAddMsg("Pick a project to connect."); return; }
    setBusy(true);
    try {
      // Ensure a group exists (named after this project on first connect), add THIS project to it,
      let gid = project.groupId;
      if (!gid) {
        const g = await fetch("/api/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: project.name }) }).then((r) => r.json());
        gid = g.id as string;
        const me = await patchProject(project.id, { groupId: gid, groupRole: "" });
        if (me) onUpdate({ groupId: me.groupId, groupRole: me.groupRole });
      }
      // then add the chosen project to the same group with its role.
      await patchProjectFull(match.id, { groupId: gid!, groupRole: addRole.trim(), groupAppRef: addApps.length === 1 ? addApps[0] : "" });
      /*
        >>> A bench can take part as SEVERAL of its apps, and a group cannot say that — membership is
        one row per project, so it holds one app name at most. The fine grain lives in APP-WISE
        connections, one per chosen app, recorded FROM the bench (they are its apps). The group still
        says "these projects belong together"; the app rows say which apps specifically, and the
        resolver prefers the specific one, so nothing is listed twice.
      */
      if (addApps.length) {
        for (const a of addApps) {
          await fetch(`/api/projects/${match.id}/connections`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ app: a, connectedId: project.id, role: addRole.trim() || undefined, note: addNote.trim() || undefined }),
          }).catch(() => {});
        }
      } else if (addNote.trim()) {
        /*
          >>> With no app chosen there is no app row to carry the note, so it belongs to the GROUP —
          which is exactly what the group's description is: how these projects share services. It is
          appended, never overwritten, because the group already holds what earlier connections said
          and one new sentence must not erase them.
        */
        const existing = (current?.description ?? "").trim();
        const line = `**${match.name}**: ${addNote.trim()}`;
        await fetch(`/api/groups/${gid}`, {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ description: existing ? `${existing}\n${line}` : line }),
        }).catch(() => {});
      }
      await load();
      setAddOpen(false); setAddPick(""); setAddRole(""); setAddNote(""); setAddApps([]); setAddMsg("");
    } finally { setBusy(false); }
  }

  /** Detach ONE sibling from the group — the others stay connected. */
  async function disconnectSibling(m: Member) {
    setBusy(true);
    const ok = await patchProjectFull(m.id, { groupId: "", groupRole: "", groupAppRef: "" });
    setBusy(false);
    if (ok) { await load(); toast(`Disconnected ${m.name}.`, "success"); }
    else toast("Could not disconnect that project.", "error");
  }
  /** End one APP-wise connection, from whichever side is looking at it. */
  async function disconnectApp(c: AppConn) {
    setBusy(true);
    const res = await fetch(`/api/connections/${c.id}`, { method: "DELETE" });
    setBusy(false);
    if (res.ok) { setAppConns((p) => p.filter((x) => x.id !== c.id)); toast("Disconnected — it's in the Bin.", "success"); }
    else toast("Could not disconnect that.", "error");
  }

  async function leave() {
    setBusy(true);
    const me = await patchProject(project.id, { groupId: "", groupRole: "" });
    setBusy(false);
    if (me) { onUpdate({ groupId: me.groupId, groupRole: me.groupRole }); await load(); }
  }

  /* Connect by PICKING a tracked project — its name and path shown together, so there is no
     path to retype and no silent "that folder isn't a project" dead end. Already-connected
     siblings and this project itself are filtered out. */
  const connectable = projects
    .filter((p) => p.id !== project.id && !siblings.some((m) => m.id === p.id))
    .map((p) => ({ value: p.id, label: `${p.name}${p.framework ? ` · ${p.framework}` : ""}${p.rootPath ? ` — ${p.rootPath}` : ""}` }));

  const pickedProject = projects.find((p) => p.id === addPick) ?? null;
  const stepRole = pickApps.length ? 3 : 2;

  /*
    The SAME numbered, labelled form the Frappe tab uses (see ConnectUI) — one question per step,
    and the app step only exists when the project being connected actually has apps. A person
    moving between the two panels is looking at one control they already know.
  */
  const addForm = (
    <ConnectForm>
      <Field n={1} label="Which project does this one work with?" hint="listed by name and folder">
        {connectable.length === 0
          ? <span className="muted" style={{ fontSize: ".78rem" }}>No other projects to connect yet — add one on the Projects page first.</span>
          : <Dropdown value={addPick} onChange={(v) => { setAddPick(v); setAddApps([]); setAddMsg(""); }}
              placeholder="Choose a project…" options={connectable} />}
      </Field>

      {pickApps.length > 0 && (
        <Field n={2} label={<>Which app{pickApps.length === 1 ? "" : "s"} of {pickedProject?.name}?</>}
          hint={addApps.length ? `${addApps.length} chosen — the prompt links each app's own folder` : "pick one or more, or leave it as the whole project"}>
          <MultiSelect values={addApps} onChange={setAddApps} noun="apps" placeholder="the whole project"
            ariaLabel="Apps of the connected bench" options={pickApps.map((a) => ({ value: a, label: a }))} />
        </Field>
      )}

      <Field n={stepRole} label="What is it to this project?" hint="optional">
        <input className="input" placeholder="e.g. backend · mobile app · cloud service"
          value={addRole} onChange={(e) => setAddRole(e.target.value)} style={{ fontSize: ".82rem" }} />
      </Field>

      <Field n={stepRole + 1} label="What do they share?" hint="optional — the AI reads this before changing anything that crosses the boundary">
        <input className="input" placeholder="e.g. the trip sync API + the device token table"
          value={addNote} onChange={(e) => setAddNote(e.target.value)} style={{ fontSize: ".82rem" }} />
      </Field>

      {addMsg && <span style={{ fontSize: ".72rem", color: "var(--warn)" }}>{addMsg}</span>}
      <div style={{ display: "flex", gap: ".4rem", alignItems: "center" }}>
        <button className="btn btn-accent" disabled={busy || !addPick} onClick={addConnection}>
          <Link2 size={14} /> {busy ? "Connecting…" : `Connect${addApps.length > 1 ? ` ${addApps.length} apps` : ""}`}
        </button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => { setAddOpen(false); setAddMsg(""); }}>Cancel</button>
      </div>
    </ConnectForm>
  );

  return (
    <div className="card" style={{ padding: "1rem", display: "grid", gap: ".7rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".45rem" }}>
        <Link2 size={16} color="var(--accent)" />
        <strong>Connected projects</strong>
        <span className="muted" style={{ fontSize: ".74rem", marginLeft: "auto" }}>projects that share services — a reference the AI reads together</span>
      </div>

      {loading ? <span className="muted" style={{ fontSize: ".82rem" }}>Loading…</span> : current ? (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
            <span className="chip" style={{ display: "inline-flex", alignItems: "center", gap: ".3rem" }}><Users size={12} /> {current.name}</span>
            <span className="muted" style={{ fontSize: ".72rem" }}>#{current.ref}</span>
            {project.groupRole && <span className="chip" style={{ fontSize: ".7rem" }}>this project: {project.groupRole}</span>}
            <button className="btn btn-ghost" style={{ marginLeft: "auto", padding: ".2rem .5rem", fontSize: ".74rem" }} disabled={busy} onClick={leave}><X size={12} /> Leave</button>
          </div>

          <div style={{ display: "grid", gap: ".35rem" }}>
            <RowsHeading>Connected projects ({siblings.length})</RowsHeading>
            {siblings.map((m) => (
              <ConnRow key={m.id} name={m.name} refLabel={m.ref ? `#${m.ref}` : null} app={m.app} role={m.role}
                framework={m.framework} href={`/projects/${m.id}`}
                removeQuestion={`Disconnect ${m.name}? The other connections stay.`}
                onRemove={() => disconnectSibling(m)} />
            ))}
            {addOpen ? addForm : <button className="btn btn-ghost" style={{ justifySelf: "start", padding: ".25rem .55rem", fontSize: ".78rem" }} onClick={() => setAddOpen(true)}><Plus size={13} /> Connect another project</button>}
          </div>

          {appConns.length > 0 && (
            <div style={{ display: "grid", gap: ".35rem" }}>
              <RowsHeading>Connected apps ({appConns.length}) — a specific app of a bench, not the whole project</RowsHeading>
              {appConns.map((c) => (
                <ConnRow key={c.id} name={c.otherName} app={c.inbound ? c.appRef : c.connectedApp} role={c.role}
                  note={c.note} path={c.otherRootPath} inbound={c.inbound} framework="frappe"
                  removeQuestion="Disconnect this app? This ends it for both projects. It goes to the Bin."
                  onRemove={() => disconnectApp(c)} />
              ))}
            </div>
          )}

        </>
      ) : addOpen ? addForm : (
        <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: ".82rem" }}>Not connected to any other projects yet.</span>
          <button className="btn btn-ghost" style={{ marginLeft: "auto", padding: ".25rem .55rem", fontSize: ".78rem" }} onClick={() => setAddOpen(true)}><Plus size={13} /> Connect a project</button>
        </div>
      )}
    </div>
  );
}
