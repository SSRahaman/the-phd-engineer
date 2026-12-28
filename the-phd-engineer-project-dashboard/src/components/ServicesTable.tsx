"use client";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { ServiceRow, Services } from "@/lib/services";
import { plural } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { Dropdown } from "./Dropdown";
import { ACCOUNTS, accountsFor, bareUrl, nameOf, saveAccount, takesAccount, type Accounts } from "./RepositoryAccount";
import { toast } from "./Toaster";
import { Badge } from "./ui/Badge";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { StatusDot } from "./ui/StatusDot";
import { useFetched } from "./ui/useFetched";

/*
  The services of one product in one table (#card1611): the projects of a group on Overview, and the apps of a bench under
  Code → Frappe. The rows come from lib/services.ts, and the page does not wait for them.

  >>> RULE: an account is chosen for the repository that stood in the row at that moment. The rows are read again when a computer
  reports, so the question keeps the address it began with and sends that one, as in the Git tab (security review, round three).
  >>> RESTRICTION: which accounts there are is asked when an owner opens the choice, and only then. The rows hold a login name.
  >>> Each service is a body of the table of its own: what is missing and the choice stand in a second line below it.
*/

export type ServicesAnswer = Services & { canChoose: boolean };

/** The rows, read again when a computer reports about one of these projects, or somebody changes it. Null: nothing is asked. */
export function useServices(projectId: string, of: Services["of"] | null) {
  const services = useFetched<ServicesAnswer>(of && `/api/projects/${projectId}/services?of=${of}`);
  useLive({ areas: ["git", "projects"] }, (ev) => {
    if (ev.action === "resync" || services.data?.rows.some((r) => r.projectId === ev.projectId)) services.reload();
  });
  return services;
}

