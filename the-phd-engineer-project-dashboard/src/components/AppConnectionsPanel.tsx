"use client";
import { useEffect, useState } from "react";
import { Link2, Plus, X, Loader2 } from "lucide-react";
import { Dropdown } from "./Dropdown";
import { MultiSelect } from "./MultiSelect";
import { toast } from "./Toaster";
import { Field, ConnectForm, ConnRow, RowsHeading } from "./ConnectUI";

/*
  APP-WISE CONNECTED PROJECTS — a Frappe bench only.

  >>> WHY this is separate from the project-level Connections panel: a bench is a container of
  independent apps, and a project group is one membership for the WHOLE project. So every app in a
  bench inherited the same connections and two apps could never point at different things. Here the
  connection belongs to the APP. (A Frappe project therefore does NOT show the project-level panel
  on its Overview — two panels saying overlapping things is worse than one saying the precise thing.)

  >>> The list shows BOTH directions. An outbound row is one of our apps reaching out; an inbound
  row is someone else's app reaching in. Both matter to whoever is working here — and the inbound
  ones can't be edited from this side, because they aren't ours to change.

  >>> THE FORM ASKS ONE QUESTION AT A TIME, each numbered and labelled. Three unlabelled fields of
  the same colour read as a single undifferentiated block: a person can't tell what is being asked,
  and types the answer into the wrong one. Step 2 exists ONLY when the far end actually has apps.
*/

type Conn = {
  id: string; projectId: string; appRef: string; connectedId: string; connectedApp: string | null;
  role: string | null; note: string | null; inbound: boolean;
  otherName: string; otherRef: string; otherFramework: string | null; otherRootPath: string | null;
};
type Proj = { id: string; name: string; framework: string | null; rootPath: string | null };