const NONE = "none";
const keyOf = (r: ServiceRow) => `${r.projectId} ${r.app ?? ""}`;
/** An address or a folder. >>> WHY `wbr`: the column is narrow and may break anywhere, and Chrome breaks a name in its middle before it breaks behind a slash. */
const Place = ({ children }: { children: string }) => children.split("/").map((part, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>);
const Command = ({ children }: { children: string }) => <code className="code">{children.replaceAll(" ", "\u00a0")}</code>;

/** What is missing in a row, or does not fit, each with what to do about it. */
function notesOf(r: ServiceRow, canChoose: boolean): ReactNode[] {
  if (r.stock) return [];
  if (r.elsewhere) return [<>This app is linked to another dashboard. Its commits and changed files stay there.</>];
  const notes: ReactNode[] = [];
  if (r.needsApp) notes.push(<>This bench has no project app yet. Open its <Link className="link" href={`/projects/${r.projectId}?tab=code&sub=frappe`}>Code → Frappe</Link> and choose <strong>Set as project app</strong>.</>);
  else if (!r.reported) notes.push(<>No computer has sent this folder yet. Run <Command>phd git</Command> there.</>);
  else if (!r.isRepo) notes.push(<>This folder is not a Git repository. If it should be one, run <Command>git init</Command> there, then <Command>phd git</Command>.</>);
  else if (!r.webUrl && !r.master) notes.push(<>This repository has no address on GitHub yet. Run <Command>phd git account</Command> in its folder. It says how to put it there.</>);
  if (r.account.state === "gone") notes.push(<>The account that was chosen here is deleted. {canChoose ? "Choose another one." : "An owner can choose another one."}</>);
  for (const o of r.others) notes.push(<>{o.computer} uses the account <strong>{o.login}</strong> in {o.folder ?? "this folder"}. Run <Command>{`phd git account ${r.account.login}`}</Command> there, then <Command>phd git</Command>.</>);
  return notes;
}

function AccountChoice({ row, onClose, onSaved }: { row: ServiceRow & { webUrl: string }; onClose: () => void; onSaved: () => void }) {
  const { data, failed } = useFetched<Accounts>(ACCOUNTS);
  // The button that opened this is gone, so the keyboard goes on here.
  const box = useRef<HTMLDivElement>(null), ready = !!data;
  useEffect(() => { if (ready) box.current?.querySelector<HTMLElement>('[role="combobox"], button')?.focus(); }, [ready]);
  // The repository is kept with the choice: the row can change under the owner's hand.
  const [pin, setPin] = useState<{ id: string | null; label: string; repo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = <button type="button" className="btn btn-sm" disabled={busy} autoFocus={!!pin || !data} onClick={onClose}>Cancel</button>;

  async function save(chosen: NonNullable<typeof pin>) {
    setBusy(true);
    const refused = await saveAccount(row.projectId, { app: row.app, repoUrl: chosen.repo, forgeCredentialId: chosen.id });
    setBusy(false);
    if (refused) { toast(refused, "error"); return; }
    toast(chosen.id ? `${row.name} uses ${chosen.label} now.` : `${row.name} has no account now.`, "success");
    onSaved();
  }

  if (!data) return <div className="cluster">{failed ? <LoadFailed what="The accounts" line {...failed} /> : <Spinner label="Loading the accounts" />}{cancel}</div>;
  const accounts = accountsFor(row.webUrl, data.credentials);
  if (pin) {
    return (
      <div className="cluster" role="group" aria-label="Confirm the repository">
        <span className="meta">{pin.id
          ? <>Use “{pin.label}” on {bareUrl(pin.repo)} for {row.name}? This saves the repository and account together.</>
          : <>Take the account away from {row.name}? Its repository stays.</>}</span>
        {/* Not `disabled`: when the server refuses, the keyboard is still here (LoadFailed.tsx). */}
        <button type="button" className="btn btn-sm btn-primary" aria-disabled={busy || undefined} onClick={busy ? undefined : () => void save(pin)}>{pin.id ? "Use it" : "Take it away"}</button>
        {cancel}
      </div>
    );
  }
  if (accounts.length === 0 && row.account.state === "none") {
    return <div className="cluster" ref={box}><p>No saved account can be used on {bareUrl(row.webUrl)}. Add one under <Link className="link" href="/settings?tab=git">Settings → Git credentials</Link>.</p>{cancel}</div>;
  }
  return (
    <div className="stack-sm form-narrow" ref={box}>
      <Field label={`Account for ${row.name}`} hint={`It opens and merges the pull requests of ${bareUrl(row.webUrl)}.`}>
        <Dropdown value="" placeholder="Choose an account" width="100%"
          onChange={(id) => setPin({ id: id === NONE ? null : id, label: accounts.find((a) => a.id === id)?.label ?? "", repo: row.webUrl })}
          options={[...accounts.map((a) => ({ value: a.id, label: nameOf(a) })), ...(row.account.state === "none" ? [] : [{ value: NONE, label: "No assigned account" }])]} />
      </Field>
      <div className="cluster">{cancel}</div>
    </div>
  );
}

function AccountCell({ row, canChoose, focus, onOpen }: { row: ServiceRow; canChoose: boolean; focus: boolean; onOpen: () => void }) {
  if (row.stock) return null;
  const { state, login } = row.account, chosen = state === "chosen", possible = !row.webUrl || takesAccount(row.webUrl);
  return (
    <span className="cluster">
      {chosen ? <span>{login ?? "Chosen, name not known"}</span> : state === "gone" ? <StatusDot tone="warn" label="Account deleted" /> : <span className="muted">{possible ? "No account" : "Only for github.com and GitLab"}</span>}
      {canChoose && row.webUrl && (possible || state !== "none") && (
        <button type="button" className="btn btn-sm" autoFocus={focus} aria-label={chosen ? `Change the account of ${row.name}` : `Choose account for ${row.name}`} onClick={onOpen}>{chosen ? "Change" : "Choose account"}</button>
      )}
    </span>
  );
}

export function ServicesTable({ services: { data, failed, reload }, action }: {
  services: ReturnType<typeof useServices>;
  /** What else can be done with a service, at the end of its row. */
  action?: (row: ServiceRow) => ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [left, setLeft] = useState<string | null>(null);   // its button takes the keyboard back, as in ConfirmButton
  if (!data) return failed ? <LoadFailed what="The services" line {...failed} /> : <Spinner label="Loading the services" />;
  const apps = data.of === "apps";
  return (
    <>
      {failed && <LoadFailed what="The services" line {...failed} />}
      <div className="services-box"><table className="table services">
        <thead>
          <tr>
            <th scope="col">{apps ? "App" : "Project"}</th><th scope="col">Repository and folder</th><th scope="col">Account</th>
            <th scope="col">Branch</th><th scope="col">Open cards</th><th scope="col">Last report</th>
            {action && <th scope="col"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        {data.rows.map((r) => {
          const key = keyOf(r), notes = notesOf(r, data.canChoose), choosing = open === key && !!r.webUrl;
          const close = () => { setOpen(null); setLeft(key); };
          return (
            <tbody key={key}>
              <tr>
                <td>
                  <span className="cluster">
                    {apps || r.own ? <span className="row-title">{r.name}</span> : <Link className="row-title link" href={`/projects/${r.projectId}`}>{r.name}</Link>}
                    {r.own && <Badge tone="accent">{apps ? "Project app" : "This project"}</Badge>}
                    {!apps && r.app && <Badge>{r.app}</Badge>}
                  </span>
                  <span className="row-meta">
                    {r.ref && <span className="ref">#{r.ref}</span>}
                    {r.role && <span>{r.role}</span>}
                    {r.version && <span>{r.version}</span>}
                    {r.stock && <span>Stock app, read-only</span>}
                    {r.project && <span>Has a project of its own: <Link className="link" href={`/projects/${r.project.id}`}>{r.project.name}</Link></span>}
                  </span>
                </td>
                <td data-label="Repository">
                  {r.webUrl ? <a className="link" href={r.webUrl} target="_blank" rel="noreferrer"><Place>{bareUrl(r.webUrl)}</Place>{"\u00a0"}<ExternalLink size={12} aria-label="opens in a new tab" /></a> : <span className="muted">{r.master ? "None needed" : "None yet"}</span>}
                  {r.folder && <>{" "}<div className="meta hide-phone"><Place>{r.folder}</Place></div></>}
                </td>
                <td data-label="Account"><AccountCell row={r} canChoose={data.canChoose && !choosing} focus={left === key} onOpen={() => { setLeft(null); setOpen(key); }} /></td>
                <td data-label="Branch">
                  {r.branch ? <span className="mono">{r.branch}</span> : <span className="muted">{r.isRepo && r.changed === null ? "Unknown" : "None"}</span>}
                  {r.changed !== null && <>{" "}<div><StatusDot tone={r.changed ? "warn" : "ok"} label={r.changed ? `${plural(r.changed, "file")} changed` : "No changed files"} /></div></>}
                </td>
                <td data-label="Open cards">{r.openCards}</td>
                <td data-label="Last report">{r.reported ? <><RelativeTime iso={r.reported.at} /> <div className="meta">{r.reported.by ?? "A computer"}</div></> : <span className="muted">None yet</span>}</td>
                {action && <td className="service-action">{action(r)}</td>}
              </tr>
              {(notes.length > 0 || choosing) && (
                <tr className="service-more" onKeyDown={(e) => { if (choosing && e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close(); } }}>
                  <td colSpan={action ? 7 : 6}>
                    <div className="stack-sm">
                      {notes.map((note, i) => <p key={i} className="service-note"><span className="dot dot-warn" aria-hidden /> <span>{note}</span></p>)}
                      {choosing && <AccountChoice row={{ ...r, webUrl: r.webUrl! }} onClose={close} onSaved={() => { close(); reload(); }} />}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table></div>
    </>
  );
}