export function AppConnectionsPanel({ projectId, app }: { projectId: string; app: string }) {
  const [conns, setConns] = useState<Conn[] | null>(null);
  const [projects, setProjects] = useState<Proj[]>([]);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState("");
  /** Which apps of the far end were ticked — ONE connection is created per app. */
  const [farApps, setFarApps] = useState<string[]>([]);
  const [role, setRole] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const load = () => setReload((n) => n + 1);

  useEffect(() => {
    let alive = true;
    fetch(`/api/projects/${projectId}/connections${app ? `?app=${encodeURIComponent(app)}` : ""}`)
      .then((r) => (r.ok ? r.json() : { connections: [] }))
      .then((d) => { if (alive) setConns(d.connections ?? []); })
      .catch(() => { if (alive) setConns([]); });
    return () => { alive = false; };
  }, [projectId, app, reload]);

  useEffect(() => {
    let alive = true;
    fetch("/api/projects").then((r) => r.json())
      .then((d) => { if (alive) setProjects(d); })
      .catch(() => { if (alive) setProjects([]); });
    return () => { alive = false; };
  }, []);

  /*
    The apps of whichever project is picked — INCLUDING this bench, because a bench's own apps
    depend on each other constantly and that is a connection worth recording. The answer remembers
    which project it is for, so a slow reply for the project you just moved off can never be shown
    as the app list of the one you just picked.
  */
  const [picked, setPicked] = useState<{ for: string; apps: string[]; loading: boolean }>({ for: "", apps: [], loading: false });
  useEffect(() => {
    const p = projects.find((x) => x.id === pick);
    if (!p || p.framework !== "frappe") return;
    let alive = true;
    fetch(`/api/projects/${p.id}/frappe`).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setPicked({ for: p.id, apps: d?.isBench && Array.isArray(d.apps) ? d.apps.map((a: { name: string }) => a.name) : [], loading: false }); })
      .catch(() => { if (alive) setPicked({ for: p.id, apps: [], loading: false }); });
    return () => { alive = false; };
  }, [pick, projects]);

  const pickedProject = projects.find((x) => x.id === pick) ?? null;
  const isFrappeTarget = pickedProject?.framework === "frappe";
  const answered = picked.for === pick;
  // Connecting to THIS bench: its own app is never on offer — an app cannot connect to itself.
  const offered = (answered ? picked.apps : []).filter((a) => !(pick === projectId && a === app));
  const loadingApps = isFrappeTarget && !answered;

  async function add() {
    if (!app) { toast("Pick which app of this bench is connecting.", "warning"); return; }
    if (!pick) { toast("Choose the project it works with.", "warning"); return; }
    // A Frappe far end must name at least one app — "the whole bench" isn't a thing to depend on.
    if (isFrappeTarget && offered.length > 0 && farApps.length === 0) {
      toast(`Choose which app${offered.length === 1 ? "" : "s"} of ${pickedProject?.name} this connects to.`, "warning");
      return;
    }
    setBusy(true);
    // One connection per chosen app; a non-Frappe end is a single connection with no far app.
    const targets: (string | undefined)[] = isFrappeTarget && farApps.length ? farApps : [undefined];
    const failed: string[] = [];
    try {
      for (const far of targets) {
        const res = await fetch(`/api/projects/${projectId}/connections`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ app, connectedId: pick, connectedApp: far, role: role || undefined, note: note || undefined }),
        });
        if (!res.ok) failed.push(`${far ?? pickedProject?.name}: ${(await res.json().catch(() => ({}))).error ?? "failed"}`);
      }
    } catch { failed.push("could not reach the server"); }
    setBusy(false);
    if (failed.length === targets.length) { toast(failed[0], "error"); return; }
    if (failed.length) toast(`Connected, except — ${failed.join(" · ")}`, "warning");
    else toast(`Connected${targets.length > 1 ? ` ${targets.length} apps` : ""} — the paths now travel with every prompt and SOP copy.`, "success");
    setOpen(false); setPick(""); setFarApps([]); setRole(""); setNote("");
    load();
  }
  async function remove(c: Conn) {
    const res = await fetch(`/api/connections/${c.id}`, { method: "DELETE" });
    if (res.ok) { setConns((p) => (p ?? []).filter((x) => x.id !== c.id)); toast("Disconnected — it's in the Bin.", "success"); }
    else toast("Could not disconnect that.", "error");
  }

  const owned = (conns ?? []).filter((c) => !c.inbound);
  const inbound = (conns ?? []).filter((c) => c.inbound);
  const stepRole = isFrappeTarget && pick ? 3 : 2;

  return (
    <div className="card" style={{ padding: ".85rem 1rem", display: "grid", gap: ".7rem" }}>
      <div style={{ display: "flex", alignItems: "center", gap: ".5rem", flexWrap: "wrap" }}>
        <Link2 size={15} className="muted" />
        <strong style={{ fontSize: ".9rem" }}>Connected projects{app ? <> for <span style={{ color: "var(--accent)" }}>{app}</span></> : ""}</strong>
        <span className="muted" style={{ fontSize: ".74rem" }}>
          Each app of the bench keeps its own. Their folder paths travel with every prompt and SOP the AI copies.
        </span>
        {app && (
          <button className={`btn ${open ? "" : "btn-accent"}`} style={{ marginLeft: "auto", padding: ".25rem .6rem", fontSize: ".78rem" }} onClick={() => setOpen((o) => !o)}>
            {open ? <><X size={13} /> Cancel</> : <><Plus size={13} /> Connect a project</>}
          </button>
        )}
      </div>

      {!app && <p className="muted" style={{ fontSize: ".8rem", margin: 0 }}>Pick an app above — connections belong to an app, not to the whole bench.</p>}

      {open && app && (
        <ConnectForm>
          <Field n={1} label="Which project does this app work with?">
            <Dropdown value={pick} onChange={(v) => { setPick(v); setFarApps([]); }} placeholder="Choose a project…"
              options={projects.map((p) => ({
                value: p.id,
                label: p.id === projectId ? `${p.name} — this bench (another app of it)` : `${p.name}${p.framework ? ` · ${p.framework}` : ""}`,
              }))} />
          </Field>

          {/* Step 2 exists ONLY for a Frappe far end — a single-codebase project has no apps to pick. */}
          {pick && isFrappeTarget && (
            <Field n={2} label={`Which app${offered.length === 1 ? "" : "s"} of ${pickedProject?.name}?`}
              hint={farApps.length ? `${farApps.length} chosen — one connection is created for each` : "pick one or more"}>
              {loadingApps ? (
                <span className="muted" style={{ fontSize: ".78rem", display: "inline-flex", alignItems: "center", gap: ".35rem" }}><Loader2 size={12} className="spin" /> reading its apps…</span>
              ) : offered.length === 0 ? (
                <span className="muted" style={{ fontSize: ".78rem" }}>No other apps found in that bench.</span>
              ) : (
                /*
                  >>> A DROPDOWN, not a row of chips: a bench holds twenty apps, and twenty pills is a
                  wall where the chosen ones look much like the rest and the control is taller than
                  the form around it. The dropdown keeps the answer on one line and puts the choosing
                  in a searchable list where a tick means something.
                */
                <MultiSelect values={farApps} onChange={setFarApps} noun="apps"
                  placeholder={`Choose app${offered.length === 1 ? "" : "s"}…`}
                  ariaLabel={`Apps of ${pickedProject?.name}`}
                  options={offered.map((a) => ({ value: a, label: a }))} />
              )}
            </Field>
          )}

          <Field n={stepRole} label="What is it to this app?" hint="optional">
            <input className="input" placeholder="e.g. cloud service · mobile app · shared backend"
              value={role} onChange={(e) => setRole(e.target.value)} style={{ fontSize: ".82rem" }} />
          </Field>

          <Field n={stepRole + 1} label="What do they share?" hint="optional — the AI reads this before changing anything that crosses the boundary">
            <input className="input" placeholder="e.g. the trip sync API + the device token table"
              value={note} onChange={(e) => setNote(e.target.value)} style={{ fontSize: ".82rem" }} />
          </Field>

          <div style={{ display: "flex", gap: ".4rem", alignItems: "center" }}>
            <button className="btn btn-accent" disabled={busy || !pick} onClick={add}>
              {busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Connect{farApps.length > 1 ? ` ${farApps.length} apps` : ""}
            </button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </ConnectForm>
      )}

      {conns === null ? <span className="muted" style={{ fontSize: ".8rem" }}>Loading…</span> : (
        <>
          {owned.length === 0 && inbound.length === 0 && (
            <p className="muted" style={{ fontSize: ".8rem", margin: 0 }}>
              Nothing connected yet{app ? <> for <strong>{app}</strong></> : ""}. Connect the projects this app shares services with, and the AI gets their paths automatically.
            </p>
          )}
          {owned.length > 0 && (
            <div style={{ display: "grid", gap: ".4rem" }}>
              {owned.map((c) => (
                <ConnRow key={c.id} name={c.otherName} refLabel={c.otherRef} app={c.connectedApp} role={c.role}
                  note={c.note} path={c.otherRootPath} href={`/projects/${c.connectedId}`} onRemove={() => remove(c)} />
              ))}
            </div>
          )}
          {inbound.length > 0 && (
            <>
              <RowsHeading>Connects to this project</RowsHeading>
              <div style={{ display: "grid", gap: ".4rem" }}>
                {inbound.map((c) => (
                  <ConnRow key={c.id} name={c.otherName} refLabel={c.otherRef} role={c.role} note={c.note}
                    path={c.otherRootPath} inbound viaApp={c.appRef} href={`/projects/${c.projectId}`}
                    onRemove={() => remove(c)} removeQuestion="Disconnect? This ends it for both projects. It goes to the Bin." />
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}


